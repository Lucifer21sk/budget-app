import { todayKey, validDate } from "./recurrence.mjs";
import { fixedOccurrences } from "./expense-allocation.mjs";

const maxRows = 1000;
const maxBytes = 2 * 1024 * 1024;
const firstDate = "0001-01-01";
const lastDate = "9999-12-31";
const encoder = new TextEncoder();
class ExportLimit extends Error {}

const versionFields = fields => fields.split(",").map(key => `v.${key}`).join(",");
const incomeFields = versionFields("name,amount_cents,currency,category,frequency,start_date,end_date,monthly_day,is_active,notes");
const expenseFields = versionFields("name,category_id,amount_cents,frequency,start_date,end_date,monthly_day,is_active,notes");
const snapshotField = key => `json_extract(s.detail,'$.${key}') AS ${key}`;
const itemFields = keys => keys.map(key => `json_extract(item.value,'$.${key}') AS ${key}`).join(",");
const transactionFields = ["broker_type", "currency", "amount", "fx_rate", "fx_date", "symbol", "name", "quantity", "price",
    "commission", "commission_currency", "commission_eur_cents", "open_close", "realized", "realized_cents"];

const sections = {
    income: {
        recurring_income: ["Recurring income schedules", `
            SELECT v.source_id,v.effective_date,${incomeFields},s.archived_at
            FROM income_source_versions v JOIN income_sources s ON s.id=v.source_id
            WHERE s.user_id=? ORDER BY v.source_id,v.effective_date`],
        received_income: ["Received income", `
            SELECT id,income_source_id,description,amount_cents,currency,income_date,category,notes,scheduled_date,
                   expected_amount_cents FROM income_transactions
            WHERE user_id=? AND income_date BETWEEN ? AND ? ORDER BY income_date,id`, true]
    },
    expenses: {
        expense_categories: ["Expense categories", `
            SELECT id,name,icon,color,archived FROM expense_categories WHERE user_id=? ORDER BY id`],
        recurring_expenses: ["Recurring expense schedules", `
            SELECT v.source_id,v.effective_date,${expenseFields},f.currency,f.archived_at
            FROM fixed_expense_versions v JOIN fixed_expenses f ON f.id=v.source_id
            WHERE f.user_id=? ORDER BY v.source_id,v.effective_date`],
        fixed_allocations: ["Fixed expense allocations", null, true],
        fixed_confirmations: ["Confirmed fixed payments", `
            SELECT id,source_id,scheduled_date,name,category_id,expected_amount_cents,actual_amount_cents,payment_date,notes
            FROM fixed_expense_payments WHERE user_id=? AND payment_date BETWEEN ? AND ? ORDER BY payment_date,id`, true],
        everyday_expenses: ["Everyday expenses", `
            SELECT id,description,category_id,category,amount_cents,currency,expense_date,notes
            FROM everyday_expenses WHERE user_id=? AND expense_date BETWEEN ? AND ? ORDER BY expense_date,id`, true]
    },
    savings: {
        savings_goals: ["Savings goals and current balances", `
            SELECT g.id,g.name,g.target_amount_cents,g.currency,g.target_date,g.is_active,g.created_at,
                COALESCE(SUM(CASE t.transaction_type WHEN 'deposit' THEN t.amount_cents
                    WHEN 'withdrawal' THEN -t.amount_cents END),0) AS current_balance_cents
            FROM savings_goals g LEFT JOIN savings_transactions t ON t.goal_id=g.id AND t.user_id=g.user_id
            WHERE g.user_id=? GROUP BY g.id ORDER BY g.id`],
        savings_transactions: ["Savings transactions", `
            SELECT id,goal_id,transaction_type,amount_cents,transaction_date,notes
            FROM savings_transactions WHERE user_id=? AND transaction_date BETWEEN ? AND ? ORDER BY transaction_date,id`, true]
    },
    investments: {
        portfolio_valuations: ["Portfolio valuations", `
            SELECT s.date,s.nav_cents,${["nav", "base", "nav_fx_date", "cash_report_cents", "cash_report_total"].map(snapshotField)},
                json_extract(s.detail,'$.performance.realized_cents') AS realized_cents,
                json_extract(s.detail,'$.performance.profit_cents') AS profit_cents,
                json_extract(s.detail,'$.performance.from') AS performance_from,
                json_extract(s.detail,'$.performance.to') AS performance_to
            FROM ibkr_snapshots s WHERE s.user_id=? AND s.date BETWEEN ? AND ? ORDER BY s.date`, true],
        portfolio_holdings: ["Holdings snapshots", `
            SELECT s.date,${itemFields(["conid","symbol","name","asset","exchange","currency","quantity",
                "average","cost","price","value","fx_rate","fx_date","eur_cents","unrealized_cents","cost_cents"])}
            FROM ibkr_snapshots s, json_each(s.detail,'$.holdings') item
            WHERE s.user_id=? AND s.date BETWEEN ? AND ? ORDER BY s.date,item.key`, true],
        portfolio_cash: ["Cash balance snapshots", `
            SELECT s.date,${itemFields(["currency","balance","eur_cents"])}
            FROM ibkr_snapshots s, json_each(s.detail,'$.cash') item
            WHERE s.user_id=? AND s.date BETWEEN ? AND ? ORDER BY s.date,item.key`, true],
        portfolio_transactions: ["Investment transactions", `
            SELECT source_id,date,type,effective_type,manual_type,review_status,reviewed_at,conid,eur_cents,cancelled,observed_to,
                ${transactionFields.map(key => `json_extract(detail,'$.${key}') AS ${key}`).join(",")}
            FROM ibkr_effective_transactions WHERE user_id=? AND date BETWEEN ? AND ? ORDER BY date,source_id`, true],
        statement_coverage: ["Statement coverage", `
            SELECT from_date,to_date,warnings,
                json_extract(evidence,'$.trades') AS trades, json_extract(evidence,'$.cash') AS cash,
                json_extract(evidence,'$.valuation') AS valuation, json_extract(evidence,'$.capital') AS capital
            FROM ibkr_coverage WHERE user_id=? AND to_date>=? AND from_date<=? ORDER BY from_date,to_date`, true]
    }
};

export const exportCatalog = Object.fromEntries(Object.entries(sections).map(([section, tables]) =>
    [section, Object.fromEntries(Object.entries(tables).map(([key, [title]]) => [key, title]))]));

function dateRange(query) {
    const year = Number(todayKey().slice(0, 4));
    switch (query.range ?? "all") {
        case "all": return { from: null, to: null };
        case "current": return { from: `${year}-01-01`, to: `${year}-12-31` };
        case "previous": return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
        case "custom": return validDate(query.from) && validDate(query.to) && query.from <= query.to
            ? { from: query.from, to: query.to } : null;
        default: return null;
    }
}

async function bounded(stmt) {
    const { results } = await stmt.all();
    if (results.length > maxRows) throw new ExportLimit();
    return results;
}

// Older savings records can contain unrestricted user-entered names or notes.
// Check their size inside D1 rather than loading an oversized result into the Worker.
async function checkSavingsText(db, userId, key, range, remainingBytes) {
    const goal = key === "savings_goals";
    const source = goal ? "SELECT name AS value FROM savings_goals WHERE user_id=? ORDER BY id"
        : `SELECT notes AS value FROM savings_transactions WHERE user_id=?
            AND transaction_date BETWEEN ? AND ? ORDER BY transaction_date,id`;
    const result = await db.prepare(`
        SELECT COALESCE(SUM(length(CAST(value AS BLOB))),0) AS bytes
        FROM (${source} LIMIT ${maxRows + 1})
    `).bind(userId, ...(goal ? [] : [range.from ?? firstDate, range.to ?? lastDate])).first();
    if (result.bytes > remainingBytes) throw new ExportLimit();
}

async function fixedAllocations(db, userId, from, to) {
    const end = to ?? todayKey();
    const versions = await bounded(db.prepare(`
        SELECT v.* FROM fixed_expense_versions v JOIN fixed_expenses s ON s.id=v.source_id
        WHERE s.user_id=? AND v.effective_date<=? LIMIT ${maxRows + 1}
    `).bind(userId, end));
    const confirmations = await bounded(db.prepare(`
        SELECT id,source_id,scheduled_date,name,category_id,expected_amount_cents,actual_amount_cents,payment_date
        FROM fixed_expense_payments WHERE user_id=? AND scheduled_date BETWEEN ? AND ? LIMIT ${maxRows + 1}
    `).bind(userId, from ?? firstDate, end));
    const earliest = [...versions.filter(row => row.is_active)
        .map(row => row.start_date > row.effective_date ? row.start_date : row.effective_date),
    ...confirmations.map(row => row.scheduled_date)].sort()[0];
    if (!earliest || earliest > end) return [];
    const start = from && from > earliest ? from : earliest;
    const cursor = new Date(`${start.slice(0,7)}-01T00:00:00Z`);
    const lastMonth = end.slice(0,7);
    const monthCount = (Number(end.slice(0,4)) - Number(start.slice(0,4))) * 12 +
        Number(end.slice(5,7)) - Number(start.slice(5,7)) + 1;
    if (monthCount > 120 || monthCount * versions.length > 1200) throw new ExportLimit();
    const paid = Map.groupBy(confirmations, row => row.scheduled_date.slice(0,7));
    const rows = [];
    while (true) {
        const month = cursor.toISOString().slice(0,7);
        if (month > lastMonth) break;
        for (const row of fixedOccurrences(versions, paid.get(month) ?? [], month)) {
            if (row.scheduled_date < start || row.scheduled_date > end) continue;
            const { source_id, scheduled_date, name, category_id, expected_amount_cents, actual_amount_cents, payment_date } = row;
            rows.push({ source_id, scheduled_date, name, category_id, expected_amount_cents, actual_amount_cents, payment_date,
                allocated_amount_cents: actual_amount_cents ?? expected_amount_cents });
            if (rows.length > maxRows) throw new ExportLimit();
        }
        if (month === lastMonth) break;
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return rows;
}

const decimalColumns = new Set(["nav","cash_report_total","balance","amount","fx_rate","quantity","average",
    "cost","price","value","commission","realized"]);

export function csvCell(value, column) {
    if (value == null) return "";
    if (typeof value !== "string") return String(value);
    if (decimalColumns.has(column) && /^-?\d+(?:\.\d+)?$/.test(value)) return value;
    const guarded = /^(?:[\s\uFEFF]*[=+@\-＝＋＠－]|[\t\r\n])/.test(value) ? "'" + value : value;
    return '"' + guarded.replaceAll('"', '""') + '"';
}

const datePolicy = "Inclusive dates: received/paid/transaction dates, scheduled dates for allocations, observation dates for snapshots, and overlapping statement ranges. Categories, all schedule versions and current goals/balances are unfiltered reference data. With no end date, generated fixed allocations stop today.";

export async function exportData(c, userId) {
    const query = c.req.query();
    const range = dateRange(query);
    const format = query.format ?? "json";
    const groups = query.sections === "all" ? Object.keys(sections) : [...new Set((query.sections ?? "").split(","))];
    if (!range || !["json","csv"].includes(format) || groups.some(key => !Object.hasOwn(sections, key))) {
        return c.json({ error: "Select valid sections, a format and a date range." }, 400);
    }
    const table = query.table;
    if (format === "csv" && (groups.length !== 1 || !Object.hasOwn(sections[groups[0]], table))) {
        return c.json({ error: "Select one record type for CSV." }, 400);
    }
    const doc = { schema_version: 1, exported_at: new Date().toISOString(), reporting_currency: "EUR",
        date_range: range, date_policy: datePolicy, sections: {} };
    let bytes = 0;
    let csv = "";
    try {
        for (const group of groups) {
            doc.sections[group] = {};
            for (const [key, [, sql, dated]] of Object.entries(sections[group])) {
                if (format === "csv" && key !== table) continue;
                if (group === "savings") await checkSavingsText(c.env.DB, userId, key, range, maxBytes - bytes);
                const rows = sql ? await bounded(c.env.DB.prepare(`${sql} LIMIT ${maxRows + 1}`)
                    .bind(userId, ...(dated ? [range.from ?? firstDate, range.to ?? lastDate] : [])))
                    : await fixedAllocations(c.env.DB, userId, range.from, range.to);
                if (format === "csv") {
                    const columns = Object.keys(rows[0] ?? {});
                    csv = columns.length ? [columns.join(","), ...rows.map(row =>
                        columns.map(column => csvCell(row[column], column)).join(","))].join("\r\n") + "\r\n" : "";
                    bytes += encoder.encode(csv).length;
                } else {
                    bytes += encoder.encode(JSON.stringify(rows)).length;
                    doc.sections[group][key] = rows;
                }
                if (bytes > maxBytes) throw new ExportLimit();
            }
        }
        const body = format === "csv" ? csv : JSON.stringify(doc);
        if (encoder.encode(body).length > maxBytes) throw new ExportLimit();
        const filename = `budget-app-${table && format === "csv" ? table : groups.join("-")}-${todayKey()}.${format}`;
        return new Response(body, { headers: {
            "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="${filename}"`
        } });
    } catch (error) {
        if (!(error instanceof ExportLimit)) throw error;
        return c.json({ error: "Export exceeds the safe limit. Select a smaller date range or download record types separately." }, 413);
    }
}
