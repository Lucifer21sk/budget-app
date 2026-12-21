import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import {
    followingDay, readBody, scheduledOn, sourceAt, todayKey, validAmount, validCategory,
    validCurrency, validDate, validId, validMonth, validNotes, validText, withEurAmounts
} from "../lib/income.js";

const incomeTransactions = new Hono();
incomeTransactions.use("*", requireAuth);

incomeTransactions.get("/", async (c) => {
    const month = c.req.query("month");
    if (month !== undefined && !validMonth(month)) return c.json({ error: "Invalid month." }, 400);
    const db = c.env.DB;
    const userId = c.get("user").id;
    const scope = month ? "AND income_date BETWEEN ? AND ?" : "";
    const args = month ? [userId, `${month}-01`, `${month}-31`] : [userId];

    if (c.req.query("summary") === "monthly") {
        const { results } = await db.prepare(`
            SELECT substr(income_date, 1, 7) AS month, currency,
                SUM(CASE WHEN income_source_id IS NOT NULL THEN amount_cents ELSE 0 END) AS recurring_cents,
                SUM(CASE WHEN income_source_id IS NULL THEN amount_cents ELSE 0 END) AS additional_cents
            FROM income_transactions WHERE user_id = ? ${scope}
            GROUP BY month, currency ORDER BY month
        `).bind(...args).all();
        return c.json({ success: true, months: results });
    }

    const { results } = await db.prepare(`
        SELECT * FROM income_transactions WHERE user_id = ? ${scope}
        ORDER BY income_date DESC, id DESC
    `).bind(...args).all();
    return c.json({ success: true, transactions: await withEurAmounts(results, "amount_cents") });
});

function validate(payment) {
    if (!validText(payment.description, 100)) return "Enter an income name (up to 100 characters).";
    if (!validAmount(payment.amount_cents)) return "Enter a positive amount in cents.";
    if (!validCurrency(payment.currency)) return "Invalid currency.";
    if (!validDate(payment.income_date)) return "Invalid payment date.";
    if (!validCategory(payment.category)) return "Invalid category.";
    if (!validNotes(payment.notes)) return "Notes must be at most 1,000 characters.";
    return null;
}

const fields = {
    description: "description", amountCents: "amount_cents", currency: "currency",
    incomeDate: "income_date", category: "category", notes: "notes"
};

function readChanges(body) {
    return Object.fromEntries(Object.entries(fields)
        .filter(([key]) => Object.hasOwn(body, key))
        .map(([key, field]) => [field, body[key]]));
}

incomeTransactions.post("/", async (c) => {
    const body = await readBody(c);
    if (!body) return c.json({ error: "Invalid JSON body." }, 400);
    const db = c.env.DB;
    const userId = c.get("user").id;
    const sourceId = body.incomeSourceId ?? null;
    const scheduledDate = body.scheduledDate ?? null;
    const updateFuture = body.updateFutureAmount ?? false;
    if (typeof updateFuture !== "boolean" ||
        (sourceId === null && (scheduledDate !== null || updateFuture)) ||
        (sourceId !== null && (!validId(sourceId) || !validDate(scheduledDate)))) {
        return c.json({ error: "Recurring confirmations require a valid source and scheduled date." }, 400);
    }

    let source = null;
    if (sourceId !== null) {
        source = await sourceAt(db, userId, sourceId, scheduledDate);
        if (!source) return c.json({ error: "Income source not found." }, 404);
        if (!scheduledOn(source, scheduledDate)) return c.json({ error: "This occurrence is not scheduled." }, 409);
        if (updateFuture && source.archived_at) return c.json({ error: "An archived source cannot be updated." }, 409);
    }

    const payment = {
        description: source?.name, currency: source?.currency ?? "EUR",
        category: source?.category ?? "other", notes: null, ...readChanges(body)
    };
    if (source && payment.currency !== source.currency) {
        return c.json({ error: "Confirmation must use the scheduled payment currency." }, 400);
    }
    const error = validate(payment);
    if (error) return c.json({ error }, 400);

    const nextDay = updateFuture ? followingDay(scheduledDate) : null;
    const futureFrom = nextDay && (nextDay > todayKey() ? nextDay : todayKey());
    if (futureFrom && !validDate(futureFrom)) return c.json({ error: "Invalid future effective date." }, 400);

    const created = await db.prepare(`
        INSERT INTO income_transactions
            (user_id, income_source_id, description, amount_cents, currency, income_date,
             category, notes, scheduled_date, expected_amount_cents, future_amount_from)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ? IS NULL OR EXISTS (
            SELECT 1 FROM income_sources WHERE id = ? AND user_id = ? AND revision = ?
        )
        ON CONFLICT(income_source_id, scheduled_date) WHERE scheduled_date IS NOT NULL DO NOTHING
        RETURNING *
    `).bind(userId, sourceId, payment.description.trim(), payment.amount_cents, payment.currency,
        payment.income_date, payment.category, payment.notes, scheduledDate, source?.amount_cents ?? null,
        futureFrom, sourceId, sourceId, userId, source?.revision ?? null).first();

    if (!created) return c.json({ error: "Payment already confirmed or source changed. Refresh and try again." }, 409);
    return c.json({ success: true, transaction: created }, 201);
});

incomeTransactions.patch("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid transaction ID." }, 400);
    const body = await readBody(c);
    if (!body) return c.json({ error: "Invalid JSON body." }, 400);
    if (Object.hasOwn(body, "incomeSourceId") || Object.hasOwn(body, "scheduledDate")) {
        return c.json({ error: "The scheduled payment link cannot be edited." }, 400);
    }

    const db = c.env.DB;
    const userId = c.get("user").id;
    const existing = await db.prepare("SELECT * FROM income_transactions WHERE id = ? AND user_id = ?")
        .bind(id, userId).first();
    if (!existing) return c.json({ error: "Transaction not found." }, 404);

    const changes = readChanges(body);
    const columns = Object.keys(changes);
    if (!columns.length) return c.json({ error: "No editable fields." }, 400);
    if (changes.currency !== undefined && changes.currency !== existing.currency && existing.scheduled_date) {
        return c.json({ error: "A confirmation's currency cannot be changed." }, 400);
    }
    const error = validate({ ...existing, ...changes });
    if (error) return c.json({ error }, 400);
    if (changes.description !== undefined) changes.description = changes.description.trim();

    const transaction = await db.prepare(`
        UPDATE income_transactions SET ${columns.map(column => `${column} = ?`).join(", ")}
        WHERE id = ? AND user_id = ? RETURNING *
    `).bind(...columns.map(column => changes[column]), id, userId).first();
    if (!transaction) return c.json({ error: "Transaction not found." }, 404);
    return c.json({ success: true, transaction });
});

incomeTransactions.delete("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid transaction ID." }, 400);
    const result = await c.env.DB.prepare("DELETE FROM income_transactions WHERE id = ? AND user_id = ?")
        .bind(id, c.get("user").id).run();
    if (!result.meta.changes) return c.json({ error: "Transaction not found." }, 404);
    return c.json({ success: true });
});

export default incomeTransactions;
