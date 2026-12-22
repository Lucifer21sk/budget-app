export function savingsBalances(db, userId) {
    return db.prepare(`
        SELECT g.*, COALESCE(SUM(CASE t.transaction_type
            WHEN 'deposit' THEN t.amount_cents WHEN 'withdrawal' THEN -t.amount_cents END), 0)
            AS current_balance_cents
        FROM savings_goals g LEFT JOIN savings_transactions t
            ON t.goal_id = g.id AND t.user_id = g.user_id
        WHERE g.user_id = ? GROUP BY g.id ORDER BY g.created_at DESC, g.id DESC
    `).bind(userId);
}

export function savingsMovements(db, userId, start, end) {
    return db.prepare(`
        SELECT substr(t.transaction_date,1,7) AS month, g.currency,
            SUM(CASE t.transaction_type WHEN 'deposit' THEN t.amount_cents
                WHEN 'withdrawal' THEN -t.amount_cents END) AS cents
        FROM savings_transactions t JOIN savings_goals g ON g.id = t.goal_id AND g.user_id = t.user_id
        WHERE t.user_id = ? AND t.transaction_date BETWEEN ? AND ? GROUP BY month, g.currency
    `).bind(userId, start, end);
}
