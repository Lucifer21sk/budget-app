import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { dashboardAssets, upcomingPayments } from "../lib/dashboard.mjs";
import { monthlyExpenses, receivedIncome } from "../lib/expenses.js";
import { monthlyDevelopment } from "../lib/monthly-development.mjs";
import { todayKey, validMonth } from "../lib/income.js";

const dashboard = new Hono();
dashboard.use("*", requireAuth);

async function monthlySummary(db, userId, period, rates) {
    const income = await receivedIncome(db, userId, period, rates);
    const expenses = await monthlyExpenses(db, userId, period, income, rates);
    const [year, month] = period.split("-").map(Number);
    return {
        period: { year, month },
        income: { monthly_received_cents_eur: income, monthly_recurring_cents_eur: income },
        fixed_expenses: { monthly_recurring_cents_eur: expenses.fixed_cents },
        everyday_expenses: { this_month_cents: expenses.everyday_cents },
        expenses_cents: expenses.total_cents,
        savings_transfer_cents: expenses.savings_cents,
        brokerage_transfer_cents: expenses.brokerage_transfer_cents,
        brokerage_unconverted: expenses.brokerage_unconverted,
        brokerage_unclassified: expenses.brokerage_unclassified,
        available_money_cents: expenses.available_cents
    };
}

async function respond(c, includeOverview) {
    const today = todayKey();
    const month = c.req.query("month") ?? today.slice(0, 7);
    if (!validMonth(month)) return c.json({ error: "Invalid month." }, 400);
    const db = c.env.DB;
    const userId = c.get("user").id;
    try {
        const rates = new Map();
        const monthly = monthlySummary(db, userId, month, rates);
        if (!includeOverview) return c.json(await monthly);
        const [summary, overview, payments] = await Promise.all([
            monthly, dashboardAssets(db, userId, rates), upcomingPayments(db, userId, today)
        ]);
        return c.json({ ...summary, ...overview, payments, today });
    } catch {
        return c.json({ error: "Could not load dashboard" }, 500);
    }
}

dashboard.get("/", c => respond(c, true));
dashboard.get("/month", c => respond(c, false));
dashboard.get("/development", async c => {
    const end = todayKey().slice(0, 7);
    try {
        const months = await monthlyDevelopment(c.env.DB, c.get("user").id, end);
        return c.json({ end, months });
    } catch {
        return c.json({ error: "Could not load monthly financial development." }, 500);
    }
});

export default dashboard;
