
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const everydayExpenses = new Hono();

everydayExpenses.use("*", requireAuth);

function validDate(value) {
    return typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

// GET all everyday expenses
everydayExpenses.get("/", async (c) => {
    const user = c.get("user");

    const result = await c.env.DB.prepare(`
        SELECT *
        FROM everyday_expenses
        WHERE user_id = ?
        ORDER BY expense_date DESC, id DESC
    `).bind(user.id).all();

    return c.json({
        success: true,
        expenses: result.results
    });
});

// CREATE everyday expense
everydayExpenses.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const description =
        typeof body.description === "string"
            ? body.description.trim()
            : "";

    const category =
        typeof body.category === "string"
            ? body.category.trim()
            : "";

    const amountCents = body.amountCents;
    const currency = body.currency ?? "EUR";
    const expenseDate = body.expenseDate;
    const notes = body.notes ?? null;

    if (!description) {
        return c.json({ error: "Description is required" }, 400);
    }

    if (!category) {
        return c.json({ error: "Category is required" }, 400);
    }

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        return c.json({ error: "Invalid amountCents" }, 400);
    }

    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
        return c.json({ error: "Invalid currency" }, 400);
    }

    if (!validDate(expenseDate)) {
        return c.json({ error: "Invalid expenseDate. Use YYYY-MM-DD." }, 400);
    }

    if (notes !== null && typeof notes !== "string") {
        return c.json({ error: "Invalid notes" }, 400);
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO everyday_expenses (
            user_id,
            description,
            category,
            amount_cents,
            currency,
            expense_date,
            notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
        user.id,
        description,
        category,
        amountCents,
        currency,
        expenseDate,
        notes
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM everyday_expenses
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        expense: created
    }, 201);
});

// UPDATE everyday expense
everydayExpenses.patch("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid expense ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT id
        FROM everyday_expenses
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Expense not found" }, 404);
    }

    const updates = [];
    const values = [];

    if (body.description !== undefined) {
        if (typeof body.description !== "string" || !body.description.trim()) {
            return c.json({ error: "Invalid description" }, 400);
        }
        updates.push("description = ?");
        values.push(body.description.trim());
    }

    if (body.category !== undefined) {
        if (typeof body.category !== "string" || !body.category.trim()) {
            return c.json({ error: "Invalid category" }, 400);
        }
        updates.push("category = ?");
        values.push(body.category.trim());
    }

    if (body.amountCents !== undefined) {
        if (!Number.isSafeInteger(body.amountCents) || body.amountCents <= 0) {
            return c.json({ error: "Invalid amountCents" }, 400);
        }
        updates.push("amount_cents = ?");
        values.push(body.amountCents);
    }

    if (body.currency !== undefined) {
        if (typeof body.currency !== "string" || !/^[A-Z]{3}$/.test(body.currency)) {
            return c.json({ error: "Invalid currency" }, 400);
        }
        updates.push("currency = ?");
        values.push(body.currency);
    }

    if (body.expenseDate !== undefined) {
        if (!validDate(body.expenseDate)) {
            return c.json({ error: "Invalid expenseDate" }, 400);
        }
        updates.push("expense_date = ?");
        values.push(body.expenseDate);
    }

    if (body.notes !== undefined) {
        if (body.notes !== null && typeof body.notes !== "string") {
            return c.json({ error: "Invalid notes" }, 400);
        }
        updates.push("notes = ?");
        values.push(body.notes);
    }

    if (updates.length === 0) {
        return c.json({ error: "No valid fields provided" }, 400);
    }

    values.push(id, user.id);

    await c.env.DB.prepare(`
        UPDATE everyday_expenses
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM everyday_expenses
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        expense: updated
    });
});

// DELETE everyday expense
everydayExpenses.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid expense ID" }, 400);
    }

    const result = await c.env.DB.prepare(`
        DELETE FROM everyday_expenses
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    if (result.meta.changes === 0) {
        return c.json({ error: "Expense not found" }, 404);
    }

    return c.json({
        success: true,
        message: "Everyday expense deleted"
    });
});

export default everydayExpenses;
