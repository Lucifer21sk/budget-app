import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { getEurRate, convertToEur } from "../lib/currency.js";

const dashboard = new Hono();

dashboard.use("*", requireAuth);

// GET dashboard summary
dashboard.get("/", async (c) => {
    const user = c.get("user");
    const exchangeRateCache = new Map();

    try {
        const today = new Date();
        const year = today.getFullYear();
        const month = String(today.getMonth() + 1).padStart(2, "0");

        const monthStart = `${year}-${month}-01`;

        const nextMonth = new Date(year, today.getMonth() + 1, 1);
        const monthEnd = nextMonth.toISOString().slice(0, 10);

        // Recurring income (EUR)
        const income = await c.env.DB.prepare(`
            SELECT
                COALESCE(SUM(
                    CASE frequency
                        WHEN 'weekly' THEN amount_cents * 52.0 / 12
                        WHEN 'monthly' THEN amount_cents
                        WHEN 'quarterly' THEN amount_cents / 3.0
                        WHEN 'yearly' THEN amount_cents / 12.0
                    END
                ), 0) AS monthly_income_cents
            FROM income_sources
            WHERE user_id = ? AND is_active = 1
        `).bind(user.id).first();

        const monthlyIncome = Math.round(
            Number(income.monthly_income_cents)
        );

        // Recurring fixed expenses (EUR)
        const fixed = await c.env.DB.prepare(`
            SELECT
                COALESCE(SUM(
                    CASE frequency
                        WHEN 'weekly' THEN amount_cents * 52.0 / 12
                        WHEN 'monthly' THEN amount_cents
                        WHEN 'quarterly' THEN amount_cents / 3.0
                        WHEN 'yearly' THEN amount_cents / 12.0
                    END
                ), 0) AS monthly_fixed_expenses_cents
            FROM fixed_expenses
            WHERE user_id = ? AND is_active = 1
        `).bind(user.id).first();

        const monthlyFixed = Math.round(
            Number(fixed.monthly_fixed_expenses_cents)
        );

        // Everyday expenses this month (EUR)
        const everyday = await c.env.DB.prepare(`
            SELECT COALESCE(SUM(amount_cents), 0) AS everyday_expenses_cents
            FROM everyday_expenses
            WHERE user_id = ?
            AND expense_date >= ?
            AND expense_date < ?
        `).bind(user.id, monthStart, monthEnd).first();

        const everydayExpenses = Number(
            everyday.everyday_expenses_cents
        );

        const available = monthlyIncome - monthlyFixed - everydayExpenses;

        // Savings goals and current balances
        const savings = await c.env.DB.prepare(`
            SELECT
                g.id,
                g.name,
                g.target_amount_cents,
                g.currency,
                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'deposit'
                            THEN t.amount_cents
                        WHEN t.transaction_type = 'withdrawal'
                            THEN -t.amount_cents
                        ELSE 0
                    END
                ), 0) AS current_balance_cents
            FROM savings_goals g
            LEFT JOIN savings_transactions t
                ON t.goal_id = g.id
                AND t.user_id = g.user_id
            WHERE g.user_id = ?
            AND g.is_active = 1
            GROUP BY g.id
            ORDER BY g.created_at DESC
        `).bind(user.id).all();

        const savingsGoals = savings.results.map(goal => ({
            id: goal.id,
            name: goal.name,
            currency: goal.currency,
            target_amount_cents: goal.target_amount_cents,
            current_balance_cents: goal.current_balance_cents,
            progress_percentage: goal.target_amount_cents > 0
                ? Math.round(
                    goal.current_balance_cents /
                    goal.target_amount_cents * 100
                )
                : 0
        }));

        const totalSavings = savingsGoals.reduce(
            (total, goal) => total + goal.current_balance_cents,
            0
        );

        const totalSavingsTarget = savingsGoals.reduce(
            (total, goal) => total + goal.target_amount_cents,
            0
        );

        // Investment portfolio summary grouped by currency
        const investmentSummary = await c.env.DB.prepare(`
            SELECT
                t.currency,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'buy'
                            THEN t.total_amount_cents
                        ELSE 0
                    END
                ), 0) AS total_purchases_cents,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'sell'
                            THEN t.total_amount_cents
                        ELSE 0
                    END
                ), 0) AS total_sales_cents,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'dividend'
                            THEN t.total_amount_cents
                        ELSE 0
                    END
                ), 0) AS total_dividends_cents,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'fee'
                            THEN t.total_amount_cents
                        ELSE 0
                    END
                ), 0) AS total_fees_cents

            FROM investment_transactions t
            WHERE t.user_id = ?
            GROUP BY t.currency
        `).bind(user.id).all();

        const investmentCount = await c.env.DB.prepare(`
            SELECT COUNT(*) AS investment_count
            FROM investments
            WHERE user_id = ?
        `).bind(user.id).first();

        const investmentTotalsEur = {
            total_purchases_cents: 0,
            total_sales_cents: 0,
            total_dividends_cents: 0,
            total_fees_cents: 0
        };

        const exchangeRatesUsed = [];

        for (const item of investmentSummary.results) {
            const exchange = await getEurRate(
                item.currency,
                exchangeRateCache
            );

            investmentTotalsEur.total_purchases_cents +=
                convertToEur(
                    Number(item.total_purchases_cents),
                    exchange.rate
                );

            investmentTotalsEur.total_sales_cents +=
                convertToEur(
                    Number(item.total_sales_cents),
                    exchange.rate
                );

            investmentTotalsEur.total_dividends_cents +=
                convertToEur(
                    Number(item.total_dividends_cents),
                    exchange.rate
                );

            investmentTotalsEur.total_fees_cents +=
                convertToEur(
                    Number(item.total_fees_cents),
                    exchange.rate
                );

            if (exchange.date) {
                exchangeRatesUsed.push(exchange);
            }
        }

        // Current holdings per investment
        const holdings = await c.env.DB.prepare(`
            SELECT
                i.id,
                i.symbol,
                i.name,
                i.currency,
                i.account_id,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'buy'
                            THEN t.quantity
                        WHEN t.transaction_type = 'sell'
                            THEN -t.quantity
                        ELSE 0
                    END
                ), 0) AS quantity_held,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'buy'
                            THEN t.total_amount_cents
                        ELSE 0
                    END
                ), 0) AS total_purchases_cents,

                COALESCE(SUM(
                    CASE
                        WHEN t.transaction_type = 'sell'
                            THEN t.total_amount_cents
                        ELSE 0
                    END
                ), 0) AS total_sales_cents

            FROM investments i
            LEFT JOIN investment_transactions t
                ON t.investment_id = i.id
                AND t.user_id = i.user_id
            WHERE i.user_id = ?
            GROUP BY i.id
            ORDER BY i.symbol ASC
        `).bind(user.id).all();

        const investmentHoldings = [];

        for (const item of holdings.results) {
            const exchange = await getEurRate(
                item.currency,
                exchangeRateCache
            );

            investmentHoldings.push({
                id: item.id,
                symbol: item.symbol,
                name: item.name,
                currency: item.currency,
                account_id: item.account_id,
                quantity_held: item.quantity_held,

                total_purchases_cents:
                    Number(item.total_purchases_cents),

                total_sales_cents:
                    Number(item.total_sales_cents),

                purchase_cost_cents_eur: convertToEur(
                    Number(item.total_purchases_cents),
                    exchange.rate
                )
            });
        }

        return c.json({
            period: {
                year,
                month: Number(month)
            },
            income: {
                monthly_recurring_cents_eur: monthlyIncome
            },
            fixed_expenses: {
                monthly_recurring_cents_eur: monthlyFixed
            },
            everyday_expenses: {
                this_month_cents: everydayExpenses
            },
            savings: {
                total_current_balance_cents: totalSavings,
                total_target_amount_cents: totalSavingsTarget,
                goals: savingsGoals
            },

            investments: {
                investment_count: investmentCount.investment_count,

                base_currency: "EUR",

                total_purchases_cents_eur:
                    investmentTotalsEur.total_purchases_cents,

                total_sales_cents_eur:
                    investmentTotalsEur.total_sales_cents,

                total_dividends_cents_eur:
                    investmentTotalsEur.total_dividends_cents,

                total_fees_cents_eur:
                    investmentTotalsEur.total_fees_cents,

                exchange_rates_used: exchangeRatesUsed,

                holdings: investmentHoldings
            },
            available_money_cents: available
        });

    } catch (error) {
        console.error("Dashboard error:", error);

        return c.json({
            error: "Could not load dashboard"
        }, 500);
    }
});

export default dashboard;
