import { Hono } from "hono";
import { createAuth } from "./auth.js";
import { requireAuth } from "./middleware/require-auth.js";
import incomeSources from "./routes/income-sources.js";
import incomeTransactions from "./routes/income-transactions.js";
import fixedExpenses from "./routes/fixed-expenses.js";
import everydayExpenses from "./routes/everyday-expenses.js";
import savings from "./routes/savings.js";
import investmentAccounts from "./routes/investment-accounts.js";
import investments from "./routes/investments.js";
import investmentTransactions from "./routes/investment-transactions.js";
import dashboard from "./routes/dashboard.js";


const app = new Hono();
app.route("/api/finance/income-sources", incomeSources);
app.route("/api/finance/income-transactions", incomeTransactions);
app.route("/api/finance/dashboard", dashboard);
app.route("/api/finance/fixed-expenses", fixedExpenses);
app.route("/api/finance/everyday-expenses", everydayExpenses);
app.route("/api/finance/savings", savings);
app.route("/api/finance/investment-accounts", investmentAccounts);
app.route("/api/finance/investments", investments);
app.route("/api/finance/investment-transactions", investmentTransactions);


// Health check
app.get("/api/health", (c) => {
    return c.json({
        status: "ok",
        message: "Budget App API is running!"
    });
});

// Database connection test
app.get("/api/db-test", async (c) => {
    try {
        const result = await c.env.DB
            .prepare("SELECT 1 AS test")
            .first();

        return c.json({
            status: "ok",
            database: "connected",
            result
        });
    } catch (error) {
        return c.json({
            status: "error",
            message: error.message
        }, 500);
    }
});

// Authentication routes
app.on(["GET", "POST"], "/api/auth/*", (c) => {
    const auth = createAuth(c.env);
    return auth.handler(c.req.raw);
});

// Protected user endpoint
app.get("/api/finance/me", requireAuth, (c) => {
    const user = c.get("user");

    return c.json({
        authenticated: true,
        user: {
            id: user.id,
            name: user.name,
            email: user.email
        }
    });
});

export default app;
