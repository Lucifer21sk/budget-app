import { Hono } from "hono";
import { createAuth } from "./auth.js";
import { requireAuth } from "./middleware/require-auth.js";
import incomeSources from "./routes/income-sources.js";
import incomeTransactions from "./routes/income-transactions.js";
import fixedExpenses from "./routes/fixed-expenses.js";
import everydayExpenses from "./routes/everyday-expenses.js";
import expenses from "./routes/expenses.js";
import savings from "./routes/savings.js";
import investmentAccounts from "./routes/investment-accounts.js";
import investments from "./routes/investments.js";
import investmentTransactions from "./routes/investment-transactions.js";
import ibkr from "./routes/ibkr.js";
import { runScheduledInvestments } from "./lib/ibkr/sync.mjs";
import { githubCallback, githubSelected, reconcileGithubJobs } from "./lib/ibkr/github.mjs";
import dashboard from "./routes/dashboard.js";
import { apiHeaders, deploymentPolicy, requestIsAllowed } from "./lib/deployment.mjs";
import { provisionOwner } from "./routes/owner-setup.js";
import settings from "./routes/settings.js";
import { publicUser, withAuthCookies } from "./lib/settings.mjs";
import { version } from "../package.json";


const app = new Hono();
app.notFound(c => c.json({ error: "Not found." }, 404));
app.onError((_error, c) => c.json({ error: "The service could not complete the request." }, 500));
app.get("/api/config", c => c.json({ registrationEnabled: deploymentPolicy(c.env).registration, version }));
app.route("/api/settings", settings);
app.route("/api/finance/income-sources", incomeSources);
app.route("/api/finance/income-transactions", incomeTransactions);
app.route("/api/finance/dashboard", dashboard);
app.route("/api/finance/fixed-expenses", fixedExpenses);
app.route("/api/finance/everyday-expenses", everydayExpenses);
app.route("/api/finance/expenses", expenses);
app.route("/api/finance/savings", savings);
for (const path of ["investment-accounts", "investments", "investment-transactions"]) {
    app.use(`/api/finance/${path}/*`, requireAuth, (c, next) => {
        return c.req.method === "GET" ? next() : c.json({ error: "Legacy investment records are read-only." }, 405);
    });
}
app.route("/api/finance/investment-accounts", investmentAccounts);
app.route("/api/finance/investments", investments);
app.route("/api/finance/investment-transactions", investmentTransactions);
app.route("/api/finance/ibkr", ibkr);
app.post("/api/service/ibkr/:action", c => githubCallback(c.env, c.req.raw, c.req.param("action")));


// Health check
app.get("/api/health", (c) => {
    return c.json({
        status: "ok",
        message: "Budget App API is running!"
    });
});

app.post("/api/setup/account", provisionOwner);

// Authentication routes
app.on(["GET", "POST"], "/api/auth/*", async c => {
    const operation = new URL(c.req.url).pathname.replace(/^\/api\/auth\//, "");
    if (!["get-session", "sign-in/email", "sign-up/email", "sign-out"].includes(operation)) {
        return c.json({ error: "Not found." }, 404);
    }
    const response = await createAuth(c.env).handler(c.req.raw);
    if (!response.ok || operation === "sign-out") return response;
    const data = await response.json();
    return withAuthCookies(response, data ? { user: publicUser(data.user) } : null);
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

export default {
    async fetch(request, env, ctx) {
        const policy = deploymentPolicy(env);
        if (!policy) return apiHeaders(Response.json({ error: "Application configuration is unavailable." }, { status: 503 }), false);
        const url = new URL(request.url);
        const shellRequest = !/^\/api(?:\/|$)/.test(url.pathname) && ["GET", "HEAD"].includes(request.method);
        if (shellRequest && policy.production && url.protocol === "http:") {
            url.protocol = "https:";
            if (url.origin === policy.origin) return Response.redirect(url, 308);
        }
        if (!requestIsAllowed(request, policy)) {
            return apiHeaders(Response.json({ error: "Request origin is not allowed." }, { status: 403 }), policy.secureCookies);
        }
        if (shellRequest && env.ASSETS) return env.ASSETS.fetch(request);
        return apiHeaders(await app.fetch(request, env, ctx), policy.secureCookies);
    },
    scheduled(_controller, env, ctx) {
        if (env.APP_ENV !== "production") return;
        if (!deploymentPolicy(env)) {
            console.warn("ibkr_flex", { category: "invalid_worker_configuration", source: "cron", versionId: env.CF_VERSION_METADATA?.id });
            return;
        }
        const work = githubSelected(env) ? reconcileGithubJobs(env) : runScheduledInvestments(env);
        ctx.waitUntil(work.catch(() => {
            console.error("ibkr_flex", { category: "unexpected_runtime_error", source: "cron", versionId: env.CF_VERSION_METADATA?.id });
        }));
    }
};
