
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";

const savings = new Hono();

savings.use("*", requireAuth);

function validDate(value) {
    return typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

// GET all savings goals with calculated balances
savings.get("/goals", async (c) => {
    const user = c.get("user");

    const result = await c.env.DB.prepare(`
        SELECT
            g.*,
            COALESCE(
                SUM(
                    CASE
                        WHEN t.transaction_type = 'deposit'
                        THEN t.amount_cents
                        WHEN t.transaction_type = 'withdrawal'
                        THEN -t.amount_cents
                        ELSE 0
                    END
                ), 0
            ) AS current_balance_cents
        FROM savings_goals g
        LEFT JOIN savings_transactions t
            ON t.goal_id = g.id
            AND t.user_id = g.user_id
        WHERE g.user_id = ?
        GROUP BY g.id
        ORDER BY g.created_at DESC
    `).bind(user.id).all();

    return c.json({
        success: true,
        goals: result.results
    });
});

// CREATE savings goal
savings.post("/goals", async (c) => {
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const targetAmountCents = body.targetAmountCents;
    const currency = body.currency ?? "EUR";
    const targetDate = body.targetDate ?? null;

    if (!name) {
        return c.json({ error: "Name is required" }, 400);
    }

    if (!Number.isSafeInteger(targetAmountCents) || targetAmountCents <= 0) {
        return c.json({ error: "Invalid targetAmountCents" }, 400);
    }

    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
        return c.json({ error: "Invalid currency" }, 400);
    }

    if (targetDate !== null && !validDate(targetDate)) {
        return c.json({ error: "Invalid targetDate" }, 400);
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO savings_goals (
            user_id,
            name,
            target_amount_cents,
            currency,
            target_date
        )
        VALUES (?, ?, ?, ?, ?)
    `).bind(
        user.id,
        name,
        targetAmountCents,
        currency,
        targetDate
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM savings_goals
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        goal: {
            ...created,
            current_balance_cents: 0
        }
    }, 201);
});

// UPDATE savings goal
savings.patch("/goals/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid goal ID" }, 400);
    }

    if (!body || Object.keys(body).length === 0) {
        return c.json({ error: "No update data provided" }, 400);
    }

    const existing = await c.env.DB.prepare(`
        SELECT id
        FROM savings_goals
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Savings goal not found" }, 404);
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

    if (body.targetAmountCents !== undefined) {
        if (!Number.isSafeInteger(body.targetAmountCents) || body.targetAmountCents <= 0) {
            return c.json({ error: "Invalid targetAmountCents" }, 400);
        }
        updates.push("target_amount_cents = ?");
        values.push(body.targetAmountCents);
    }

    if (body.currency !== undefined) {
        if (typeof body.currency !== "string" || !/^[A-Z]{3}$/.test(body.currency)) {
            return c.json({ error: "Invalid currency" }, 400);
        }
        updates.push("currency = ?");
        values.push(body.currency);
    }

    if (body.targetDate !== undefined) {
        if (body.targetDate !== null && !validDate(body.targetDate)) {
            return c.json({ error: "Invalid targetDate" }, 400);
        }
        updates.push("target_date = ?");
        values.push(body.targetDate);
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
        UPDATE savings_goals
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM savings_goals
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        goal: updated
    });
});

// DELETE savings goal
savings.delete("/goals/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid goal ID" }, 400);
    }

    const result = await c.env.DB.prepare(`
        DELETE FROM savings_goals
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    if (result.meta.changes === 0) {
        return c.json({ error: "Savings goal not found" }, 404);
    }

    return c.json({
        success: true,
        message: "Savings goal deleted"
    });
});

// GET transactions for a savings goal
savings.get("/goals/:id/transactions", async (c) => {
    const user = c.get("user");
    const goalId = Number(c.req.param("id"));

    if (!Number.isSafeInteger(goalId) || goalId <= 0) {
        return c.json({ error: "Invalid goal ID" }, 400);
    }

    const goal = await c.env.DB.prepare(`
        SELECT id
        FROM savings_goals
        WHERE id = ? AND user_id = ?
    `).bind(goalId, user.id).first();

    if (!goal) {
        return c.json({ error: "Savings goal not found" }, 404);
    }

    const result = await c.env.DB.prepare(`
        SELECT *
        FROM savings_transactions
        WHERE goal_id = ? AND user_id = ?
        ORDER BY transaction_date DESC, id DESC
    `).bind(goalId, user.id).all();

    return c.json({
        success: true,
        transactions: result.results
    });
});

// CREATE savings deposit or withdrawal
savings.post("/goals/:id/transactions", async (c) => {
    const user = c.get("user");
    const goalId = Number(c.req.param("id"));
    const body = await c.req.json().catch(() => null);

    if (!Number.isSafeInteger(goalId) || goalId <= 0) {
        return c.json({ error: "Invalid goal ID" }, 400);
    }

    if (!body) {
        return c.json({ error: "Invalid JSON body" }, 400);
    }

    const transactionType = body.transactionType;
    const amountCents = body.amountCents;
    const transactionDate = body.transactionDate;
    const notes = body.notes ?? null;

    if (!["deposit", "withdrawal"].includes(transactionType)) {
        return c.json({ error: "Transaction type must be deposit or withdrawal" }, 400);
    }

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        return c.json({ error: "Invalid amountCents" }, 400);
    }

    if (!validDate(transactionDate)) {
        return c.json({ error: "Invalid transactionDate" }, 400);
    }

    if (notes !== null && typeof notes !== "string") {
        return c.json({ error: "Invalid notes" }, 400);
    }

    const goal = await c.env.DB.prepare(`
        SELECT id, currency
        FROM savings_goals
        WHERE id = ? AND user_id = ? AND is_active = 1
    `).bind(goalId, user.id).first();

    if (!goal) {
        return c.json({ error: "Active savings goal not found" }, 404);
    }

    const balance = await c.env.DB.prepare(`
        SELECT
            COALESCE(SUM(
                CASE
                    WHEN transaction_type = 'deposit' THEN amount_cents
                    WHEN transaction_type = 'withdrawal' THEN -amount_cents
                    ELSE 0
                END
            ), 0) AS current_balance_cents
        FROM savings_transactions
        WHERE goal_id = ? AND user_id = ?
    `).bind(goalId, user.id).first();

    if (
        transactionType === "withdrawal" &&
        amountCents > balance.current_balance_cents
    ) {
        return c.json({
            error: "Insufficient savings balance",
            currentBalanceCents: balance.current_balance_cents,
            requestedAmountCents: amountCents
        }, 400);
    }

    const result = await c.env.DB.prepare(`
        INSERT INTO savings_transactions (
            user_id,
            goal_id,
            transaction_type,
            amount_cents,
            transaction_date,
            notes
        )
        VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
        user.id,
        goalId,
        transactionType,
        amountCents,
        transactionDate,
        notes
    ).run();

    const created = await c.env.DB.prepare(`
        SELECT *
        FROM savings_transactions
        WHERE id = ? AND user_id = ?
    `).bind(result.meta.last_row_id, user.id).first();

    return c.json({
        success: true,
        transaction: created
    }, 201);
});

// UPDATE savings transaction
savings.patch("/transactions/:id", async (c) => {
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
        FROM savings_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    if (!existing) {
        return c.json({ error: "Transaction not found" }, 404);
    }

    const balance = await c.env.DB.prepare(`
        SELECT
            COALESCE(SUM(
                CASE
                    WHEN transaction_type = 'deposit' THEN amount_cents
                    WHEN transaction_type = 'withdrawal' THEN -amount_cents
                    ELSE 0
                END
            ), 0) AS balance_without_transaction
        FROM savings_transactions
        WHERE goal_id = ? AND user_id = ? AND id != ?
    `).bind(existing.goal_id, user.id, id).first();

    const updates = [];
    const values = [];

    if (body.transactionType !== undefined) {
        if (!["deposit", "withdrawal"].includes(body.transactionType)) {
            return c.json({ error: "Invalid transactionType" }, 400);
        }
        updates.push("transaction_type = ?");
        values.push(body.transactionType);
    }

    if (body.amountCents !== undefined) {
        if (!Number.isSafeInteger(body.amountCents) || body.amountCents <= 0) {
            return c.json({ error: "Invalid amountCents" }, 400);
        }
        updates.push("amount_cents = ?");
        values.push(body.amountCents);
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

    const newTransactionType = body.transactionType ?? existing.transaction_type;
    const newAmountCents = body.amountCents ?? existing.amount_cents;

    if (
        newTransactionType === "withdrawal" &&
        newAmountCents > balance.balance_without_transaction
    ) {
        return c.json({
            error: "Insufficient savings balance",
            balanceWithoutTransaction: balance.balance_without_transaction,
            requestedAmountCents: newAmountCents
        }, 400);
    } 

    values.push(id, user.id);

    await c.env.DB.prepare(`
        UPDATE savings_transactions
        SET ${updates.join(", ")}
        WHERE id = ? AND user_id = ?
    `).bind(...values).run();

    const updated = await c.env.DB.prepare(`
        SELECT *
        FROM savings_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).first();

    return c.json({
        success: true,
        transaction: updated
    });
});

// DELETE savings transaction
savings.delete("/transactions/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        return c.json({ error: "Invalid transaction ID" }, 400);
    }

    const result = await c.env.DB.prepare(`
        DELETE FROM savings_transactions
        WHERE id = ? AND user_id = ?
    `).bind(id, user.id).run();

    if (result.meta.changes === 0) {
        return c.json({ error: "Transaction not found" }, 404);
    }

    return c.json({
        success: true,
        message: "Savings transaction deleted"
    });
});

export default savings;
