
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const fixedExpenses = new Hono();

fixedExpenses.use("*", requireAuth);

const allowedFrequencies = [
    "weekly",
    "monthly",
    "quarterly",
    "yearly"
];

function validDate(value) {
    return typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

// GET all fixed expenses
fixedExpenses.get("/", async (c) => {
    const user = c.get("user");

    const result = await c.env.DB.prepare(`
        SELECT *
        FROM fixed_expenses
        WHERE user_id = ?
        ORDER BY is_active DESC, created_at DESC
    `).bind(user.id).all();

    return c.json({
        success: true,
        fixedExpenses: result.results
    });
});

// CREATE a fixed expense
fixedExpenses.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const category = typeof body.category === "string"
        ? body.category.trim()
        : "";
    const amountCents = body.amountCents;
    const currency = body.currency ?? "EUR";
    const frequency = body.frequency ?? "monthly";
    const nextDueDate = body.nextDueDate ?? null;

    if (!name) {
        return c.json({ error: "Name is required" }, 400);
    }

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        return c.json({ error: "amountCents must be a positive integer" }, 400);
    }

    if (!/^[A-Z]{3}$/.test(currency)) {
        return c.json({ error: "Invalid currency" }, 400);
    }

    if (!allowedFrequencies.includes(frequency)) {
        return c.json({ error: "Invalid frequency" }, 400);
    }

    if (nextDueDate !== null && !validDate(nextDueDate)) {
        return c.json({ error: "Invalid nextDueDate. Use YYYY-MM-DD." }, 400);
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO fixed_expenses (
            user_id,
            name,
            category,
            amount_cents,
            currency,
            frequency,
            next_due_date
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
        user.id,
        name,
        category,
        amountCents,
        currency,
        frequency,
        nextDueDate
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM fixed_expenses
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        fixedExpense: created
    }, 201);
});

// UPDATE a fixed expense
fixedExpenses.patch("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid fixed expense ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT id
        FROM fixed_expenses
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Fixed expense not found" }, 404);
    }

    const updates = [];
    const values = [];

    if (body.name !== undefined) {
        if (typeof body.name !== "string" || !body.name.trim()) {
            return c.json({ error: "Invalid name" }, 400);
        }
        updates.push("name = ?");
        values.push(body.name.trim());
    }

    if (body.category !== undefined) {
        if (typeof body.category !== "string") {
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

    if (body.frequency !== undefined) {
        if (!allowedFrequencies.includes(body.frequency)) {
            return c.json({ error: "Invalid frequency" }, 400);
        }
        updates.push("frequency = ?");
        values.push(body.frequency);
    }

    if (body.nextDueDate !== undefined) {
        if (body.nextDueDate !== null && !validDate(body.nextDueDate)) {
            return c.json({ error: "Invalid nextDueDate" }, 400);
        }
        updates.push("next_due_date = ?");
        values.push(body.nextDueDate);
    }

    if (body.isActive !== undefined) {
        if (typeof body.isActive !== "boolean") {
            return c.json({ error: "isActive must be true or false" }, 400);
        }
        updates.push("is_active = ?");
        values.push(body.isActive ? 1 : 0);
    }

    if (updates.length === 0) {
        return c.json({ error: "No valid fields provided" }, 400);
    }

    values.push(id, user.id);

    await c.env.DB.prepare(`
        UPDATE fixed_expenses
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM fixed_expenses
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        fixedExpense: updated
    });
});

// DELETE a fixed expense
fixedExpenses.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid fixed expense ID" }, 400);
    }

    const result = await c.env.DB.prepare(`
        DELETE FROM fixed_expenses
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    if (result.meta.changes === 0) {
        return c.json({ error: "Fixed expense not found" }, 404);
    }

    return c.json({
        success: true,
        message: "Fixed expense deleted"
    });
});

export default fixedExpenses;
