import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { categoryFor, initializeCategories, loadSources, sourceAt } from "../lib/expenses.js";
import {
    followingDay, frequencies, readBody, scheduledOn, todayKey, validAmount, validDate, validId, validNotes, validText
} from "../lib/income.js";

const fixed = new Hono();
fixed.use("*", requireAuth);

const fields = {
    name: "name", categoryId: "category_id", amountCents: "amount_cents",
    frequency: "frequency", startDate: "start_date", endDate: "end_date",
    monthlyDay: "monthly_day", isActive: "is_active", notes: "notes"
};
const columns = Object.values(fields);

fixed.get("/", async c => {
    const { results } = await loadSources(c.env.DB, c.get("user").id, todayKey()).all();
    return c.json({ success: true, fixedExpenses: results });
});

async function saveSource(c, id, archive = false) {
    const db = c.env.DB;
    const user = c.get("user").id;
    const today = todayKey();
    const previous = id === null ? null : await sourceAt(db, user, id, today);
    if (id !== null && (!previous || previous.archived_at)) {
        return c.json({ error: "Fixed expense source not found." }, 404);
    }
    const body = archive ? { isActive: false } : await readBody(c);
    if (!body) return c.json({ error: "Invalid request." }, 400);
    if (body.currency !== undefined && body.currency !== "EUR") {
        return c.json({ error: "Only EUR is supported for expenses." }, 400);
    }

    const changes = Object.fromEntries(Object.entries(fields)
        .filter(([key]) => Object.hasOwn(body, key)).map(([key, column]) => [column, body[key]]));
    if (body.nextDueDate && body.startDate === undefined) changes.start_date = body.nextDueDate;
    const source = {
        frequency: "monthly", start_date: today, end_date: null, monthly_day: null,
        notes: null, ...previous, is_active: previous ? Boolean(previous.is_active) : true, ...changes
    };
    if (!validText(source.name, 100) || !validAmount(source.amount_cents) ||
        !frequencies.includes(source.frequency) || !validDate(source.start_date) ||
        (source.end_date !== null && (!validDate(source.end_date) || source.end_date < source.start_date)) ||
        typeof source.is_active !== "boolean" || !validNotes(source.notes)) {
        return c.json({ error: "Enter a valid name, amount, dates, frequency and notes." }, 400);
    }
    if (source.frequency === "monthly") {
        if (source.monthly_day === null && changes.monthly_day === undefined) {
            source.monthly_day = Number(source.start_date.slice(8));
            if (previous) changes.monthly_day = source.monthly_day;
        }
        if (!Number.isInteger(source.monthly_day) || source.monthly_day < 0 || source.monthly_day > 31) {
            return c.json({ error: "Invalid monthly payment day." }, 400);
        }
    } else {
        source.monthly_day = null;
        if (changes.frequency !== undefined || changes.monthly_day !== undefined) changes.monthly_day = null;
    }
    await initializeCategories(db, user);
    if (body.categoryId === undefined && validText(body.category, 100)) {
        const match = await db.prepare("SELECT id FROM expense_categories WHERE user_id=? AND name_key=?")
            .bind(user, body.category.trim().normalize("NFKC").toLowerCase()).first();
        source.category_id = match?.id;
        changes.category_id = match?.id;
    }
    const category = await categoryFor(db, user, source.category_id, previous?.category_id);
    if (!category) return c.json({ error: "Choose an available category." }, 400);

    source.name = source.name.trim();
    source.is_active = +source.is_active;
    const values = columns.map(column => source[column]);
    const placeholders = columns.map(() => "?").join(",");
    if (id === null) {
        const [created] = await db.batch([
            db.prepare(`
                INSERT INTO fixed_expenses(user_id,name,category,amount_cents,frequency,next_due_date,is_active)
                SELECT ?,?,?,?,?,?,? WHERE EXISTS (
                    SELECT 1 FROM expense_categories WHERE id=? AND user_id=? AND archived=0
                )
            `).bind(user, source.name, category.name, source.amount_cents,
                source.frequency === "biweekly" ? "weekly" : source.frequency,
                source.start_date, source.is_active, category.id, user),
            db.prepare(`
                INSERT INTO fixed_expense_versions(source_id,effective_date,${columns.join(",")})
                SELECT last_insert_rowid(),'0001-01-01',${placeholders} WHERE changes()=1
            `).bind(...values)
        ]);
        if (!created.meta.changes) return c.json({ error: "Category is no longer available." }, 409);
        const fixedExpense = await sourceAt(db, user, created.meta.last_row_id, today);
        return c.json({ success: true, fixedExpense }, 201);
    }

    const changed = Object.keys(changes);
    if (!changed.length) return c.json({ error: "No editable fields." }, 400);
    const guard = "SELECT 1 FROM fixed_expenses WHERE id=? AND user_id=? AND revision=?";
    const categoryGuard = "SELECT 1 FROM expense_categories WHERE id=? AND user_id=? AND (archived=0 OR id=?)";
    const categoryArgs = [category.id, user, previous.category_id];
    const args = [id, user, previous.revision];
    const [, , updated] = await db.batch([
        db.prepare(`
            INSERT INTO fixed_expense_versions(source_id,effective_date,${columns.join(",")})
            SELECT ?,?,${placeholders} WHERE EXISTS(${guard}) AND EXISTS(${categoryGuard})
            ON CONFLICT(source_id,effective_date) DO UPDATE SET
            ${columns.map(col => `${col}=excluded.${col}`).join(",")}
        `).bind(id, today, ...values, ...args, ...categoryArgs),
        db.prepare(`
            UPDATE fixed_expense_versions SET ${changed.map(col => `${col}=?`).join(",")}
            WHERE source_id=? AND effective_date>? AND EXISTS(${guard}) AND EXISTS(${categoryGuard})
        `).bind(...changed.map(col => source[col]), id, today, ...args, ...categoryArgs),
        db.prepare(`
            UPDATE fixed_expenses SET revision=revision+1,archived_at=?
            WHERE id=? AND user_id=? AND revision=? AND EXISTS(${categoryGuard})
        `).bind(archive ? today : null, ...args, ...categoryArgs)
    ]);
    if (!updated.meta.changes) return c.json({ error: "Source or category changed. Refresh and retry." }, 409);
    return c.json({ success: true, fixedExpense: await sourceAt(db, user, id, today) });
}

fixed.post("/", c => saveSource(c, null));
fixed.patch("/:id", c => {
    const id = Number(c.req.param("id"));
    return validId(id) ? saveSource(c, id) : c.json({ error: "Invalid source ID." }, 400);
});
fixed.delete("/:id", c => {
    const id = Number(c.req.param("id"));
    return validId(id) ? saveSource(c, id, true) : c.json({ error: "Invalid source ID." }, 400);
});

fixed.get("/:id/payments", async c => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid source ID." }, 400);
    const { results } = await c.env.DB.prepare(`
        SELECT * FROM fixed_expense_payments WHERE user_id=? AND source_id=? AND payment_date IS NOT NULL
        ORDER BY payment_date DESC,id DESC
    `).bind(c.get("user").id, id).all();
    return c.json({ payments: results });
});

fixed.post("/payments", async c => {
    const body = await readBody(c);
    const { sourceId, scheduledDate, amountCents, paymentDate, notes = null, updateFutureAmount = false } = body ?? {};
    if (!validId(sourceId) || !validDate(scheduledDate) || !validAmount(amountCents) ||
        !validDate(paymentDate) || !validNotes(notes) || typeof updateFutureAmount !== "boolean") {
        return c.json({ error: "Enter a valid scheduled payment, amount, date and notes." }, 400);
    }

    const db = c.env.DB;
    const user = c.get("user").id;
    const source = await sourceAt(db, user, sourceId, scheduledDate);
    if (!source) return c.json({ error: "Fixed expense source not found." }, 404);
    const existing = await db.prepare(`
        SELECT id FROM fixed_expense_payments WHERE user_id=? AND source_id=? AND scheduled_date=?
    `).bind(user, sourceId, scheduledDate).first();
    if (!existing && !scheduledOn(source, scheduledDate)) {
        return c.json({ error: "This occurrence is not scheduled." }, 409);
    }
    if (updateFutureAmount && source.archived_at) return c.json({ error: "Source is archived." }, 409);
    const future = updateFutureAmount ? [followingDay(scheduledDate), todayKey()].sort().at(-1) : null;
    if (future && !validDate(future)) return c.json({ error: "Invalid future effective date." }, 400);
    const guard = "SELECT 1 FROM fixed_expenses WHERE user_id=? AND id=? AND revision=?";
    const args = [user, sourceId, source.revision];
    const [, updated] = await db.batch([
        db.prepare(`
            INSERT INTO fixed_expense_payments(user_id,source_id,scheduled_date,name,category_id,expected_amount_cents)
            SELECT ?,?,?,?,?,? WHERE EXISTS(${guard})
            ON CONFLICT(source_id,scheduled_date) DO NOTHING
        `).bind(user, sourceId, scheduledDate, source.name, source.category_id, source.amount_cents, ...args),
        db.prepare(`
            UPDATE fixed_expense_payments SET actual_amount_cents=?,payment_date=?,notes=?,future_amount_from=?
            WHERE user_id=? AND source_id=? AND scheduled_date=? AND actual_amount_cents IS NULL
            AND EXISTS(${guard}) RETURNING *
        `).bind(amountCents, paymentDate, notes, future, user, sourceId, scheduledDate, ...args)
    ]);
    if (!updated.results.length) return c.json({ error: "Payment already confirmed or source changed." }, 409);
    return c.json({ payment: updated.results[0] }, 201);
});

fixed.patch("/payments/:id", async c => {
    const body = await readBody(c);
    const id = Number(c.req.param("id"));
    const { amountCents, paymentDate, notes = null } = body ?? {};
    if (!validId(id) || !validAmount(amountCents) || !validDate(paymentDate) || !validNotes(notes)) {
        return c.json({ error: "Enter a valid amount, payment date and notes." }, 400);
    }
    const payment = await c.env.DB.prepare(`
        UPDATE fixed_expense_payments SET actual_amount_cents=?,payment_date=?,notes=?
        WHERE id=? AND user_id=? AND actual_amount_cents IS NOT NULL RETURNING *
    `).bind(amountCents, paymentDate, notes, id, c.get("user").id).first();
    return payment ? c.json({ payment }) : c.json({ error: "Payment not found." }, 404);
});

fixed.delete("/payments/:id", async c => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid payment ID." }, 400);
    const result = await c.env.DB.prepare(`
        UPDATE fixed_expense_payments SET actual_amount_cents=NULL,payment_date=NULL,notes=NULL,future_amount_from=NULL
        WHERE id=? AND user_id=? AND actual_amount_cents IS NOT NULL
    `).bind(id, c.get("user").id).run();
    return result.meta.changes ? c.json({ success: true }) : c.json({ error: "Payment not found." }, 404);
});

export default fixed;
