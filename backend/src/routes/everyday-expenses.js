import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { categoryFor, initializeCategories } from "../lib/expenses.js";
import { readBody, validAmount, validDate, validId, validMonth, validNotes, validText } from "../lib/income.js";

const everyday = new Hono();
everyday.use("*", requireAuth);

everyday.get("/", async c => {
    const month = c.req.query("month");
    if (month !== undefined && !validMonth(month)) return c.json({ error: "Invalid month." }, 400);
    const args = month ? [c.get("user").id, `${month}-01`, `${month}-31`] : [c.get("user").id];
    const { results } = await c.env.DB.prepare(`
        SELECT * FROM everyday_expenses WHERE user_id=?
        ${month ? "AND expense_date BETWEEN ? AND ?" : ""}
        ORDER BY expense_date DESC,id DESC
    `).bind(...args).all();
    return c.json({ success: true, expenses: results });
});

async function saveExpense(c, id) {
    const db = c.env.DB;
    const user = c.get("user").id;
    const body = await readBody(c);
    if (!body || (body.currency !== undefined && body.currency !== "EUR")) {
        return c.json({ error: "Enter a valid EUR expense." }, 400);
    }
    const previous = id === null ? null : await db.prepare("SELECT * FROM everyday_expenses WHERE id=? AND user_id=?")
        .bind(id, user).first();
    if (id !== null && !previous) return c.json({ error: "Expense not found." }, 404);
    const { description = previous?.description, amountCents = previous?.amount_cents,
        expenseDate = previous?.expense_date, notes = previous?.notes ?? null } = body;
    if (!validText(description, 100) || !validAmount(amountCents) || !validDate(expenseDate) || !validNotes(notes)) {
        return c.json({ error: "Enter a valid name, amount, date and notes." }, 400);
    }

    await initializeCategories(db, user);
    let categoryId = Object.hasOwn(body, "categoryId") ? body.categoryId : previous?.category_id;
    if (body.categoryId === undefined && validText(body.category, 100)) {
        const match = await db.prepare("SELECT id FROM expense_categories WHERE user_id=? AND name_key=?")
            .bind(user, body.category.trim().normalize("NFKC").toLowerCase()).first();
        categoryId = match?.id;
    }
    const category = await categoryFor(db, user, categoryId, previous?.category_id);
    if (!category) return c.json({ error: "Choose an available category." }, 400);

    const values = [description.trim(), category.name, category.id, amountCents, expenseDate, notes];
    const guard = "SELECT 1 FROM expense_categories WHERE id=? AND user_id=? AND (archived=0 OR id=?)";
    const args = [category.id, user, previous?.category_id ?? null];
    const expense = id === null ? await db.prepare(`
        INSERT INTO everyday_expenses(user_id,description,category,category_id,amount_cents,expense_date,notes)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(${guard}) RETURNING *
    `).bind(user, ...values, ...args).first() : await db.prepare(`
        UPDATE everyday_expenses SET description=?,category=?,category_id=?,amount_cents=?,expense_date=?,notes=?
        WHERE id=? AND user_id=? AND EXISTS(${guard}) RETURNING *
    `).bind(...values, id, user, ...args).first();
    return expense ? c.json({ success: true, expense }, id === null ? 201 : 200)
        : c.json({ error: "Expense or category changed. Refresh and retry." }, 409);
}

everyday.post("/", c => saveExpense(c, null));
everyday.patch("/:id", c => {
    const id = Number(c.req.param("id"));
    return validId(id) ? saveExpense(c, id) : c.json({ error: "Invalid expense ID." }, 400);
});
everyday.delete("/:id", async c => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid expense ID." }, 400);
    const result = await c.env.DB.prepare("DELETE FROM everyday_expenses WHERE id=? AND user_id=?")
        .bind(id, c.get("user").id).run();
    return result.meta.changes ? c.json({ success: true }) : c.json({ error: "Expense not found." }, 404);
});

export default everyday;
