import { convertToEur, getEurRate } from "./currency.js";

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
