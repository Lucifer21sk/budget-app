import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { preferencePatch } from "../src/lib/settings.mjs";

const origin = "http://127.0.0.1:8787";
const root = fileURLToPath(new URL("../", import.meta.url));
const password = "Synthetic-password-472";

test("settings preference allowlist rejects unsupported and inherited field names", () => {
    assert.deepEqual(preferencePatch({ theme: "dark", chart_period: "all" }), { theme: "dark", chart_period: "all" });
    for (const body of [null, [], {}, { user_id: "another" }, { theme: "auto" }, { chart_period: 6 },
        { date_format: "__proto__" }, JSON.parse('{"__proto__":"system"}'), { timezone: "Europe/London" }]) {
        assert.equal(preferencePatch(body), null);
    }
});

test("Settings account operations and bounded financial downloads on an isolated Worker", async t => {
    const harness = createTestHarness({ root, workers: [{ configPath: "wrangler.toml",
        vars: { BETTER_AUTH_URL: origin }, secrets: { BETTER_AUTH_SECRET: "isolated-settings-fixture-test-key-not-production" }
    }] });
    t.after(() => harness.close());
    await harness.listen();
    const worker = harness.getWorker();
    await worker.applyD1Migrations("DB");
    const { DB } = await worker.getEnv();
    const request = (path, cookie, method = "GET", data, headers = {}) => worker.fetch(origin + path, {
        method, headers: { Origin: origin, "content-type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...headers },
        ...(data === undefined ? {} : { body: JSON.stringify(data) })
    });
    const cookieOf = response => response.headers.getSetCookie().find(value => value.includes("session_token="))?.split(";")[0];
    const register = email => request("/api/auth/sign-up/email", null, "POST", { name: email.split("@")[0], email, password });
    const login = (email, value = password) => request("/api/auth/sign-in/email", null, "POST", { email, password: value });
    const aEmail = "settings-one@example.test";
    const bEmail = "settings-two@example.test";
    const signup = await register(aEmail);
    assert.equal(signup.status, 200);
    const a = cookieOf(signup);
    assert.ok(a);
    const aUser = (await signup.json()).user;
    const bSignup = await register(bEmail);
    const b = cookieOf(bSignup);
    const bUser = (await bSignup.json()).user;
    const defaults = { theme: "system", date_format: "DD.MM.YYYY", chart_period: "6" };
    assert.equal((await request("/api/settings")).status, 401);
    assert.equal((await request("/api/settings/export?sections=all")).status, 401);
    assert.deepEqual((await (await request("/api/settings", a)).json()).preferences, defaults);
    const patched = await request("/api/settings", a, "PATCH", { theme: "dark" });
    assert.deepEqual(await patched.json(), { ...defaults, theme: "dark" });
    assert.equal((await request("/api/settings", a, "PATCH", { theme: "invalid" })).status, 400);
    assert.equal((await request("/api/settings", a, "PATCH", { date_format: "YYYY-MM-DD" })).status, 200);
    assert.equal((await request("/api/settings", a, "PATCH", { theme: "light" }, { Origin: "https://other.invalid" })).status, 403);
    assert.deepEqual((await (await request("/api/settings", b)).json()).preferences, defaults);
    assert.equal((await DB.prepare("SELECT COUNT(*) AS count FROM user_settings").first()).count, 1);

    assert.equal((await request("/api/settings/profile", a, "PATCH", { name: " " })).status, 400);
    const profile = await request("/api/settings/profile", a, "PATCH", { name: "  New Name ", email: bEmail });
    assert.deepEqual(await profile.json(), { name: "New Name" });
    const session = await (await request("/api/auth/get-session", a)).json();
    assert.equal(session.user.name, "New Name");
    assert.equal(session.user.email, aEmail);
    assert.deepEqual(Object.keys(session), ["user"]);
    assert.equal((await request("/api/auth/list-sessions", a)).status, 404);

    const otherA = cookieOf(await login(aEmail));
    const otherB = cookieOf(await login(bEmail));
    const list = await (await request("/api/settings/sessions", a)).json();
    assert.equal(list.length, 2);
    assert.equal(list.filter(session => session.current).length, 1);
    assert.ok(list.every(session => !session.token && !session.userAgent && !session.ipAddress));
    const foreign = (await (await request("/api/settings/sessions", otherB)).json()).find(session => session.current);
    const current = list.find(session => session.current);
    assert.equal((await request(`/api/settings/sessions/${current.id}`, a, "DELETE")).status, 400);
    assert.equal((await request(`/api/settings/sessions/${foreign.id}`, a, "DELETE")).status, 404);
    assert.equal((await request(`/api/settings/sessions/${list.find(session => !session.current).id}`, a, "DELETE")).status, 200);
    assert.equal((await request("/api/settings", otherA)).status, 401);
    const another = cookieOf(await login(aEmail));
    assert.deepEqual(await (await request("/api/settings/sessions/revoke-others", a, "POST")).json(), { revoked: true });
    assert.equal((await request("/api/settings", another)).status, 401);
    assert.equal((await request("/api/settings", a)).status, 200);

    const replacement = "Replacement-password-755";
    const wrong = await request("/api/settings/password", a, "POST",
        { currentPassword: "wrong", newPassword: replacement, revokeOtherSessions: true });
    assert.equal(wrong.status, 400);
    assert.match((await wrong.json()).error, /incorrect/);
    const pending = cookieOf(await login(aEmail));
    const changed = await request("/api/settings/password", a, "POST",
        { currentPassword: password, newPassword: replacement, revokeOtherSessions: true });
    assert.equal(changed.status, 200);
    assert.deepEqual(await changed.json(), { changed: true });
    const rotated = cookieOf(changed);
    assert.ok(rotated);
    assert.equal((await request("/api/settings", rotated)).status, 200);
    assert.equal((await request("/api/settings", pending)).status, 401);
    assert.ok((await login(aEmail)).status >= 400);
    assert.equal((await login(aEmail, replacement)).status, 200);

    await DB.batch([
        DB.prepare(`INSERT INTO income_transactions(user_id,description,amount_cents,income_date,notes)
            VALUES (?,'  =1+1',4500,'2026-01-15',?), (?,'Prior',100,'2025-01-15',NULL),
                   (?,'Private other owner',500,'2026-01-15',NULL)`)
            .bind(aUser.id, 'quote " and\nnewline', aUser.id, bUser.id),
        DB.prepare(`INSERT INTO expense_categories(id,user_id,name,name_key,icon,color)
            VALUES (1,?,'Rent','rent','house','blue')`).bind(aUser.id),
        DB.prepare(`INSERT INTO fixed_expenses(id,user_id,name,category,amount_cents,frequency)
            VALUES (1,?,'Rent','Rent',10000,'monthly')`).bind(aUser.id),
        DB.prepare(`INSERT INTO fixed_expense_versions(source_id,effective_date,name,category_id,amount_cents,
                frequency,start_date,monthly_day,is_active)
            VALUES (1,'2026-01-01','Rent',1,10000,'monthly','2026-01-01',15,1)`),
        DB.prepare(`INSERT INTO fixed_expense_payments(source_id,user_id,scheduled_date,name,category_id,
                expected_amount_cents,actual_amount_cents,payment_date)
            VALUES (1,?,'2026-01-15','Rent',1,10000,9600,'2026-02-01')`).bind(aUser.id),
        DB.prepare(`INSERT INTO savings_goals(id,user_id,name,target_amount_cents)
            VALUES (1,?,'Emergency fund',20000)`).bind(aUser.id),
        DB.prepare(`INSERT INTO savings_transactions(user_id,goal_id,transaction_type,amount_cents,transaction_date)
            VALUES (?,1,'deposit',4000,'2026-01-16'), (?,1,'withdrawal',1000,'2026-02-02')`)
            .bind(aUser.id, aUser.id),
        DB.prepare(`INSERT INTO ibkr_connections(user_id,account_id,token_cipher,query_id,tracking_start)
            VALUES (?,'PRIVATE_ACCOUNT','PRIVATE_SECRET','PRIVATE_QUERY','2026-01-01')`).bind(aUser.id),
        DB.prepare(`INSERT INTO ibkr_snapshots(user_id,date,nav_cents,detail) VALUES (?,'2026-01-10',null,?)`)
            .bind(aUser.id, JSON.stringify({ nav: "342", base: "USD", injected: "PRIVATE_SECRET",
                holdings: [{ symbol: "SYN", eur_cents: null, unrealized_cents: null }],
                cash: [{ currency: "USD", balance: "4", eur_cents: null }] })),
        DB.prepare(`INSERT INTO ibkr_transactions(user_id,source_id,date,type,eur_cents,observed_to,detail)
            VALUES (?,'fixture:1','2026-01-09','withdrawal',null,'2026-01-10',?)`)
            .bind(aUser.id, JSON.stringify({ currency: "USD", amount: "-20", token: "PRIVATE_SECRET" }))
    ]);
    const params = "&range=custom&from=2026-01-01&to=2026-01-31";
    const exported = await request(`/api/settings/export?sections=all${params}`, rotated);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-disposition"), /attachment/);
    assert.match(exported.headers.get("cache-control"), /no-store/);
    const raw = await exported.text();
    assert.doesNotMatch(raw, /PRIVATE_|Private other owner|Prior|session_token|password/);
    const json = JSON.parse(raw);
    assert.equal(json.schema_version, 1);
    assert.equal(json.reporting_currency, "EUR");
    assert.equal(json.sections.income.received_income.length, 1);
    assert.equal(json.sections.expenses.fixed_allocations[0].expected_amount_cents, 10000);
    assert.equal(json.sections.expenses.fixed_allocations[0].allocated_amount_cents, 9600);
    assert.deepEqual(json.sections.expenses.fixed_confirmations, []);
    assert.equal(json.sections.savings.savings_goals[0].current_balance_cents, 3000);
    assert.deepEqual(json.sections.savings.savings_transactions.map(row => [row.goal_id, row.amount_cents]), [[1, 4000]]);
    assert.equal(json.sections.investments.portfolio_valuations[0].nav_cents, null);
    assert.equal(json.sections.investments.portfolio_holdings[0].unrealized_cents, null);
    assert.equal(json.sections.investments.portfolio_transactions[0].amount, "-20");
    const csv = await request(`/api/settings/export?sections=income&table=received_income&format=csv${params}`, rotated);
    assert.equal(csv.status, 200);
    const csvText = await csv.text();
    assert.match(csvText, /"'  =1\+1"/);
    assert.match(csvText, /"quote "" and\nnewline"/);
    assert.doesNotMatch(csvText, /Prior|Private other owner/);
    await DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1001)
        INSERT INTO income_transactions(user_id,description,amount_cents,income_date)
        SELECT ?,'bulk fixture',1,'2026-01-20' FROM n`).bind(aUser.id).run();
    const oversized = await request(`/api/settings/export?sections=income${params}`, rotated);
    assert.equal(oversized.status, 413);
    assert.equal(oversized.headers.get("content-disposition"), null);
});
