import { getEurRate, convertToEur } from "./currency.js";
import { expenseTotals, fixedOccurrences } from "./expense-allocation.mjs";
import { validId } from "./income.js";
import { brokerageBudget } from "./ibkr/portfolio.mjs";
import { savingsMovements } from "./savings.js";

export const icons = ["house", "zap", "shield", "repeat", "shopping-cart", "utensils", "train-front",
    "shopping-bag", "gamepad-2", "heart-pulse", "dumbbell", "plane", "wallet", "car", "coffee",
    "book-open", "smartphone", "paw-print", "gift", "briefcase-business"];
export const colors = ["blue", "orange", "slate", "purple", "green", "red", "cyan", "pink"];

export async function initializeCategories(db, userId) {
    await db.batch([
        db.prepare(`
            INSERT OR IGNORE INTO expense_categories(user_id,name,name_key,icon,color)
            SELECT ?,name,lower(name),icon,color FROM expense_category_defaults
            WHERE NOT EXISTS (SELECT 1 FROM expense_category_setup WHERE user_id = ?)
        `).bind(userId, userId),
        db.prepare("INSERT OR IGNORE INTO expense_category_setup(user_id) VALUES (?)").bind(userId)
    ]);
}

export async function categoryFor(db, userId, id, previous) {
    if (!validId(id)) return null;
    return db.prepare(`
        SELECT * FROM expense_categories WHERE user_id = ? AND id = ?
        AND (archived = 0 OR id = ?)
    `).bind(userId, id, previous ?? null).first();
}

export const loadVersions = (db, userId, through) => db.prepare(`
    SELECT v.* FROM fixed_expense_versions v JOIN fixed_expenses f ON f.id = v.source_id
    WHERE f.user_id = ? AND v.effective_date <= ?
`).bind(userId, through);

export const loadSources = (db, userId, today) => db.prepare(`
    SELECT v.*, f.id, f.user_id, f.created_at, f.revision, f.archived_at, f.currency, v.start_date AS next_due_date,
           c.name AS category
    FROM fixed_expenses f JOIN fixed_expense_versions v ON v.source_id = f.id
    JOIN expense_categories c ON c.id = v.category_id
    WHERE f.user_id = ? AND f.archived_at IS NULL AND v.effective_date = (
        SELECT MAX(effective_date) FROM fixed_expense_versions WHERE source_id = f.id AND effective_date <= ?
    )
    ORDER BY v.is_active DESC, f.created_at DESC, f.id DESC
`).bind(userId, today);

export async function sourceAt(db, userId, id, date) {
    return db.prepare(`
        SELECT v.*, f.id, f.user_id, f.created_at, f.revision, f.archived_at, f.currency,
               c.name AS category, v.start_date AS next_due_date
        FROM fixed_expenses f JOIN fixed_expense_versions v ON v.source_id=f.id
        JOIN expense_categories c ON c.id=v.category_id
        WHERE f.user_id=? AND f.id=? AND v.effective_date<=?
        ORDER BY v.effective_date DESC LIMIT 1
    `).bind(userId, id, date).first();
}

export async function receivedIncome(db, userId, month, cache = new Map()) {
    const { results } = await incomeReceipts(db, userId, `${month}-01`, `${month}-31`).all();
    return incomeInEur(results, cache);
}

export const incomeReceipts = (db, userId, start, end) => db.prepare(`
    SELECT substr(income_date,1,7) AS month, currency, amount_cents FROM income_transactions
    WHERE user_id=? AND income_date BETWEEN ? AND ?
`).bind(userId, start, end);

export async function incomeInEur(receipts, cache) {
    let income = 0;
    for (const payment of receipts) {
        income += convertToEur(payment.amount_cents, (await getEurRate(payment.currency, cache)).rate);
    }
    return income;
}

export async function monthlyExpenses(db, userId, month, income, cache = new Map()) {
    const start = `${month}-01`;
    const end = `${month}-31`;
    const [brokerage, [versions, scheduled, actual, everyday, savings]] = await Promise.all([
        brokerageBudget(db, userId, month),
        db.batch([
        loadVersions(db, userId, end),
        db.prepare("SELECT * FROM fixed_expense_payments WHERE user_id=? AND scheduled_date BETWEEN ? AND ?")
            .bind(userId, start, end),
        db.prepare("SELECT * FROM fixed_expense_payments WHERE user_id=? AND payment_date BETWEEN ? AND ?")
            .bind(userId, start, end),
        db.prepare("SELECT * FROM everyday_expenses WHERE user_id=? AND expense_date BETWEEN ? AND ?")
            .bind(userId, start, end),
        savingsMovements(db, userId, start, end)
        ])
    ]);
    const occurrences = fixedOccurrences(versions.results, scheduled.results, month);
    const savings_cents = await savingsInEur(savings.results, cache);
    return {
        ...budgetTotals(occurrences, everyday.results, income, savings_cents, brokerage.transfer_cents),
        savings_cents,
        brokerage_transfer_cents: brokerage.transfer_cents,
        brokerage_unconverted: brokerage.unconverted,
        brokerage_unclassified: brokerage.unclassified,
        occurrences, everyday: everyday.results, paid: actual.results
    };
}

export function budgetTotals(occurrences, everyday, income, savings, brokerage) {
    return expenseTotals(occurrences, everyday, income - brokerage - savings);
}

export async function savingsInEur(movements, cache) {
    const savingsByCurrency = new Map();
    for (const { currency, cents } of movements) {
        savingsByCurrency.set(currency, (savingsByCurrency.get(currency) ?? 0) + cents);
    }
    let savings_cents = 0;
    for (const [currency, cents] of savingsByCurrency) {
        if (cents !== 0) savings_cents += convertToEur(cents, (await getEurRate(currency, cache)).rate);
    }
    return savings_cents;
}

export async function expenseDevelopment(db, userId, end) {
    const through = `${end}-31`;
    const [versions, payments, daily] = await db.batch([
        loadVersions(db, userId, through),
        db.prepare("SELECT * FROM fixed_expense_payments WHERE user_id=? AND scheduled_date<=?").bind(userId, through),
        db.prepare(`
            SELECT substr(expense_date,1,7) AS month, SUM(amount_cents) AS amount_cents
            FROM everyday_expenses WHERE user_id=? AND expense_date<=? GROUP BY month
        `).bind(userId, through)
    ]);
    const dailyByMonth = new Map(daily.results.map(row => [row.month, row]));
    const paymentsByMonth = Map.groupBy(payments.results, row => row.scheduled_date.slice(0, 7));
    const candidates = [
        ...versions.results.filter(row => row.is_active).map(row =>
            (row.start_date > row.effective_date ? row.start_date : row.effective_date).slice(0, 7)),
        ...paymentsByMonth.keys(), ...dailyByMonth.keys()
    ].sort();
    const start = candidates[0];
    if (!start || start > end) return [];
    const months = [];
    const month = new Date(`${start}-01T00:00:00Z`);
    while (true) {
        const key = month.toISOString().slice(0, 7);
        const occurrences = fixedOccurrences(versions.results, paymentsByMonth.get(key) ?? [], key);
        const dailyRow = dailyByMonth.get(key);
        const { fixed_cents, everyday_cents } = expenseTotals(occurrences, dailyRow ? [dailyRow] : []);
        if (fixed_cents || everyday_cents) months.push({ month: key, fixed_cents, everyday_cents });
        if (key === end) break;
        month.setUTCMonth(month.getUTCMonth() + 1);
    }
    return months;
}
