import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTestHarness, unstable_readConfig as readConfig } from "wrangler";
import { deploymentPolicy, setupTokenMatches } from "../src/lib/deployment.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configPath = "wrangler.toml";
const secret = "isolated-test-auth-key-not-a-production-secret";
const setupToken = "isolated_setup_token_used_only_by_the_test_harness";
const bootstrapSecrets = {
    BETTER_AUTH_SECRET: secret,
    ACCOUNT_SETUP_TOKEN: setupToken,
    IBKR_TOKEN_KEY: Buffer.alloc(32, 13).toString("base64"),
    IBKR_SYNC_SECRET: "ab".repeat(32),
    IBKR_GITHUB_DISPATCH_TOKEN: "synthetic-dispatch-token",
    IBKR_SYNC_OWNER_ID: "designated-test-owner",
    IBKR_SYNC_ACCOUNT_ID: "FIXTURE1"
};
const prodOrigin = "https://budget-app.fixture.workers.dev";

test("production and development are isolated in Wrangler configuration", () => {
    const config = fileURLToPath(new URL("../wrangler.toml", import.meta.url));
    const local = readConfig({ config }, { hideWarnings: true });
    const prod = readConfig({ config, env: "production" }, { hideWarnings: true });
    assert.equal(local.dev.port, 8787);
    assert.notEqual(local.name, prod.name);
    assert.equal(local.workers_dev, false);
    assert.equal(prod.workers_dev, true);
    assert.equal(prod.preview_urls, false);
    assert.deepEqual(prod.triggers.crons, ["*/5 * * * *"]);
    assert.equal(prod.version_metadata.binding, "CF_VERSION_METADATA");
    assert.equal(prod.observability.enabled, false);
    assert.deepEqual(prod.triggers.crons, ["*/5 * * * *"]);
    assert.ok(prod.assets.run_worker_first.includes("/api/*"));
    assert.equal(prod.assets.not_found_handling, "none");
    assert.notEqual(local.d1_databases[0].database_id, prod.d1_databases[0].database_id);
    assert.equal(prod.d1_databases[0].remote, false);
    assert.equal(deploymentPolicy({ APP_ENV: "production", BETTER_AUTH_SECRET: secret,
        BETTER_AUTH_URL: "http://127.0.0.1:8787" }), null);
    assert.equal(deploymentPolicy({ APP_ENV: "development", BETTER_AUTH_SECRET: secret,
        BETTER_AUTH_URL: prodOrigin }), null);
});

test("baseline is safe on a populated database and does not recreate legacy financial tables", () => {
    const db = new DatabaseSync(":memory:");
    const baseline = readFileSync(new URL("../migrations/0000_initial.sql", import.meta.url), "utf8");
    db.exec(baseline);
    db.exec(`
        INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt)
        VALUES ('legacy','Legacy','legacy@example.test',0,1,1);
        INSERT INTO income_sources(user_id,name,amount_cents,frequency) VALUES ('legacy','Legacy salary',10000,'monthly');
    `);
    db.exec(readFileSync(new URL("../migrations/0001_income_confirmation.sql", import.meta.url), "utf8"));
    db.exec(baseline);
    assert.equal(db.prepare("SELECT amount_cents FROM income_source_versions").get().amount_cents, 10000);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM user").get().count, 1);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
});

test("production setup tokens must be long and equal", async () => {
    assert.equal(await setupTokenMatches(setupToken, setupToken), true);
    assert.equal(await setupTokenMatches(setupToken, setupToken + "x"), false);
    assert.equal(await setupTokenMatches("short", "short"), false);
});

test("isolated production-mode Worker serves assets and permits exactly one private owner", async t => {
    const harness = createTestHarness({
        root,
        workers: [{ configPath, env: "production", vars: { BETTER_AUTH_URL: prodOrigin }, secrets: bootstrapSecrets }]
    });
    t.after(() => harness.close());
    await harness.listen();
    const worker = harness.getWorker();
    await worker.applyD1Migrations("DB");

    const request = (path, init) => worker.fetch(prodOrigin + path, init);
    const post = (path, data, headers = {}) => request(path, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data)
    });

    const rootResponse = await request("/");
    assert.equal(rootResponse.status, 200);
    assert.match(rootResponse.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.match(await rootResponse.text(), /Budget App/);
    const insecure = await worker.fetch(prodOrigin.replace("https:", "http:") + "/", { redirect: "manual" });
    assert.equal(insecure.status, 308);
    assert.equal(insecure.headers.get("location"), prodOrigin + "/");
    const module = await request("/js/api.js");
    assert.equal(module.status, 200);
    assert.match(module.headers.get("cache-control"), /no-cache/);
    assert.doesNotMatch(await module.text(), /http:\/\/127\.0\.0\.1|localhost/);
    const unknown = await request("/api/not-a-route", { headers: { Accept: "text/html" } });
    assert.equal(unknown.status, 404);
    assert.match(unknown.headers.get("content-type"), /application\/json/);
    assert.match(unknown.headers.get("cache-control"), /private, no-store/);
    assert.equal((await request("/api/db-test")).status, 404);
    assert.equal((await request("/api/finance/dashboard")).status, 401);
    assert.equal((await request("/api/finance/ibkr")).status, 401);
    assert.equal((await post("/api/service/ibkr/report", {})).status, 401);
    const appConfig = await (await request("/api/config")).json();
    assert.equal(appConfig.registrationEnabled, false);
    assert.match(appConfig.version, /^\d+\.\d+\.\d+$/);

    const user = { name: "Owner fixture", email: "private@example.test", password: "a-test-password-long-enough" };
    const publicSignup = await post("/api/auth/sign-up/email", user, { Origin: prodOrigin });
    assert.ok([400, 403, 404].includes(publicSignup.status));
    assert.equal((await post("/api/setup/account", user)).status, 404);
    const authorization = { Authorization: `Bearer ${setupToken}` };
    const claims = await Promise.all([
        post("/api/setup/account", user, authorization),
        post("/api/setup/account", user, authorization)
    ]);
    assert.deepEqual(claims.map(response => response.status).sort(), [201, 409]);
    assert.equal(claims.find(response => response.status === 201).headers.get("set-cookie"), null);
    const { DB } = await worker.getEnv();
    assert.equal((await DB.prepare("SELECT COUNT(*) AS count FROM user").first()).count, 1);
    await DB.prepare(`INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt)
        VALUES(?,?,?,0,1,1)`).bind(bootstrapSecrets.IBKR_SYNC_OWNER_ID, "Service fixture", "fixture@example.test").run();
    const syncJob = await DB.prepare(`INSERT INTO ibkr_jobs(user_id,kind,provider,status,phase,workflow_run,due)
        VALUES(?,'connect','github','waiting','running','123',?) RETURNING id`)
        .bind(bootstrapSecrets.IBKR_SYNC_OWNER_ID, Date.now() + 60_000).first();
    const failure = JSON.stringify({ category: "report_too_large" });
    const time = String(Date.now());
    const nonce = randomBytes(16).toString("hex");
    const digest = createHash("sha256").update(failure).digest("hex");
    const signature = createHmac("sha256", Buffer.from(bootstrapSecrets.IBKR_SYNC_SECRET, "hex"))
        .update(["ibkr-sync-v1", "fail", time, nonce, "123", syncJob.id, digest].join("\n")).digest("hex");
    const failedCallback = await request("/api/service/ibkr/fail", { method: "POST", body: failure, headers: {
        "content-type": "application/json", "x-sync-time": time, "x-sync-nonce": nonce,
        "x-sync-run": "123", "x-sync-job": String(syncJob.id), "x-sync-signature": signature
    } });
    assert.equal(failedCallback.status, 204);
    const failedJob = await DB.prepare("SELECT status, error, imported FROM ibkr_jobs WHERE id=?").bind(syncJob.id).first();
    assert.equal(failedJob.status, "failed");
    assert.match(failedJob.error, /650,000 bytes/);
    assert.equal(failedJob.imported, 0);

    const credentials = { email: user.email, password: user.password };
    assert.equal((await post("/api/auth/sign-in/email", credentials, { Origin: "https://other.invalid" })).status, 403);
    const signedIn = await post("/api/auth/sign-in/email", credentials, { Origin: prodOrigin });
    assert.equal(signedIn.status, 200);
    const sessionCookie = signedIn.headers.getSetCookie().find(value => value.includes("session_token="));
    assert.match(sessionCookie, /(?:;|^)\s*Secure(?:;|$)/i);
    assert.match(sessionCookie, /HttpOnly/i);
    assert.match(sessionCookie, /SameSite=Lax/i);
    assert.match(signedIn.headers.get("cache-control"), /no-store/);
    const cookie = sessionCookie.split(";")[0];
    const ibkr = await request("/api/finance/ibkr", { headers: { cookie } });
    assert.equal(ibkr.status, 200);
    const ibkrState = await ibkr.json();
    assert.equal(ibkrState.provider, "github");
    assert.equal(ibkrState.syncReady, false);
    assert.deepEqual(ibkrState.jobs, []);
    assert.equal((await post("/api/finance/ibkr/connection", { trackingStart: "2026-01-01" },
        { cookie, Origin: prodOrigin })).status, 503);
    const privateData = await request("/api/finance/dashboard", { headers: { cookie } });
    assert.equal(privateData.status, 200);
    const owner = await DB.prepare("SELECT id FROM user WHERE email=?").bind(credentials.email).first();
    const month = new Date().toISOString().slice(0, 7);
    const date = `${month}-01`;
    await DB.prepare(`INSERT INTO ibkr_connections(user_id,account_id,query_id,tracking_start)
        VALUES(?,'FIXTURE1','1',?)`).bind(owner.id, date).run();
    await DB.prepare(`INSERT INTO ibkr_transactions(user_id,source_id,date,type,eur_cents,observed_to,detail)
        VALUES(?,'cash:budget',?,'transfer_unclassified',2500,?,?)`).bind(owner.id, date, date,
        JSON.stringify({ amount: "25", currency: "EUR", name: "Synthetic cash transfer" })).run();
    const review = await (await request("/api/finance/ibkr/transfer-reviews", { headers: { cookie } })).json();
    assert.equal(review.unresolved, 1);
    const payload = JSON.stringify({ classification: "deposit", confirm: true, revision: review.transfers[0].revision });
    const saved = await request("/api/finance/ibkr/transfer-reviews/cash%3Abudget", { method: "PUT", body: payload,
        headers: { cookie, Origin: prodOrigin, "content-type": "application/json" } });
    assert.equal(saved.status, 200);
    const dashboard = await (await request("/api/finance/dashboard", { headers: { cookie } })).json();
    const expenses = await (await request(`/api/finance/expenses?month=${month}`, { headers: { cookie } })).json();
    assert.equal(dashboard.brokerage_transfer_cents, 2500);
    assert.equal(expenses.brokerage_transfer_cents, 2500);
    const dashboardMonth = await request(`/api/finance/dashboard/month?month=${month}`, { headers: { cookie } });
    assert.equal(dashboardMonth.status, 200);
    const selected = await dashboardMonth.json();
    assert.equal(selected.available_money_cents, expenses.available_cents);
    assert.equal(selected.brokerage_transfer_cents, expenses.brokerage_transfer_cents);
    assert.equal(selected.assets, undefined);
    const development = await request("/api/finance/dashboard/development", { headers: { cookie } });
    assert.equal(development.status, 200);
    assert.deepEqual((await development.json()).months.at(-1), {
        month, income_cents: dashboard.income.monthly_received_cents_eur,
        expenses_cents: expenses.total_cents, available_cents: expenses.available_cents
    });
    assert.equal((await request("/api/finance/dashboard/development")).status, 401);
    assert.equal((await request("/api/finance/dashboard/month?month=2026-13", { headers: { cookie } })).status, 400);
    assert.equal((await request("/api/finance/dashboard/month")).status, 401);
    assert.match(privateData.headers.get("cache-control"), /no-store/);
    assert.equal((await post("/api/auth/sign-out", {}, { cookie, "Sec-Fetch-Site": "cross-site" })).status, 403);
    assert.equal((await post("/api/auth/sign-out", {}, { cookie, Origin: prodOrigin })).status, 200);
    assert.equal((await request("/api/finance/dashboard", { headers: { cookie } })).status, 401);
});
