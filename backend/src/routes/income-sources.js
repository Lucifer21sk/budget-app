import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import {
    daysInMonth, frequencies, readBody, scheduledOn, sourceAt, sourceFields,
    todayKey, validAmount, validCategory, validCurrency, validDate, validId,
    validMonth, validNotes, validText, withEurAmounts
} from "../lib/income.js";

const incomeSources = new Hono();
incomeSources.use("*", requireAuth);

const fields = {
    name: "name", amountCents: "amount_cents", currency: "currency", category: "category",
    frequency: "frequency", startDate: "start_date", endDate: "end_date",
    monthlyDay: "monthly_day", isActive: "is_active", notes: "notes"
};

function readChanges(body) {
    return Object.fromEntries(Object.entries(fields)
        .filter(([key]) => Object.hasOwn(body, key))
        .map(([key, field]) => [field, body[key]]));
}

function validate(source) {
    if (!validText(source.name, 100)) return "Enter an income name (up to 100 characters).";
    if (!validAmount(source.amount_cents)) return "Enter a positive amount in cents.";
    if (!validCurrency(source.currency)) return "Invalid currency.";
    if (!validCategory(source.category)) return "Invalid category.";
    if (!frequencies.includes(source.frequency)) return "Invalid frequency.";
    if (!validDate(source.start_date)) return "Invalid start date.";
    if (source.end_date !== null && (!validDate(source.end_date) || source.end_date < source.start_date)) {
        return "End date must be on or after the start date.";
    }
    if (source.frequency === "monthly" && (!Number.isInteger(source.monthly_day) ||
        source.monthly_day < 0 || source.monthly_day > 31)) return "Invalid monthly payment day.";
    if (typeof source.is_active !== "boolean") return "Invalid active status.";
    if (!validNotes(source.notes)) return "Notes must be at most 1,000 characters.";
    return null;
}

function sourceValues(source) {
    return sourceFields.map(field => source[field]);
}

function paymentKey(sourceId, date) {
    return `${sourceId}/${date}`;
}

async function monthlyPayments(db, userId, month) {
    const [versions, receipts] = await db.batch([
        db.prepare(`
            SELECT v.* FROM income_source_versions v
            JOIN income_sources s ON s.id = v.source_id
            WHERE s.user_id = ? AND v.effective_date <= ?
            ORDER BY v.effective_date DESC
        `).bind(userId, `${month}-31`),
        db.prepare(`
            SELECT id, income_source_id, scheduled_date, expected_amount_cents, currency
            FROM income_transactions
            WHERE user_id = ? AND scheduled_date BETWEEN ? AND ?
        `).bind(userId, `${month}-01`, `${month}-31`)
    ]);

    const confirmed = new Map(receipts.results.map(receipt =>
        [paymentKey(receipt.income_source_id, receipt.scheduled_date), receipt]));
    const payments = [];
    for (let day = 1; day <= daysInMonth(month); day++) {
        const date = `${month}-${String(day).padStart(2, "0")}`;
        const seen = new Set();
        for (const version of versions.results) {
            if (version.effective_date > date || seen.has(version.source_id)) continue;
            seen.add(version.source_id);
            const key = paymentKey(version.source_id, date);
            if (confirmed.has(key) || !scheduledOn(version, date)) continue;
            payments.push({
                source_id: version.source_id, name: version.name, category: version.category,
                scheduled_date: date, expected_amount_cents: version.amount_cents,
                currency: version.currency, confirmed: false
            });
        }
    }

    return payments.concat(receipts.results.map(receipt => ({
        ...receipt, source_id: receipt.income_source_id, confirmed: true
    })));
}

incomeSources.get("/", async (c) => {
    const db = c.env.DB;
    const userId = c.get("user").id;
    const month = c.req.query("month");
    if (month !== undefined && !validMonth(month)) return c.json({ error: "Invalid month." }, 400);

    const list = await db.prepare(`
        SELECT v.*, s.id, s.user_id, s.created_at,
               v.start_date AS next_payment_date
        FROM income_sources s JOIN income_source_versions v ON v.source_id = s.id
        WHERE s.user_id = ? AND s.archived_at IS NULL AND v.effective_date = (
            SELECT MAX(effective_date) FROM income_source_versions
            WHERE source_id = s.id AND effective_date <= ?
        )
        ORDER BY s.created_at DESC, s.id DESC
    `).bind(userId, todayKey()).all();

    const payments = month === undefined ? undefined
        : await withEurAmounts(await monthlyPayments(db, userId, month), "expected_amount_cents");
    return c.json({ success: true, incomeSources: list.results, payments });
});

incomeSources.post("/", async (c) => {
    const body = await readBody(c);
    if (!body) return c.json({ error: "Invalid JSON body." }, 400);

    const start = body.startDate ?? body.nextPaymentDate ?? todayKey();
    const source = {
        category: "salary", currency: "EUR", frequency: "monthly", start_date: start,
        end_date: null, monthly_day: Number(String(start).slice(8)), is_active: true,
        notes: null, ...readChanges(body)
    };
    const error = validate(source);
    if (error) return c.json({ error }, 400);

    source.name = source.name.trim();
    if (source.frequency !== "monthly") source.monthly_day = null;
    const db = c.env.DB;
    const userId = c.get("user").id;
    const [insert] = await db.batch([
        db.prepare(`
            INSERT INTO income_sources (user_id, name, amount_cents, currency, frequency, next_payment_date, is_active)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(userId, source.name, source.amount_cents, source.currency,
            source.frequency === "biweekly" ? "weekly" : source.frequency, source.start_date, +source.is_active),
        db.prepare(`
            INSERT INTO income_source_versions (source_id, effective_date, ${sourceFields.join(", ")})
            VALUES (last_insert_rowid(), '0001-01-01', ${sourceFields.map(() => "?").join(", ")})
        `).bind(...sourceValues({ ...source, is_active: +source.is_active }))
    ]);

    const created = await sourceAt(db, userId, insert.meta.last_row_id, todayKey());
    return c.json({ success: true, incomeSource: created }, 201);
});

async function reviseSource(c, archive = false) {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid source ID." }, 400);
    const db = c.env.DB;
    const userId = c.get("user").id;
    const today = todayKey();
    const current = await sourceAt(db, userId, id, today);
    if (!current || current.archived_at) return c.json({ error: "Income source not found." }, 404);

    const body = archive ? { isActive: false } : await readBody(c);
    if (!body) return c.json({ error: "Invalid JSON body." }, 400);
    const changes = readChanges(body);
    if (body.nextPaymentDate && body.startDate === undefined) changes.start_date = body.nextPaymentDate;
    if (!Object.keys(changes).length) return c.json({ error: "No editable fields." }, 400);

    const source = { ...current, is_active: Boolean(current.is_active), ...changes };
    if (source.frequency === "monthly" && source.monthly_day === null && changes.monthly_day === undefined) {
        source.monthly_day = Number(String(source.start_date).slice(8));
    }
    const error = validate(source);
    if (error) return c.json({ error }, 400);

    source.name = source.name.trim();
    source.is_active = +source.is_active;
    if (source.frequency !== "monthly") source.monthly_day = null;
    if (changes.frequency !== undefined || changes.monthly_day !== undefined) changes.monthly_day = source.monthly_day;
    const changedFields = Object.keys(changes);
    const revisionGuard = "SELECT 1 FROM income_sources WHERE id = ? AND user_id = ? AND revision = ?";
    const guard = [id, userId, current.revision];
    const [, , updated] = await db.batch([
        db.prepare(`
            INSERT INTO income_source_versions (source_id, effective_date, ${sourceFields.join(", ")})
            SELECT ?, ?, ${sourceFields.map(() => "?").join(", ")} WHERE EXISTS (${revisionGuard})
            ON CONFLICT(source_id, effective_date) DO UPDATE SET
                ${sourceFields.map(field => `${field} = excluded.${field}`).join(", ")}
        `).bind(id, today, ...sourceValues(source), ...guard),
        db.prepare(`
            UPDATE income_source_versions SET ${changedFields.map(field => `${field} = ?`).join(", ")}
            WHERE source_id = ? AND effective_date > ? AND EXISTS (${revisionGuard})
        `).bind(...changedFields.map(field => source[field]), id, today, ...guard),
        db.prepare(`
            UPDATE income_sources SET revision = revision + 1, archived_at = ?
            WHERE id = ? AND user_id = ? AND revision = ?
        `).bind(archive ? today : null, ...guard)
    ]);
    if (!updated.meta.changes) return c.json({ error: "Source changed. Refresh and try again." }, 409);

    return c.json({ success: true, incomeSource: await sourceAt(db, userId, id, today) });
}

incomeSources.patch("/:id", c => reviseSource(c));
incomeSources.delete("/:id", c => reviseSource(c, true));

export default incomeSources;
