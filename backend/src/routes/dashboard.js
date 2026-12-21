import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { portfolioOverview } from "../lib/ibkr/portfolio.mjs";

import { monthlyExpenses, receivedIncome } from "../lib/expenses.js";

const dashboard = new Hono();

dashboard.use("*", requireAuth);

// GET dashboard summary
dashboard.get("/", async (c) => {
    const user = c.get("user");
    const exchangeRateCache = new Map();

    try {
        const period = new Date().toISOString().slice(0, 7);
        const [year, month] = period.split("-").map(Number);
        const monthlyIncome = await receivedIncome(c.env.DB, user.id, period, exchangeRateCache);
        const { fixed_cents: monthlyFixed, everyday_cents: everydayExpenses, available_cents: available,
            brokerage_transfer_cents, brokerage_unconverted, brokerage_unclassified } =
            await monthlyExpenses(c.env.DB, user.id, period, monthlyIncome);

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

        const portfolio = await portfolioOverview(c.env.DB, user.id);

        return c.json({
            period: {
                year,
                month
            },
            income: {
                monthly_received_cents_eur: monthlyIncome,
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

            investments: portfolio,
            brokerage_transfer_cents, brokerage_unconverted, brokerage_unclassified,
            available_money_cents: available
        });

    } catch {
        return c.json({
            error: "Could not load dashboard"
        }, 500);
    }
});

export default dashboard;
