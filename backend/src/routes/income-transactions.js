
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const incomeTransactions = new Hono();

incomeTransactions.use("*", requireAuth);

// GET all income transactions
incomeTransactions.get("/", async (c) => {
    const user = c.get("user");

    const result = await c.env.DB.prepare(`
        SELECT *
        FROM income_transactions
        WHERE user_id = ?
        ORDER BY income_date DESC, id DESC
    `).bind(user.id).all();

    return c.json({
        success: true,
        transactions: result.results
    });
});

// CREATE income transaction
incomeTransactions.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const description =
        typeof body.description === "string"
            ? body.description.trim()
            : "";

    const amountCents = body.amountCents;
    const currency = body.currency ?? "EUR";
    const incomeDate = body.incomeDate;
    const incomeSourceId = body.incomeSourceId ?? null;

    if (!description) {
        return c.json({ error: "Description is required" }, 400);
    }

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        return c.json({ error: "Invalid amountCents" }, 400);
    }

    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
        return c.json({ error: "Invalid currency" }, 400);
    }

    if (
        typeof incomeDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(incomeDate) ||
        Number.isNaN(Date.parse(`${incomeDate}T00:00:00Z`)) ||
        new Date(`${incomeDate}T00:00:00Z`).toISOString().slice(0, 10) !== incomeDate
    ) {
        return c.json({ error: "Invalid incomeDate. Use YYYY-MM-DD." }, 400);
    }

    // Verify that the income source belongs to this user.
    if (incomeSourceId !== null) {
        if (!Number.isSafeInteger(incomeSourceId) || incomeSourceId <= 0) {
            return c.json({ error: "Invalid incomeSourceId" }, 400);
        }

        const source = await c.env.DB.prepare(`
            SELECT id
            FROM income_sources
            WHERE id = ? AND user_id = ?
        `).bind(incomeSourceId, user.id).first();

        if (!source) {
            return c.json({ error: "Income source not found" }, 404);
        }
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO income_transactions (
            user_id,
            income_source_id,
            description,
            amount_cents,
            currency,
            income_date
        )
        VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
        user.id,
        incomeSourceId,
        description,
        amountCents,
        currency,
        incomeDate
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM income_transactions
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        transaction: created
    }, 201);
});

// UPDATE income transaction
incomeTransactions.patch("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid transaction ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT *
        FROM income_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Transaction not found" }, 404);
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

    if (body.incomeDate !== undefined) {
        const date = body.incomeDate;

        if (
            typeof date !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ||
            new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
        ) {
            return c.json({ error: "Invalid incomeDate" }, 400);
        }

        updates.push("income_date = ?");
        values.push(date);
    }

    if (body.incomeSourceId !== undefined) {
        const sourceId = body.incomeSourceId;

        if (sourceId !== null) {
            if (!Number.isSafeInteger(sourceId) || sourceId <= 0) {
                return c.json({ error: "Invalid incomeSourceId" }, 400);
            }

            const source = await c.env.DB.prepare(`
                SELECT id
                FROM income_sources
                WHERE id = ? AND user_id = ?
            `).bind(sourceId, user.id).first();

            if (!source) {
                return c.json({ error: "Income source not found" }, 404);
            }
        }

        updates.push("income_source_id = ?");
        values.push(sourceId);
    }

    if (updates.length === 0) {
        return c.json({ error: "No valid fields provided" }, 400);
    }

    values.push(id, user.id);

    await c.env.DB.prepare(`
        UPDATE income_transactions
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM income_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        transaction: updated
    });
});

// DELETE income transaction
incomeTransactions.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid transaction ID" }, 400);
    }

    const result = await c.env.DB.prepare(`
        DELETE FROM income_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    if (result.meta.changes === 0) {
        return c.json({ error: "Transaction not found" }, 404);
    }

    return c.json({
        success: true,
        message: "Income transaction deleted"
    });
});

export default incomeTransactions;
