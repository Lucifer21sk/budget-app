
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const investmentTransactions = new Hono();

investmentTransactions.use("*", requireAuth);

const validTypes = ["buy", "sell", "dividend", "fee"];

function validDate(value) {
    if (typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
}

// GET transactions, optionally filtered by investment
investmentTransactions.get("/", async (c) => {
    const user = c.get("user");
    const investmentIdParam = c.req.query("investmentId");

    let query = `
        SELECT
            t.*,
            i.symbol,
            i.name AS investment_name
        FROM investment_transactions t
        JOIN investments i
            ON i.id = t.investment_id
            AND i.user_id = t.user_id
        WHERE t.user_id = ?
    `;

    const values = [user.id];

    if (investmentIdParam !== undefined) {
        const investmentId = Number(investmentIdParam);

        if (!Number.isSafeInteger(investmentId) || investmentId <= 0) {
            return c.json({ error: "Invalid investment ID" }, 400);
        }

        query += " AND t.investment_id = ?";
        values.push(investmentId);
    }

    query += " ORDER BY t.transaction_date DESC, t.id DESC";

    const result = await c.env.DB.prepare(query).bind(...values).all();

    return c.json({
        success: true,
        transactions: result.results
    });
});

// CREATE transaction
investmentTransactions.post("/", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const investmentId = body.investmentId;
    const transactionType = body.transactionType;
    const transactionDate = body.transactionDate;
    const notes = body.notes ?? null;

    if (!Number.isSafeInteger(investmentId) || investmentId <= 0) {
        return c.json({ error: "Invalid investmentId" }, 400);
    }

    if (!validTypes.includes(transactionType)) {
        return c.json({ error: "Invalid transactionType" }, 400);
    }

    if (!validDate(transactionDate)) {
        return c.json({ error: "Invalid transactionDate" }, 400);
    }

    if (notes !== null && typeof notes !== "string") {
        return c.json({ error: "Invalid notes" }, 400);
    }

    const isTrade = ["buy", "sell"].includes(transactionType);

    const quantity = body.quantity ?? 0;
    const pricePerUnitCents = body.pricePerUnitCents ?? 0;
    const totalAmountCents = body.totalAmountCents;

    if (isTrade) {
        if (typeof quantity !== "number" ||
            !Number.isFinite(quantity) || quantity <= 0) {
            return c.json({ error: "Invalid quantity" }, 400);
        }

        if (!Number.isSafeInteger(pricePerUnitCents) ||
            pricePerUnitCents <= 0) {
            return c.json({ error: "Invalid pricePerUnitCents" }, 400);
        }
    } else if (quantity !== 0 || pricePerUnitCents !== 0) {
        return c.json({
            error: "Dividend and fee transactions must have zero quantity and price per unit"
        }, 400);
    }

    if (!Number.isSafeInteger(totalAmountCents) ||
        totalAmountCents <= 0) {
        return c.json({ error: "Invalid totalAmountCents" }, 400);
    }

    // Verify investment ownership and retrieve its currency
    const investment = await c.env.DB.prepare(`
        SELECT id, currency
        FROM investments
        WHERE id = ? AND user_id = ?
    `).bind(investmentId, user.id).first();

    if (!investment) {
        return c.json({ error: "Investment not found" }, 404);
    }

    // Check available shares before selling
    if (transactionType === "sell") {
        const holdings = await c.env.DB.prepare(`
            SELECT
                COALESCE(SUM(
                    CASE
                        WHEN transaction_type = 'buy' THEN quantity
                        WHEN transaction_type = 'sell' THEN -quantity
                        ELSE 0
                    END
                ), 0) AS current_quantity
            FROM investment_transactions
            WHERE investment_id = ? AND user_id = ?
        `).bind(investmentId, user.id).first();

        if (quantity > holdings.current_quantity + 0.000000001) {
            return c.json({
                error: "Insufficient shares available",
                currentQuantity: holdings.current_quantity,
                requestedQuantity: quantity
            }, 400);
        }
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO investment_transactions (
            user_id,
            investment_id,
            transaction_type,
            quantity,
            price_per_unit_cents,
            total_amount_cents,
            currency,
            transaction_date,
            notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
        user.id,
        investmentId,
        transactionType,
        quantity,
        pricePerUnitCents,
        totalAmountCents,
        investment.currency,
        transactionDate,
        notes
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM investment_transactions
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        transaction: created
    }, 201);
});

// UPDATE transaction
investmentTransactions.patch("/:id", async (c) => {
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
        FROM investment_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Transaction not found" }, 404);
    }

    const updates = [];
    const values = [];

    if (body.transactionType !== undefined) {
        if (!validTypes.includes(body.transactionType)) {
            return c.json({ error: "Invalid transactionType" }, 400);
        }

        updates.push("transaction_type = ?");
        values.push(body.transactionType);
    }

    if (body.quantity !== undefined) {
        if (typeof body.quantity !== "number" ||
            !Number.isFinite(body.quantity) ||
            body.quantity < 0) {
            return c.json({ error: "Invalid quantity" }, 400);
        }

        updates.push("quantity = ?");
        values.push(body.quantity);
    }

    if (body.pricePerUnitCents !== undefined) {
        if (!Number.isSafeInteger(body.pricePerUnitCents) ||
            body.pricePerUnitCents < 0) {
            return c.json({ error: "Invalid pricePerUnitCents" }, 400);
        }

        updates.push("price_per_unit_cents = ?");
        values.push(body.pricePerUnitCents);
    }

    if (body.totalAmountCents !== undefined) {
        if (!Number.isSafeInteger(body.totalAmountCents) ||
            body.totalAmountCents <= 0) {
            return c.json({ error: "Invalid totalAmountCents" }, 400);
        }

        updates.push("total_amount_cents = ?");
        values.push(body.totalAmountCents);
    }

    if (body.transactionDate !== undefined) {
        if (!validDate(body.transactionDate)) {
            return c.json({ error: "Invalid transactionDate" }, 400);
        }

        updates.push("transaction_date = ?");
        values.push(body.transactionDate);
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

    const newType = body.transactionType ?? existing.transaction_type;
    const newQuantity = body.quantity ?? existing.quantity;
    const newPrice = body.pricePerUnitCents ?? existing.price_per_unit_cents;

    const isTrade = ["buy", "sell"].includes(newType);

    if (isTrade) {
        if (newQuantity <= 0 || newPrice <= 0) {
            return c.json({
                error: "Buy and sell transactions require positive quantity and price"
            }, 400);
        }
    } else if (newQuantity !== 0 || newPrice !== 0) {
        return c.json({
            error: "Dividend and fee transactions must have zero quantity and price per unit"
        }, 400);
    }

    // Calculate holdings without the transaction being edited
    const holdings = await c.env.DB.prepare(`
        SELECT
            COALESCE(SUM(
                CASE
                    WHEN transaction_type = 'buy' THEN quantity
                    WHEN transaction_type = 'sell' THEN -quantity
                    ELSE 0
                END
            ), 0) AS quantity_without_transaction
        FROM investment_transactions
        WHERE investment_id = ? AND user_id = ? AND id != ?
    `).bind(existing.investment_id, user.id, id).first();

    // Ensure the edited transaction does not create negative holdings
    const resultingQuantity =
        holdings.quantity_without_transaction +
        (newType === "buy" ? newQuantity :
            newType === "sell" ? -newQuantity : 0);

    if (resultingQuantity < -0.000000001) {
        return c.json({
            error: "Insufficient shares available",
            availableQuantity: holdings.quantity_without_transaction,
            requestedQuantity: newType === "sell" ? newQuantity : 0
        }, 400);
    }

    values.push(id, user.id);

    await c.env.DB.prepare(`
        UPDATE investment_transactions
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM investment_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        transaction: updated
    });
});

// DELETE transaction
investmentTransactions.delete("/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid transaction ID" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT id
        FROM investment_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Transaction not found" }, 404);
    }

    await c.env.DB.prepare(`
        DELETE FROM investment_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    return c.json({
        success: true,
        message: "Investment transaction deleted"
    });
});

export default investmentTransactions;
