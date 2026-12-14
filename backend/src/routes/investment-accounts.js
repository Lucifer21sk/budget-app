
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const investmentAccounts = new Hono();

investmentAccounts.use("*", requireAuth);

// GET all investment accounts
investmentAccounts.get("/", async (c) => {
    const user = c.get("user");

    const result = await c.env.DB.prepare(`
        SELECT id, name, broker, currency, created_at
        FROM investment_accounts
        WHERE user_id = ?
        ORDER BY created_at DESC
    `).bind(user.id).all();

    return c.json({
        success: true,
        accounts: result.results
    });
});

// CREATE investment account
investmentAccounts.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const name = body.name;
    const broker = body.broker ?? null;
    const currency = body.currency ?? "EUR";

    if (typeof name !== "string" || !name.trim()) {
        return c.json({ error: "Account name is required" }, 400);
    }

    if (broker !== null && (typeof broker !== "string" || !broker.trim())) {
        return c.json({ error: "Invalid broker" }, 400);
    }

    if (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency)) {
        return c.json({ error: "Invalid currency" }, 400);
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO investment_accounts (
            user_id,
            name,
            broker,
            currency
        )
        VALUES (?, ?, ?, ?)
    `).bind(
        user.id,
        name.trim(),
        broker?.trim() ?? null,
        currency.toUpperCase()
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT id, name, broker, currency, created_at
        FROM investment_accounts
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        account: created
    }, 201);
});

// UPDATE investment account
investmentAccounts.patch("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid account ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT *
        FROM investment_accounts
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Investment account not found" }, 404);
    }

    const updates = [];
    const values = [];

    if (body.name !== undefined) {
        if (typeof body.name !== "string" || !body.name.trim()) {
            return c.json({ error: "Invalid account name" }, 400);
        }

        updates.push("name = ?");
        values.push(body.name.trim());
    }

    if (body.broker !== undefined) {
        if (body.broker !== null &&
            (typeof body.broker !== "string" || !body.broker.trim())) {
            return c.json({ error: "Invalid broker" }, 400);
        }

        updates.push("broker = ?");
        values.push(body.broker === null ? null : body.broker.trim());
    }

    if (body.currency !== undefined) {
        if (typeof body.currency !== "string" ||
            !/^[A-Za-z]{3}$/.test(body.currency)) {
            return c.json({ error: "Invalid currency" }, 400);
        }

        updates.push("currency = ?");
        values.push(body.currency.toUpperCase());
    }

    if (updates.length === 0) {
        return c.json({ error: "No valid fields provided" }, 400);
    }

    values.push(id, user.id);

    await c.env.DB.prepare(`
        UPDATE investment_accounts
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT id, name, broker, currency, created_at
        FROM investment_accounts
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        account: updated
    });
});

// DELETE investment account
investmentAccounts.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid account ID" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT id
        FROM investment_accounts
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Investment account not found" }, 404);
    }

    // Prevent deleting accounts that contain investments
    const investments = await c.env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM investments
        WHERE account_id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (investments.total > 0) {
        return c.json({
            error: "Cannot delete an account containing investments",
            investmentCount: investments.total
        }, 409);
    }

    await c.env.DB.prepare(`
        DELETE FROM investment_accounts
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    return c.json({
        success: true,
        message: "Investment account deleted"
    });
});

export default investmentAccounts;
