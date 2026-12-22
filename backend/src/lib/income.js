import { convertToEur, getEurRate } from "./currency.js";
import { daysInMonth, scheduledOn } from "./recurrence.mjs";

export { frequencies, validDate, todayKey, validMonth, daysInMonth, scheduledOn, followingDay } from "./recurrence.mjs";
const categories = ["salary", "bonus", "gift", "sales", "other"];

export const sourceFields = [
    "name", "amount_cents", "currency", "category", "frequency", "start_date",
    "end_date", "monthly_day", "is_active", "notes"
];

export async function sourceAt(db, userId, sourceId, date) {
    return db.prepare(`
        SELECT v.*, s.id, s.user_id, s.revision, s.archived_at, s.created_at,
               v.start_date AS next_payment_date
        FROM income_sources s JOIN income_source_versions v ON v.source_id = s.id
        WHERE s.user_id = ? AND s.id = ? AND v.effective_date <= ?
        ORDER BY v.effective_date DESC LIMIT 1
    `).bind(userId, sourceId, date).first();
}

export async function readBody(c) {
    const body = await c.req.json().catch(() => null);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

export function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

export function validAmount(amount) {
    return Number.isSafeInteger(amount) && amount > 0;
}

export function validText(value, max) {
    return typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;
}

export function validCategory(category) {
    return categories.includes(category);
}

export function validNotes(notes) {
    return notes === null || (typeof notes === "string" && notes.length <= 1000);
}

export function validCurrency(currency) {
    return typeof currency === "string" && /^[A-Z]{3}$/.test(currency);
}

export async function withEurAmounts(records, field) {
    const cache = new Map();
    const currencies = new Set(records.map(record => record.currency));
    const rates = new Map(await Promise.all([...currencies].map(async currency => {
        try {
            return [currency, (await getEurRate(currency, cache)).rate];
        } catch {
            return [currency, null];
        }
    })));
    return records.map(record => ({
        ...record,
        [`${field}_eur`]: rates.get(record.currency) === null
            ? null : convertToEur(record[field], rates.get(record.currency))
    }));
}

function paymentKey(sourceId, date) {
    return `${sourceId}/${date}`;
}

export async function monthlyPayments(db, userId, month) {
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
