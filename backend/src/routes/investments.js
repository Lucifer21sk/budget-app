
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const investments = new Hono();

investments.use("*", requireAuth);

const validAssetTypes = ["stock", "etf", "bond", "crypto", "other"];

function validCurrency(currency) {
    return typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency);
}

// GET all investments, optionally filtered by account
investments.get("/", async (c) => {
    const user = c.get("user");
    const accountIdParam = c.req.query("accountId");

    let query = `
        SELECT
            i.id,
            i.account_id,
            a.name AS account_name,
            a.broker,
            i.symbol,
            i.name,
            i.asset_type,
            i.exchange,
            i.currency,
            i.created_at
        FROM investments i
        JOIN investment_accounts a
            ON a.id = i.account_id AND a.user_id = i.user_id
        WHERE i.user_id = ?
    `;

    const values = [user.id];

    if (accountIdParam !== undefined) {
        const accountId = Number(accountIdParam);

        if (!Number.isSafeInteger(accountId) || accountId <= 0) {
            return c.json({ error: "Invalid account ID" }, 400);
        }

        query += " AND i.account_id = ?";
        values.push(accountId);
    }

    query += " ORDER BY i.symbol ASC";

    const result = await c.env.DB.prepare(query).bind(...values).all();

    return c.json({
        success: true,
        investments: result.results
    });
});

// CREATE investment
investments.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const accountId = body.accountId;
    const symbol = body.symbol;
    const name = body.name;
    const assetType = body.assetType;
    const exchange = body.exchange ?? null;

    if (!Number.isSafeInteger(accountId) || accountId <= 0) {
        return c.json({ error: "Invalid accountId" }, 400);
    }

    if (typeof symbol !== "string" || !symbol.trim()) {
        return c.json({ error: "Investment symbol is required" }, 400);
    }

    if (typeof name !== "string" || !name.trim()) {
        return c.json({ error: "Investment name is required" }, 400);
    }

    if (!validAssetTypes.includes(assetType)) {
        return c.json({ error: "Invalid assetType" }, 400);
    }

    if (exchange !== null &&
        (typeof exchange !== "string" || !exchange.trim())) {
        return c.json({ error: "Invalid exchange" }, 400);
    }

    // Verify that the account belongs to the logged-in user
    const account = await c.env.DB.prepare(`
        SELECT id, currency
        FROM investment_accounts
        WHERE id = ? AND user_id = ?
    `).bind(accountId, user.id).first();

    if (!account) {
        return c.json({ error: "Investment account not found" }, 404);
    }

    const currency = body.currency ?? account.currency;

    if (!validCurrency(currency)) {
        return c.json({ error: "Invalid currency" }, 400);
    }

    try {
        const result = await c.env.DB.prepare(`
            INSERT INTO investments (
                user_id,
                account_id,
                symbol,
                name,
                asset_type,
                exchange,
                currency
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(
            user.id,
            accountId,
            symbol.trim().toUpperCase(),
            name.trim(),
            assetType,
            exchange?.trim() ?? null,
            currency.toUpperCase()
        ).run();

        const created = await c.env.DB.prepare(`
            SELECT *
            FROM investments
            WHERE id = ? AND user_id = ?
        `).bind(result.meta.last_row_id, user.id).first();

        return c.json({
            success: true,
            investment: created
        }, 201);

    } catch (error) {
        if (error.message?.includes("UNIQUE constraint failed")) {
            return c.json({
                error: "This symbol already exists in this investment account"
            }, 409);
        }

        console.error("Create investment error:", error);
        return c.json({ error: "Could not create investment" }, 500);
    }
});

// UPDATE investment
investments.patch("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid investment ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT *
        FROM investments
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Investment not found" }, 404);
    }

    const updates = [];
    const values = [];

    if (body.symbol !== undefined) {
        if (typeof body.symbol !== "string" || !body.symbol.trim()) {
            return c.json({ error: "Invalid symbol" }, 400);
        }

        updates.push("symbol = ?");
        values.push(body.symbol.trim().toUpperCase());
    }

    if (body.name !== undefined) {
        if (typeof body.name !== "string" || !body.name.trim()) {
            return c.json({ error: "Invalid investment name" }, 400);
        }

        updates.push("name = ?");
        values.push(body.name.trim());
    }

    if (body.assetType !== undefined) {
        if (!validAssetTypes.includes(body.assetType)) {
            return c.json({ error: "Invalid assetType" }, 400);
        }

        updates.push("asset_type = ?");
        values.push(body.assetType);
    }

    if (body.exchange !== undefined) {
        if (body.exchange !== null &&
            (typeof body.exchange !== "string" || !body.exchange.trim())) {
            return c.json({ error: "Invalid exchange" }, 400);
        }

        updates.push("exchange = ?");
        values.push(body.exchange === null ? null : body.exchange.trim());
    }

    if (body.currency !== undefined) {
        if (!validCurrency(body.currency)) {
            return c.json({ error: "Invalid currency" }, 400);
        }

        updates.push("currency = ?");
        values.push(body.currency.toUpperCase());
    }

    if (updates.length === 0) {
        return c.json({ error: "No valid fields provided" }, 400);
    }

    values.push(id, user.id);

    try {
        await c.env.DB.prepare(`
            UPDATE investments
            SET ${updates.join(", ")}
            WHERE id = ? AND user_id = ?
        `).bind(...values).run();

    } catch (error) {
        if (error.message?.includes("UNIQUE constraint failed")) {
            return c.json({
                error: "This symbol already exists in this investment account"
            }, 409);
        }

        console.error("Update investment error:", error);
        return c.json({ error: "Could not update investment" }, 500);
    }

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM investments
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        investment: updated
    });
});

// DELETE investment
investments.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid investment ID" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT id
        FROM investments
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Investment not found" }, 404);
    }

    // Prevent deleting investments with transaction history
    const transactions = await c.env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM investment_transactions
        WHERE investment_id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (transactions.total > 0) {
        return c.json({
            error: "Cannot delete an investment with transaction history",
            transactionCount: transactions.total
        }, 409);
    }

    await c.env.DB.prepare(`
        DELETE FROM investments
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    return c.json({
        success: true,
        message: "Investment deleted"
    });
});

export default investments;
