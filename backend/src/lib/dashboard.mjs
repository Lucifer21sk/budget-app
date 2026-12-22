import { fixedOccurrences } from "./expense-allocation.mjs";
import { loadVersions } from "./expenses.js";
import { monthlyPayments } from "./income.js";
import { savingsBalances, savingsMovements } from "./savings.js";
import { portfolioOverview } from "./ibkr/portfolio.mjs";
import { convertToEur, getEurRate } from "./currency.js";

const day = 86_400_000;
const offset = (date, days) => new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);

// Each brokerage observation is joined to the savings ledger as of that day.
// Neither brokerage cash nor transfers are added as a separate asset.
export function trackedHistory(movements, valuations, tracksBrokerage, today) {
    let balance = 0;
    let index = 0;
    const foreign = new Map();
    const ledger = movements.filter(row => row.date <= today);
    if (!tracksBrokerage && !ledger.length) return [];
    const dates = tracksBrokerage ? valuations : [...new Set([...ledger.map(row => row.date), today])]
        .map(date => ({ date, nav_cents: 0 }));
    return dates.map(({ date, nav_cents }) => {
        while (ledger[index]?.date <= date) {
            const row = ledger[index++];
            if (row.currency === "EUR") balance += row.cents;
            else foreign.set(row.currency, (foreign.get(row.currency) ?? 0) + row.cents);
        }
        return {
            date,
            nav_cents: nav_cents == null || [...foreign.values()].some(Boolean) ? null : nav_cents + balance
        };
    });
}

export async function dashboardAssets(db, userId, today, rates = new Map()) {
    const [portfolio, [balances, movements, valuations, connection]] = await Promise.all([
        portfolioOverview(db, userId),
        db.batch([
            savingsBalances(db, userId),
            savingsMovements(db, userId),
            db.prepare("SELECT date,nav_cents FROM ibkr_snapshots WHERE user_id=? ORDER BY date").bind(userId),
            db.prepare("SELECT 1 FROM ibkr_connections WHERE user_id=?").bind(userId)
        ])
    ]);
    const goals = balances.results;
    const active = goals.filter(goal => goal.is_active);
    const balancesByCurrency = new Map();
    for (const goal of goals) {
        balancesByCurrency.set(goal.currency, (balancesByCurrency.get(goal.currency) ?? 0) + goal.current_balance_cents);
    }
    let total = balancesByCurrency.get("EUR") ?? 0;
    let missingRates = false;
    let converted = false;
    for (const [currency, balance] of balancesByCurrency) {
        if (currency === "EUR" || !balance) continue;
        try {
            total += convertToEur(balance, (await getEurRate(currency, rates)).rate);
            converted = true;
        } catch {
            missingRates = true;
        }
    }
    const tracksBrokerage = Boolean(connection.results.length || valuations.results.length);
    const nav = portfolio?.portfolio_cents;
    const partial = missingRates || (tracksBrokerage && nav == null);
    return {
        savings: {
            total_current_balance_cents: total, missing_rates: missingRates, converted, active_count: active.length,
            total_target_amount_cents: active.filter(goal => goal.currency === "EUR")
                .reduce((sum, goal) => sum + goal.target_amount_cents, 0),
            goals: active.slice(0, 4)
        },
        investments: portfolio && { portfolio_cents: nav, valuation_date: portfolio.valuation_date, ytd: portfolio.ytd },
        assets: {
            total_cents: partial && nav == null && !balancesByCurrency.has("EUR") && !converted ? null : total + (nav ?? 0),
            partial, tracks_brokerage: tracksBrokerage, valuation_date: portfolio?.valuation_date ?? null,
            history: trackedHistory(movements.results, valuations.results, tracksBrokerage, today),
            portfolio_history: valuations.results.slice(-90)
        }
    };
}

export async function upcomingPayments(db, userId, today) {
    const start = offset(today, -30);
    const end = offset(today, 29);
    const months = [];
    const cursor = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
    while (cursor.toISOString().slice(0, 7) <= end.slice(0, 7)) {
        months.push(cursor.toISOString().slice(0, 7));
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    const [[versions, paid, categories], ...income] = await Promise.all([
        db.batch([
            loadVersions(db, userId, end),
            db.prepare("SELECT * FROM fixed_expense_payments WHERE user_id=? AND scheduled_date BETWEEN ? AND ?")
                .bind(userId, start, end),
            db.prepare("SELECT id,icon FROM expense_categories WHERE user_id=?").bind(userId)
        ]),
        ...months.map(month => monthlyPayments(db, userId, month))
    ]);
    const icons = new Map(categories.results.map(category => [category.id, category.icon]));
    const payments = [
        ...income.flat().filter(item => !item.confirmed).map(item => ({ ...item, type: "income" })),
        ...months.flatMap(month => fixedOccurrences(versions.results, paid.results, month))
            .filter(item => !item.payment_date)
            .map(item => ({ ...item, type: "expenses", icon: icons.get(item.category_id), currency: "EUR" }))
    ].filter(item => item.scheduled_date >= start && item.scheduled_date <= end)
        .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
    const rows = payments.map(({ name, category, scheduled_date, expected_amount_cents, currency, type, icon }) =>
        ({ name, category, date: scheduled_date, cents: expected_amount_cents, currency, type, icon }));
    return { upcoming: rows.filter(row => row.date >= today), overdue: rows.filter(row => row.date < today) };
}
