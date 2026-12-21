import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { decryptToken, encryptToken } from "../src/lib/ibkr/credentials.mjs";
import { classifyCash, eurCents, parseFlexReport } from "../src/lib/ibkr/report.mjs";
import { parseXml } from "../src/lib/ibkr/xml.mjs";
import { fetchFlex } from "../src/lib/ibkr/service.mjs";
import { advanceJob, enqueue, nextSync, runScheduledInvestments } from "../src/lib/ibkr/sync.mjs";
import { brokerageBudget, portfolioHistory, portfolioOverview } from "../src/lib/ibkr/portfolio.mjs";

const secret = Buffer.alloc(32, 99).toString("base64");
const token = "123456789012345";
const xml = (deposit = "1000.20", end = "20261130") => `<?xml version="1.0"?>
<FlexQueryResponse><FlexStatements count="1"><FlexStatement accountId="FIXTURE1" fromDate="20261101" toDate="${end}">
 <AccountInformation accountId="FIXTURE1" currency="EUR"/>
 <EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="${end}" total="1200.20"/></EquitySummaryInBase>
 <OpenPositions><OpenPosition levelOfDetail="SUMMARY" conid="121" symbol="TEST" description="Test &amp; Fund"
  currency="USD" fxRateToBase="0.9" assetCategory="STK" position="1.234567890123" costBasisPrice="90"
  costBasisMoney="100" markPrice="100" positionValue="125" fifoPnlUnrealized="25"/></OpenPositions>
 <CashReport><CashReportCurrency currency="BASE_SUMMARY" endingCash="991"/>
  <CashReportCurrency currency="EUR" endingCash="1000"/><CashReportCurrency currency="USD" endingCash="-10" fxRateToBase="0.9"/></CashReport>
 <ChangeInNAV><ChangeInNAV reportDate="${end}" startingValue="0" endingValue="1200.20"
  depositsWithdrawals="1000.20" internalCashTransfers="0" assetTransfers="0" linkingAdjustments="0" realized="35" forexTranslation="-4"/></ChangeInNAV>
 <Trades><Trade tradeID="55" transactionID="500" levelOfDetail="EXECUTION" dateTime="20261105;121300" conid="121"
   symbol="TEST" assetCategory="STK" currency="USD" fxRateToBase="0.9" buySell="BUY" quantity="1.234567890123" notes="C"
   tradePrice="31" proceeds="-38.27" ibCommission="-1.2" ibCommissionCurrency="USD"/>
   <Trade tradeID="56" levelOfDetail="EXECUTION" tradeDate="20261112" conid="121" currency="EUR"
   buySell="BUY" notes="R" quantity="0.000123456789" proceeds="-5"/>
   <Trade tradeID="56" levelOfDetail="ORDER" tradeDate="20261112" currency="EUR" buySell="BUY" proceeds="-5"/></Trades>
 <CashTransactions>
  <CashTransaction type="Deposits/Withdrawals" transactionID="1" dateTime="20261103;000000" currency="EUR" amount="${deposit}" description="Electronic Fund Transfer"/>
  <CashTransaction type="Deposits/Withdrawals" transactionID="2" dateTime="20261104" currency="EUR" amount="-100" description="Bank Wire"/>
  <CashTransaction type="Deposits/Withdrawals" transactionID="3" dateTime="20261104" currency="EUR" amount="-845" description="Internal Transfer"/>
  <CashTransaction type="Deposits/Withdrawals" transactionID="4" dateTime="20261105" currency="EUR" amount="99999" description="Unknown source"/>
  <CashTransaction type="Dividends" transactionID="5" dateTime="20261112" currency="USD" conid="121" amount="7.5" description="Dividend"/>
  <CashTransaction type="Withholding Tax" transactionID="6" dateTime="20261112" currency="USD" amount="-1.5" fxRateToBase="0.9" description="Dividend tax"/>
 </CashTransactions>
</FlexStatement></FlexStatements></FlexQueryResponse>`;

function database() {
    const sql = new DatabaseSync(":memory:");
    sql.exec(`CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES ('owner'),('other');`);
    sql.exec(readFileSync(new URL("../migrations/0003_ibkr.sql", import.meta.url), "utf8"));
    function statement(query, args = []) {
        return {
            bind: (...values) => statement(query, values),
            async first() { return sql.prepare(query).get(...args) ?? null; },
            async all() { return { results: sql.prepare(query).all(...args) }; },
            async run() { return { meta: { changes: Number(sql.prepare(query).run(...args).changes) } }; }
        };
    }
    return {
        sql, prepare: statement,
        async batch(statements) {
            sql.exec("BEGIN");
            try {
                const results = [];
                for (const statement of statements) results.push(await statement.all());
                sql.exec("COMMIT");
                return results;
            } catch (error) {
                sql.exec("ROLLBACK");
                throw error;
            }
        }
    };
}

test("authenticated encryption uses unique nonces and binds tokens to their user", async () => {
    const first = await encryptToken(secret, "owner", token);
    const second = await encryptToken(secret, "owner", token);
    assert.notEqual(first, second);
    assert.ok(!first.includes(token));
    assert.equal(await decryptToken(secret, "owner", first), token);
    await assert.rejects(decryptToken(secret, "other", first));
    await assert.rejects(encryptToken("", "owner", token));
});

test("Flex XML validates configuration and preserves decimal quantities and report amounts", () => {
    assert.throws(() => parseXml('<!DOCTYPE evil SYSTEM "file:///test"><evil/>'));
    assert.throws(() => parseXml("<a><b></a>"));
    assert.throws(() => parseXml("<a>&unknown;</a>"));
    assert.throws(() => parseXml('<a x="a" x="b"/>'));
    assert.throws(() => parseFlexReport(xml().replace("currency=\"EUR\"/>", "/>")), /base currency/);
    assert.throws(() => parseFlexReport(xml().replace("<OpenPosition levelOfDetail", '<OpenPosition accountId="OTHER" levelOfDetail')), /multiple accounts/);
    assert.ok(!parseFlexReport(xml().replace('dateTime="20261103;000000"', 'reportDate="20261103"'))
        .transactions.some(item => item.type === "deposit"));
    const report = parseFlexReport(xml());
    assert.equal(report.to, "2026-11-30");
    const snapshot = report.snapshots[0];
    assert.equal(snapshot.nav_cents, 120020);
    assert.equal(snapshot.performance.profit_cents, 20000);
    assert.equal(snapshot.performance.realized_cents, 3500);
    assert.equal(snapshot.holdings[0].name, "Test & Fund");
    assert.equal(snapshot.holdings[0].quantity, "1.234567890123");
    assert.equal(snapshot.holdings[0].unrealized_cents, 2250);
    assert.deepEqual(snapshot.cash.map(item => item.eur_cents), [100000, -900]);
    assert.deepEqual(report.transactions.map(item => item.type),
        ["buy","reinvestment","deposit","withdrawal","internal","transfer_unclassified","dividend","tax"]);
    assert.equal(report.transactions[0].commission, "-1.2");
    assert.equal(report.transactions[0].cancelled, 0);
    assert.equal(report.transactions[0].commission_eur_cents, -108);
    assert.equal(report.transactions.find(item => item.type === "tax").eur_cents, -135);
    assert.equal(report.transactions.find(item => item.type === "dividend").eur_cents, null);
    assert.equal(eurCents("-0.005", "1"), -1);
    assert.equal(eurCents("1.23456789", "0.823456789"), 102);
    assert.equal(eurCents("9007199254740991", "1"), null);
    assert.equal(classifyCash({type:"Other",description:"Bank wire",amount:"12"}), "other");
});

test("Flex validates generation/retrieval, fixes hosts, and redacts service bodies", async () => {
    const fake = async (url, options) => {
        assert.equal(url.hostname, "ndcdyn.interactivebrokers.com");
        assert.equal(options.redirect, "manual");
        assert.equal(options.cache, "no-store");
        assert.equal(options.headers["User-Agent"], "BudgetApp/1.0");
        assert.equal(url.searchParams.get("v"), "3");
        return new Response("<FlexStatementResponse><Status>Success</Status><ReferenceCode>123</ReferenceCode><url>https://untrusted.invalid</url></FlexStatementResponse>");
    };
    assert.deepEqual(await fetchFlex({ token, query:"12345" }, fake), { reference:"123" });
    await assert.rejects(fetchFlex({ token, query:"12345" }, async () => {
        throw new Error(`Network ${token}`);
    }), error => error.retry && !error.message.includes(token));
    await assert.rejects(fetchFlex({ token, reference:"123" }, async () => new Response(
        `<FlexStatementResponse><ErrorCode>1012</ErrorCode><ErrorMessage>${token}</ErrorMessage></FlexStatementResponse>`
    )), error => /expired/.test(error.message) && !error.message.includes(token));
});

test("Flex diagnostics classify failures without emitting credentials or response contents", async () => {
    const query = "871234";
    const reference = "885321";
    const sensitive = `https://private.invalid/?t=${token}&q=${query}&reference=${reference}`;
    const cases = [
        ["timeout", () => { throw new DOMException(sensitive, "TimeoutError"); }],
        ["dns_failure", () => { throw new TypeError(sensitive, { cause: { code: "ENOTFOUND" } }); }],
        ["tls_failure", () => { throw new Error(`TLS handshake failed: ${sensitive}`); }],
        ["unsupported_fetch_configuration", () => { throw new TypeError(`Unsupported cache mode: ${sensitive}`); }],
        ["network_failure", () => { throw new TypeError(`fetch failed: ${sensitive}`); }],
        ["unexpected_runtime_error", () => { throw new Error(sensitive); }],
        ["http_redirect", () => Response.redirect(sensitive, 302), 302],
        ["http_error", () => new Response(sensitive, { status: 503 }), 503],
        ["ibkr_xml_error", () => new Response(`<FlexStatementResponse><ErrorCode>1019</ErrorCode><ErrorMessage>${sensitive.replaceAll("&", "&amp;")}</ErrorMessage></FlexStatementResponse>`), 200, "1019"],
        ["ibkr_xml_error", () => new Response(`<FlexStatementResponse><ErrorCode>${reference}</ErrorCode></FlexStatementResponse>`), 200, "unknown"],
        ["invalid_response", () => new Response(sensitive), 200]
    ];
    for (const [category, reply, status, ibkrCode] of cases) {
        const events = [];
        let calls = 0;
        await assert.rejects(fetchFlex({ token, query, reference }, async (url, options) => {
            calls++;
            assert.equal(url.searchParams.get("q"), reference);
            assert.equal(options.redirect, "manual");
            return reply();
        }, event => events.push(event)), error => !error.message.includes(token) && !error.message.includes(reference));
        assert.equal(calls, 1);
        assert.equal(events.length, 1);
        const [{ elapsedMs, ...event }] = events;
        assert.ok(Number.isInteger(elapsedMs) && elapsedMs >= 0);
        assert.deepEqual(event, { category, operation: "GetStatement", ...(status && { status }), ...(ibkrCode && { ibkrCode }) });
    }
});

test("Cron resumes existing connection tests without a connection and respects retry delays", async () => {
    const db = database();
    const env = { DB: db, IBKR_TOKEN_KEY: secret };
    const cipher = await encryptToken(secret, "owner", token);
    const { id } = await enqueue(db, "owner", "test", { query_id: "100" }, cipher);
    const getJob = () => db.sql.prepare("SELECT * FROM ibkr_jobs WHERE id=?").get(id);
    const releaseDelay = () => db.sql.prepare("UPDATE ibkr_jobs SET due=0 WHERE id=?").run(id);
    const calls = [];
    const request = async url => {
        calls.push(url.pathname.split("/").at(-1));
        if (calls.length === 1) return new Response(null, { status: 503 });
        if (calls.length === 2) return new Response("<FlexStatementResponse><Status>Success</Status><ReferenceCode>987</ReferenceCode></FlexStatementResponse>");
        assert.equal(url.searchParams.get("q"), "987");
        return new Response(xml());
    };
    await runScheduledInvestments(env, request);
    assert.equal(getJob().status, "queued");
    assert.equal(getJob().token_cipher, cipher);
    assert.equal(getJob().lease_until, 0);
    await runScheduledInvestments(env, request);
    assert.equal(calls.length, 1);
    releaseDelay();
    await runScheduledInvestments(env, request);
    assert.equal(getJob().status, "waiting");
    releaseDelay();
    await runScheduledInvestments(env, request);
    assert.deepEqual(calls, ["SendRequest", "SendRequest", "GetStatement"]);
    assert.equal(getJob().status, "success");
    assert.equal(getJob().imported, 0);
    assert.equal(getJob().token_cipher, null);
    assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM ibkr_connections").get().n, 0);
});

test("durable sync leases, atomic imports, duplicate and corrected reports, FX, budget and failure recovery", async () => {
    const db = database();
    const env = { DB: db, IBKR_TOKEN_KEY:secret };
    const settings = { query_id:"100", history_query_id:null, tracking_start:"2026-11-04",
        auto_sync:0, sync_hour:12, sync_zone:"UTC", token_expires:null };
    const cipher = await encryptToken(secret, "owner", token);
    const run = await enqueue(db, "owner", "connect", settings, cipher);
    assert.equal(await enqueue(db, "owner", "sync"), null);
    let retrieval = 0;
    let generation = 0;
    let report = xml();
    let fail = false;
    const request = async url => {
        if (url.hostname === "api.frankfurter.dev") {
            return Response.json([
                { base:"USD",quote:"EUR",date:"2026-11-11",rate:0.91 },
                { base:"USD",quote:"EUR",date:"2026-11-13",rate:0.99 }
            ]);
        }
        if (url.pathname.endsWith("SendRequest")) {
            generation++;
            return new Response("<FlexStatementResponse><Status>Success</Status><ReferenceCode>987</ReferenceCode></FlexStatementResponse>");
        }
        retrieval++;
        if (fail) return new Response("<FlexStatementResponse><ErrorCode>1015</ErrorCode></FlexStatementResponse>");
        if (retrieval === 1) return new Response("<FlexStatementResponse><ErrorCode>1019</ErrorCode></FlexStatementResponse>");
        return new Response(report);
    };
    const releaseDelay = id => db.sql.prepare("UPDATE ibkr_jobs SET due=0 WHERE id=?").run(id);
    const row = id => db.sql.prepare("SELECT * FROM ibkr_jobs WHERE id=?").get(id);
    await advanceJob(env, run.id, "other", request);
    assert.equal(generation, 0);
    await Promise.all([advanceJob(env,run.id,"owner",request), advanceJob(env,run.id,"owner",request)]);
    assert.equal(generation, 1);
    assert.equal(row(run.id).status, "waiting");
    releaseDelay(run.id);
    await advanceJob(env,run.id,"owner",request);
    assert.equal(row(run.id).status, "waiting");
    assert.match(row(run.id).error, /still generating/);
    releaseDelay(run.id);
    await advanceJob(env,run.id,"owner",request);
    assert.equal(row(run.id).error, null);
    assert.equal(row(run.id).status, "success");
    assert.equal(row(run.id).imported, 8);
    assert.equal(row(run.id).token_cipher, null);
    assert.equal(row(run.id).reference_code, null);
    assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM ibkr_transactions").get().n, 8);
    assert.equal(db.sql.prepare("SELECT eur_cents FROM ibkr_transactions WHERE type='dividend'").get().eur_cents, 683);
    assert.equal(db.sql.prepare("SELECT rate_date FROM ibkr_fx").get().rate_date, "2026-11-11");
    assert.equal((await brokerageBudget(db,"owner","2026-11")).transfer_cents, -10000);
    assert.equal((await brokerageBudget(db,"owner","2026-11")).unclassified, 1);
    assert.equal((await brokerageBudget(db,"owner","2026-12")).transfer_cents, 0);
    assert.equal((await brokerageBudget(db,"other","2026-11")).transfer_cents, 0);
    assert.equal((await portfolioOverview(db,"owner")).portfolio_cents, 120020);
    assert.equal((await portfolioOverview(db,"owner")).net_contributions_cents, 90020);
    assert.equal((await portfolioOverview(db,"owner")).unrealized_cents, 2250);
    assert.equal(await portfolioOverview(db,"other"), null);
    assert.equal((await portfolioHistory(db,"owner")).activity.find(item => item.type === "reinvestment").cents, -500);
    const backfill = db.sql.prepare("SELECT id,settings FROM ibkr_jobs WHERE kind='history'").get();
    assert.deepEqual(JSON.parse(backfill.settings), { from:"2025-12-01", to:"2026-11-30" });
    releaseDelay(backfill.id);
    await advanceJob(env,backfill.id,"owner",request);
    releaseDelay(backfill.id);
    await advanceJob(env,backfill.id,"owner",request);
    assert.equal(row(backfill.id).status, "success");
    assert.equal(row(backfill.id).duplicates, 8);
    db.sql.exec("UPDATE ibkr_connections SET tracking_start='2026-11-01'");
    assert.equal((await brokerageBudget(db,"owner","2026-11")).transfer_cents, 90020);

    async function sync() {
        const job = await enqueue(db,"owner","sync");
        releaseDelay(job.id);
        await advanceJob(env,job.id,"owner",request);
        releaseDelay(job.id);
        await advanceJob(env,job.id,"owner",request);
        return row(job.id);
    }
    assert.equal((await sync()).duplicates, 8);
    report = xml("1100.20");
    assert.equal((await sync()).updated, 1);
    assert.equal((await brokerageBudget(db,"owner","2026-11")).transfer_cents, 100020);
    // A trade cancellation carries the original source identity, never a new fill.
    report = report.replace('tradeID="55" transactionID="500"', 'tradeID="99" origTradeID="55" transactionID="500"')
        .replace('notes="C"', 'notes="Ca"');
    assert.equal((await sync()).updated, 1);
    assert.equal(db.sql.prepare("SELECT cancelled FROM ibkr_transactions WHERE source_id='trade:55'").get().cancelled, 1);
    assert.equal(db.sql.prepare("SELECT count(*) AS n FROM ibkr_transactions").get().n, 8);
    fail = true;
    assert.equal((await sync()).status, "failed");
    assert.equal((await brokerageBudget(db,"owner","2026-11")).transfer_cents, 100020);
    assert.equal(db.sql.prepare("SELECT count(*) AS n FROM ibkr_snapshots").get().n, 1);
    assert.deepEqual(db.sql.prepare("PRAGMA foreign_key_check").all(), []);
    db.sql.close();
});

test("daily scheduling uses local wall-clock time, including a skipped spring-forward hour", () => {
    assert.equal(new Date(nextSync(12,"Europe/Berlin",Date.parse("2026-12-20T08:00:00Z"))).toISOString(),
        "2026-12-20T11:00:00.000Z");
    assert.equal(new Date(nextSync(12,"Europe/Berlin",Date.parse("2026-07-20T08:00:00Z"))).toISOString(),
        "2026-07-20T10:00:00.000Z");
    assert.equal(new Date(nextSync(2,"Europe/Berlin",Date.parse("2026-03-29T00:00:00Z"))).toISOString(),
        "2026-03-29T01:00:00.000Z");
});

test("IBKR migration leaves populated manual brokerage records unchanged and outside reporting", async () => {
    const sql = new DatabaseSync(":memory:");
    sql.exec(`CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES ('owner');`);
    sql.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
    sql.exec(`
        INSERT INTO investment_accounts(user_id,name) VALUES ('owner','Legacy broker');
        INSERT INTO investments(user_id,account_id,symbol,name) VALUES ('owner',1,'OLD','Legacy stock');
        INSERT INTO investment_transactions(user_id,investment_id,transaction_type,total_amount_cents,transaction_date)
        VALUES ('owner',1,'buy',42000,'2026-11-05');
    `);
    sql.exec(readFileSync(new URL("../migrations/0003_ibkr.sql", import.meta.url), "utf8"));
    assert.equal(sql.prepare("SELECT total_amount_cents FROM investment_transactions").get().total_amount_cents,42000);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM ibkr_transactions").get().n,0);
    assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(), []);
    sql.close();
});
