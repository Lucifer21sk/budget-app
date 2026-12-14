
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const incomeSources = new Hono();

incomeSources.use("*", requireAuth);

const allowedFrequencies = [
    "weekly",
    "monthly",
    "quarterly",
    "yearly"
];

// GET all income sources belonging to the logged-in user
incomeSources.get("/", async (c) => {
    const user = c.get("user");

    const result = await c.env.DB.prepare(`
        SELECT *
        FROM income_sources
        WHERE user_id = ?
        ORDER BY created_at DESC
    `).bind(user.id).all();

    return c.json({
        success: true,
        incomeSources: result.results
    });
});

// CREATE a new income source
incomeSources.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const amountCents = body.amountCents;
    const currency = body.currency ?? "EUR";
    const frequency = body.frequency ?? "monthly";
    const nextPaymentDate = body.nextPaymentDate ?? null;

    if (!name) {
        return c.json({ error: "Name is required" }, 400);
    }

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        return c.json({ error: "amountCents must be a positive integer" }, 400);
    }

    if (!/^[A-Z]{3}$/.test(currency)) {
        return c.json({ error: "Currency must be a three-letter uppercase code" }, 400);
    }

    if (!allowedFrequencies.includes(frequency)) {
        return c.json({ error: "Invalid frequency" }, 400);
    }

    if (
        nextPaymentDate !== null &&
        (typeof nextPaymentDate !== "string" ||
         !/^\d{4}-\d{2}-\d{2}$/.test(nextPaymentDate))
    ) {
        return c.json({ error: "Invalid nextPaymentDate. Use YYYY-MM-DD." }, 400);
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO income_sources (
            user_id,
            name,
            amount_cents,
            currency,
            frequency,
            next_payment_date
        )
        VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
        user.id,
        name,
        amountCents,
        currency,
        frequency,
        nextPaymentDate
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM income_sources
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        incomeSource: created
    }, 201);
});

// UPDATE an existing income source
incomeSources.patch("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid income source ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT *
        FROM income_sources
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Income source not found" }, 404);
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

    if (body.nextPaymentDate !== undefined) {
        if (
            body.nextPaymentDate !== null &&
            (typeof body.nextPaymentDate !== "string" ||
             !/^\d{4}-\d{2}-\d{2}$/.test(body.nextPaymentDate))
        ) {
            return c.json({ error: "Invalid nextPaymentDate" }, 400);
        }
        updates.push("next_payment_date = ?");
        values.push(body.nextPaymentDate);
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
        UPDATE income_sources
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM income_sources
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        incomeSource: updated
    });
});

// DELETE an income source
incomeSources.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid income source ID" }, 400);
    }

    const result = await c.env.DB.prepare(`
        DELETE FROM income_sources
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    if (result.meta.changes === 0) {
        return c.json({ error: "Income source not found" }, 404);
    }

    return c.json({
        success: true,
        message: "Income source deleted"
    });
});

export default incomeSources;
