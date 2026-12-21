import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { decryptToken, encryptToken } from "../src/lib/ibkr/credentials.mjs";
import { classifyCash, eurCents, flexReportDiagnostic, parseFlexReport } from "../src/lib/ibkr/report.mjs";
import { parseXml } from "../src/lib/ibkr/xml.mjs";
import { fetchFlex } from "../src/lib/ibkr/service.mjs";
import { advanceJob, enqueue, nextSync, runScheduledInvestments } from "../src/lib/ibkr/sync.mjs";
import { brokerageBudget, portfolioHistory, portfolioOverview } from "../src/lib/ibkr/portfolio.mjs";
import { dispatchGithubJob, githubCallback, reconcileGithubJobs, recoverGithubJobs } from "../src/lib/ibkr/github.mjs";
import { connectScreen } from "../../frontend/js/investments/settings.js";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { historicalRanges } from "../src/lib/ibkr/history-range.mjs";
import { coverageMonths, listTransfers, missingRanges, reviewTransfer } from "../src/lib/ibkr/reconciliation.mjs";

const secret = Buffer.alloc(32, 99).toString("base64");
const token = "123456789012345";
const activityFixture = readFileSync(new URL("./fixtures/ibkr-activity-valuation.xml", import.meta.url), "utf8");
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
    sql.exec(readFileSync(new URL("../migrations/0005_ibkr_github_sync.sql", import.meta.url), "utf8"));
    sql.exec(readFileSync(new URL("../migrations/0006_ibkr_effective_range.sql", import.meta.url), "utf8"));
    sql.exec(readFileSync(new URL("../migrations/0007_ibkr_reconciliation.sql", import.meta.url), "utf8"));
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

test("manual transfer reviews are owner-scoped, survive reimports and cannot survive material corrections", async () => {
    const db = database();
    const record = { amount: "20", currency: "EUR", name: "Bank-related transfer", broker_type: "Deposit/Withdrawal" };
    db.sql.prepare(`INSERT INTO ibkr_connections(user_id,account_id,query_id,tracking_start)
        VALUES('owner','FIXTURE1','1','2026-03-01'),('other','FIXTURE2','1','2026-03-01')`).run();
    const insert = db.sql.prepare(`INSERT INTO ibkr_transactions(user_id,source_id,date,type,eur_cents,observed_to,detail)
        VALUES(?,?,?,'transfer_unclassified',?,'2026-12-01',?)`);
    insert.run("owner", "cash:1", "2026-02-05", 2000, JSON.stringify(record));
    insert.run("owner", "cash:2", "2026-03-05", -2000, JSON.stringify({ ...record, amount: "-20" }));
    insert.run("other", "cash:1", "2026-03-05", 2000, JSON.stringify(record));
    const row = async (id, user = "owner") => (await listTransfers(db, user, "all", 0)).transfers.find(item => item.source_id === id);
    const earlier = await row("cash:1");
    assert.equal(await reviewTransfer(db, "owner", "cash:1", "withdrawal", earlier.revision), "conflict");
    assert.equal(await reviewTransfer(db, "other", "cash:1", "deposit", earlier.revision), "conflict");
    assert.equal(await reviewTransfer(db, "owner", "cash:1", "deposit", earlier.revision), "ok");
    assert.equal((await brokerageBudget(db, "owner", "2026-02")).transfer_cents, 0);
    const later = await row("cash:2");
    assert.equal(await reviewTransfer(db, "owner", "cash:2", "withdrawal", later.revision), "ok");
    assert.equal((await brokerageBudget(db, "owner", "2026-03")).transfer_cents, -2000);
    db.sql.exec("UPDATE ibkr_transactions SET observed_to='2026-12-10' WHERE source_id='cash:2'");
    assert.equal((await row("cash:2")).effective_type, "withdrawal");
    assert.equal((await row("cash:1", "other")).effective_type, "transfer_unclassified");
    db.sql.exec("UPDATE ibkr_transactions SET date='2026-03-06' WHERE source_id='cash:2'");
    db.sql.exec("UPDATE ibkr_transactions SET date='2026-03-05' WHERE source_id='cash:2'");
    assert.equal((await row("cash:2")).review_status, "changed");
    assert.equal((await brokerageBudget(db, "owner", "2026-03")).transfer_cents, 0);
    const changed = await row("cash:2");
    assert.equal(await reviewTransfer(db, "owner", "cash:2", "internal", changed.revision), "ok");
    db.sql.exec("UPDATE ibkr_transactions SET cancelled=1 WHERE source_id='cash:2'");
    assert.equal((await row("cash:2")).review_status, "changed");
    assert.equal(await reviewTransfer(db, "owner", "cash:2", null, (await row("cash:2")).revision), "ok");
    assert.equal((await row("cash:2")).manual_type, null);
    assert.equal((await row("cash:2")).type, "transfer_unclassified");
});

test("coverage unions overlaps, shows legacy sections as unknown and tolerates a valuation holiday", () => {
    const ranges = [
        { from_date: "2026-01-01", to_date: "2026-01-16", warnings: 1, evidence: { cash: true, trades: true, valuation: true, warnings: { "cash:ambiguous_transfer": 1 } } },
        { from_date: "2026-01-15", to_date: "2026-01-31", warnings: 0, evidence: { cash: true, trades: true, valuation: true } },
        { from_date: "2026-02-03", to_date: "2026-02-15", warnings: 0, evidence: null }
    ];
    assert.deepEqual(missingRanges(ranges, "2026-01-01", "2026-01-31"), []);
    const months = coverageMonths(2026, "2026-02-20", ranges,
        ["2026-01-02", "2026-01-09", "2026-01-16", "2026-01-20", "2026-01-26", "2026-01-30"]);
    assert.equal(months[0].valuation, "Complete");
    assert.equal(months[0].cash, "Contains warnings");
    assert.equal(months[0].trades, "Complete");
    assert.deepEqual(months[1].gaps, [{ from: "2026-02-01", to: "2026-02-02" }, { from: "2026-02-16", to: "2026-02-20" }]);
    assert.equal(months[1].trades, "Partial");
    assert.equal(months[2].statement, "Future");
});

test("reviewed cash warnings clear from effective coverage without mutating the recorded warnings", () => {
    const report = { from_date: "2026-12-01", to_date: "2026-12-18", warnings: 2,
        evidence: { cash: true, trades: true, capital: true, warnings: { "cash:ambiguous_transfer": 1, "trade:missing_fx": 1 } } };
    const december = coverageMonths(2026, "2026-12-18", [report], [], [])[11];
    assert.equal(december.cash, "Complete");
    assert.equal(december.trades, "Contains warnings");
    assert.equal(december.capital, "Complete");
    assert.equal(december.end, "2026-12-18");
    assert.deepEqual(december.cashGaps, []);
    assert.equal(december.reports[0].warnings, 2);
    assert.equal(december.reports[0].evidence.warnings["cash:ambiguous_transfer"], 1);
    assert.deepEqual(december.reports[0].effective_warnings, { "trade:missing_fx": 1 });
    assert.equal(coverageMonths(2026, "2026-12-18", [report], [], ["2026-12-10"])[11].cash, "Contains warnings");
    const legacy = { from_date: "2026-12-01", to_date: "2026-12-10", warnings: 7 };
    const replacement = { ...report, evidence: { ...report.evidence, warnings: { "cash:ambiguous_transfer": 1 } } };
    const replaced = coverageMonths(2026, "2026-12-18", [legacy, replacement], [], [])[11];
    assert.equal(replaced.statement, "Complete");
    assert.equal(replaced.reports[0].warnings, 7);
    assert.equal(coverageMonths(2026, "2026-12-18", [legacy, replacement], [], ["2026-12-10"])[11].statement, "Contains warnings");
});

test("Change in NAV accepts explicit zero adjustments without Starting Value and diagnoses missing fields", () => {
    const withNav = section => xml().replace(/<ChangeInNAV>[\s\S]*?<\/ChangeInNAV>/, section);
    for (const section of [
        '<ChangeInNAV assetTransfers="0" linkingAdjustments="0.00"/>',
        '<ChangeInNAV><ChangeInNAV accountId="FIXTURE1" assetTransfers="0.00" linkingAdjustments="0"/></ChangeInNAV>'
    ]) {
        const { evidence } = parseFlexReport(withNav(section));
        assert.equal(evidence.capital, true);
        assert.equal(evidence.capital_adjustment, false);
        assert.deepEqual(evidence.capital_issues, []);
    }
    const { evidence } = parseFlexReport(withNav('<ChangeInNAV assetTransfers="5"/>'));
    assert.equal(evidence.capital, false);
    assert.equal(evidence.capital_adjustment, true);
    assert.deepEqual(evidence.capital_issues, ["linking_adjustments_missing"]);
    assert.deepEqual(parseFlexReport(withNav("")).evidence.capital_issues, ["change_in_nav_absent"]);
    assert.deepEqual(parseFlexReport(withNav('<ChangeInNAV toDate="20261129" assetTransfers="0" linkingAdjustments="0"/>'))
        .evidence.capital_issues, ["change_in_nav_date_mismatch"]);
});

test("GitHub report callbacks authenticate, bind jobs to the owner, and import atomically", async () => {
    const db = database();
    const env = { DB: db, IBKR_SYNC_PROVIDER: "github", IBKR_SYNC_OWNER_ID: "owner",
        IBKR_SYNC_ACCOUNT_ID: "FIXTURE1", IBKR_SYNC_SECRET: "ab".repeat(32), IBKR_GITHUB_DISPATCH_TOKEN: "fixture" };
    const previousCipher = "existing-fixture-cipher";
    db.sql.prepare(`INSERT INTO ibkr_connections(user_id,account_id,query_id,token_cipher,tracking_start)
        VALUES('owner','FIXTURE1','111',?,'2026-11-04')`).run(previousCipher);
    const settings = { tracking_start: "2026-11-04", auto_sync: 1, sync_hour: 8, sync_zone: "Europe/Berlin", token_expires: null };
    const status = id => db.sql.prepare("SELECT * FROM ibkr_jobs WHERE id=?").get(id);
    let dispatches = 0;
    const dispatch = async (url, options) => {
        dispatches++;
        assert.match(url, /^https:\/\/api\.github\.com\/repos\/Lucifer21sk\/budget-app\/actions\/workflows\/ibkr-sync\.yml\/dispatches$/);
        assert.equal(options.redirect, "manual");
        assert.equal(JSON.parse(options.body).ref, "main");
        throw new Error("Ambiguous dispatch");
    };
    const id = await dispatchGithubJob(env, "owner", "connect", settings, dispatch);
    assert.equal(status(id).status, "queued");
    assert.equal(await dispatchGithubJob(env, "owner", "connect", settings, dispatch), null);
    assert.equal(dispatches, 1);
    function signed(action, body, run, job = 0, timestamp = Date.now()) {
        const nonce = randomBytes(16).toString("hex");
        const digest = createHash("sha256").update(body).digest("hex");
        const signature = createHmac("sha256", Buffer.from(env.IBKR_SYNC_SECRET, "hex"))
            .update(["ibkr-sync-v1", action, timestamp, nonce, run, job, digest].join("\n")).digest("hex");
        return new Request("https://fixture.test/api/service/ibkr/" + action, { method: "POST", body,
            headers: { "x-sync-time": timestamp, "x-sync-nonce": nonce, "x-sync-run": run,
                "x-sync-job": job, "x-sync-signature": signature } });
    }
    const fx = async () => Response.json([{ base:"USD",quote:"EUR",date:"2026-11-11",rate:0.91 }]);
    const invoke = (action, body, run, job, time) => githubCallback(env, signed(action, body, run, job, time), action, fx);
    const manual = '{"source":"manual"}';
    const schedule = '{"source":"schedule"}';
    const signedClaim = signed("claim", manual, "101", id);
    const badClaim = new Request(signedClaim.url, { method: "POST", headers: signedClaim.headers, body: schedule });
    assert.equal((await githubCallback(env, badClaim, "claim", fx)).status, 401);
    assert.equal((await invoke("claim", manual, "101", id, Date.now() - 301_000)).status, 401);
    const claimResponse = await githubCallback(env, signedClaim.clone(), "claim", fx);
    assert.equal(claimResponse.status, 200);
    assert.equal((await claimResponse.json()).job.id, id);
    assert.equal((await githubCallback(env, signedClaim, "claim", fx)).status, 401);
    assert.equal((await invoke("report", xml(), "999", id)).status, 409);
    assert.equal((await invoke("report", "x".repeat(650_001), "101", id)).status, 413);
    assert.equal((await invoke("report", xml(), "101", id)).status, 204);
    assert.equal((await invoke("report", xml(), "101", id)).status, 204);
    assert.equal(status(id).imported, 8);
    const connection = db.sql.prepare("SELECT * FROM ibkr_connections WHERE user_id='owner'").get();
    assert.equal(connection.github_connected, 1);
    assert.equal(connection.token_cipher, previousCipher);
    assert.equal((await brokerageBudget(db, "owner", "2026-11")).transfer_cents, -10000);
    assert.equal((await brokerageBudget(db, "other", "2026-11")).transfer_cents, 0);

    const other = await enqueue(db, "other", "sync");
    assert.equal((await invoke("claim", manual, "102", other.id)).status, 204);
    db.sql.exec("UPDATE ibkr_connections SET auto_sync=0,next_sync=0");
    assert.equal((await invoke("claim", schedule, "102")).status, 204);
    db.sql.exec("UPDATE ibkr_connections SET auto_sync=1,next_sync=0");
    const scheduled = (await (await invoke("claim", schedule, "103")).json()).job.id;
    assert.equal(status(scheduled).trigger_source, "schedule");
    assert.ok(db.sql.prepare("SELECT next_sync FROM ibkr_connections").get().next_sync > Date.now());
    assert.equal((await invoke("claim", schedule, "104")).status, 204);
    assert.equal((await invoke("fail", '{"category":"token_expired"}', "103", scheduled)).status, 204);
    assert.match(status(scheduled).error, /expired/);

    const accepted = async () => new Response(null, { status: 204 });
    const historyJob = await dispatchGithubJob(env, "owner", "history", { from: "2026-11-01", to: "2026-11-30" }, accepted);
    const history = (await (await invoke("claim", manual, "105", historyJob)).json()).job;
    assert.equal(history.requested_from, "2026-11-01");
    assert.equal((await invoke("report", xml().replaceAll("FIXTURE1", "OTHER"), "105", historyJob)).status, 422);
    assert.equal(status(historyJob).status, "failed");
    const invalid = await dispatchGithubJob(env, "owner", "history", null, accepted);
    await invoke("claim", manual, "106", invalid);
    const invalidXml = await invoke("report", "<!DOCTYPE FlexQueryResponse>" + xml(), "106", invalid);
    assert.equal(invalidXml.status, 422);
    assert.deepEqual(await invalidXml.json(), { code: "XML_INVALID", category: "invalid_xml" });
    assert.match(status(invalid).error, /^\[XML_INVALID\]/);
    assert.equal((await invoke("report", xml(), "106", invalid)).status, 409);
    const duplicate = await dispatchGithubJob(env, "owner", "history", { from: "2026-11-01", to: "2026-11-30" }, accepted);
    await invoke("claim", manual, "107", duplicate);
    assert.equal((await invoke("report", xml(), "107", duplicate)).status, 204);
    assert.equal(status(duplicate).duplicates, 8);
    assert.equal(status(duplicate).imported, 0);
    const weekend = { from: "2026-11-07", to: "2026-11-08" };
    const weekendReport = `<FlexQueryResponse><FlexStatements><FlexStatement accountId="FIXTURE1" fromDate="20261106" toDate="20261109">
        <AccountInformation currency="EUR"/><Trades/><CashTransactions>
        <CashTransaction transactionID="901" dateTime="20261107;090000" currency="EUR" type="Deposits/Withdrawals" description="Bank Wire" amount="20"/>
        <CashTransaction transactionID="902" dateTime="20261108;090000" currency="EUR" type="Dividends" amount="3"/>
        </CashTransactions></FlexStatement></FlexStatements></FlexQueryResponse>`;
    for (const [run, imports] of [["201", 2], ["202", 0]]) {
        const job = await dispatchGithubJob(env, "owner", "history", weekend, accepted);
        const claimed = (await (await invoke("claim", manual, run, job)).json()).job;
        assert.deepEqual(claimed.ranges[0], { from: "2026-11-06", to: "2026-11-09" });
        assert.equal((await invoke("range", JSON.stringify(weekend), run, job)).status, 409);
        assert.equal((await invoke("range", JSON.stringify(claimed.ranges[1]), "999", job)).status, 409);
        assert.equal((await invoke("range", JSON.stringify(claimed.ranges[1]), run, job)).status, 204);
        assert.equal(status(job).requested_from, weekend.from);
        assert.equal(status(job).effective_to, "2026-11-10");
        assert.equal((await invoke("report", weekendReport, run, job)).status, 204);
        assert.equal(status(job).imported_to, "2026-11-09");
        assert.equal(status(job).imported, imports);
        assert.equal(status(job).duplicates, 2 - imports);
    }
    assert.deepEqual(db.sql.prepare("SELECT date,type FROM ibkr_transactions WHERE source_id IN ('cash:901','cash:902') ORDER BY date")
        .all().map(row => [row.date, row.type]), [["2026-11-07", "deposit"], ["2026-11-08", "dividend"]]);
    assert.equal(db.sql.prepare("SELECT to_date FROM ibkr_coverage WHERE from_date='2026-11-06'").get().to_date, "2026-11-09");
    const unavailable = await dispatchGithubJob(env, "owner", "history", weekend, accepted);
    await invoke("claim", manual, "203", unavailable);
    assert.equal((await invoke("fail", '{"category":"statement_unavailable_1003"}', "203", unavailable)).status, 204);
    assert.match(status(unavailable).error, /IBKR 1003/);
    assert.equal(status(unavailable).imported_from, null);
    assert.equal((await invoke("claim", schedule, "108")).status, 204);

    const interrupted = await dispatchGithubJob(env, "owner", "sync", null, accepted);
    await invoke("claim", manual, "109", interrupted);
    await recoverGithubJobs(env, Date.now() + 46 * 60_000);
    assert.equal(status(interrupted).status, "failed");
    assert.equal((await invoke("report", xml(), "109", interrupted)).status, 409);
    const rejected = await dispatchGithubJob(env, "owner", "sync", null, async () => new Response(null, { status: 403 }));
    assert.equal(status(rejected).status, "failed");
    const tracked = await dispatchGithubJob(env, "owner", "sync", null, async (_url, options) => {
        assert.equal(JSON.parse(options.body).return_run_details, true);
        return Response.json({ workflow_run_id: 110 });
    });
    assert.equal(status(tracked).workflow_run, "110");
    assert.equal((await invoke("claim", manual, "111", tracked)).status, 204);
    assert.equal((await invoke("claim", manual, "110", tracked)).status, 200);
    await reconcileGithubJobs(env, async url => {
        assert.match(url, /\/actions\/runs\/110$/);
        return Response.json({ status: "completed", conclusion: "cancelled" });
    }, Date.now() + 6 * 60_000);
    assert.match(status(tracked).error, /without a completed import/);
    const oversized = await dispatchGithubJob(env, "owner", "sync", null, accepted);
    await invoke("claim", manual, "112", oversized);
    const sizeFailure = '{"category":"report_too_large"}';
    assert.equal((await invoke("fail", sizeFailure, "999", oversized)).status, 409);
    assert.equal(status(oversized).status, "waiting");
    // Missing dispatch credentials must not prevent a signed runner from completing its existing job.
    const callbackEnv = { ...env, IBKR_GITHUB_DISPATCH_TOKEN: undefined };
    const first = signed("fail", sizeFailure, "112", oversized);
    assert.equal((await githubCallback(callbackEnv, first.clone(), "fail", fx)).status, 204);
    assert.equal((await githubCallback(callbackEnv, first, "fail", fx)).status, 401);
    assert.equal((await githubCallback(callbackEnv, signed("fail", sizeFailure, "112", oversized), "fail", fx)).status, 204);
    assert.equal(status(oversized).status, "failed");
    assert.match(status(oversized).error, /650,000 bytes/);
    assert.equal(status(oversized).imported, 0);
    assert.equal((await portfolioOverview(db, "owner")).portfolio_cents, 120020);
});

test("historical ranges expand outward in UTC without dropping weekends or leap days", () => {
    assert.deepEqual(historicalRanges("2024-02-29", "2024-02-29", "2024-03-10")[0],
        { from: "2024-02-29", to: "2024-02-29" });
    assert.deepEqual(historicalRanges("2024-03-02", "2024-03-02", "2024-03-10"),
        [{ from: "2024-03-01", to: "2024-03-04" }, { from: "2024-03-01", to: "2024-03-05" },
            { from: "2024-02-29", to: "2024-03-06" }]);
    assert.deepEqual(historicalRanges("2024-03-02", "2024-03-03", "2024-03-03"), []);
    assert.deepEqual(historicalRanges("2023-02-29", "2023-03-01", "2024-03-10"), []);
    assert.deepEqual(historicalRanges("2024-01-01", "2024-12-30", "2025-01-10"),
        [{ from: "2024-01-01", to: "2024-12-30" }]);
});

test("Activity Flex valuation wire shape and safe validation categories", () => {
    const report = parseFlexReport(activityFixture);
    const closing = report.snapshots.at(-1);
    assert.equal(closing.nav_cents, 110025);
    assert.equal(closing.holdings[0].quantity, "2.5");
    assert.deepEqual(closing.cash.map(row => row.eur_cents), [100000]);
    assert.deepEqual(report.transactions.map(row => row.type), ["buy", "deposit"]);
    for (const [input, code, category] of [
        ["<unclosed>", "XML_INVALID", "invalid_xml"],
        ["<FlexQueryResponse>" + "<Row/>".repeat(8000) + "</FlexQueryResponse>", "XML_LIMIT", "xml_limit"],
        ["<TradeConfirmations/>", "STATEMENT_SCHEMA", "unexpected_schema"],
        [activityFixture.replace(/<AccountInformation[^>]+\/>/, ""), "ACCOUNT_INFORMATION_MISSING", "missing_section"],
        [activityFixture.replace('currency="EUR" model=""/>', 'model=""/>'), "ACCOUNT_CURRENCY_MISSING", "missing_attributes"],
        [activityFixture.replace(/<Trades>[\s\S]*?<\/Trades>/, ""), "TRADES_MISSING", "missing_section"],
        [activityFixture.replace(/<CashTransactions>[\s\S]*?<\/CashTransactions>/, ""), "CASH_TRANSACTIONS_MISSING", "missing_section"],
        [activityFixture.replace('total="1100.25"', ""), "NAV_FIELDS", "missing_attributes"],
        [activityFixture.replaceAll("EquitySummaryByReportDateInBase", "OtherRows"), "NAV_SCHEMA", "unexpected_schema"],
        [activityFixture.replace('levelOfDetail="SUMMARY"', 'levelOfDetail="LOT"'), "POSITION_SCHEMA", "unexpected_schema"],
        [activityFixture.replace('position="2.5"', ""), "POSITION_FIELDS", "missing_attributes"],
        [activityFixture.replace('endingCash="1000.00"', ""), "CASH_FIELDS", "missing_attributes"],
        [activityFixture.replace('reportDate="20261130" conid=', 'reportDate="20261127" conid='), "VALUATION_DATE_MISMATCH", "valuation_date_mismatch"]
    ]) {
        assert.throws(() => parseFlexReport(input), error => {
            const diagnostic = flexReportDiagnostic(error);
            assert.equal(diagnostic.code, code);
            assert.equal(diagnostic.category, category);
            assert.doesNotMatch(JSON.stringify(diagnostic), /FIXTURE1|1100\.25|Synthetic/);
            return true;
        });
    }
    const cashOnly = activityFixture.replace(/<OpenPositions>[\s\S]*?<\/OpenPositions>/, "<OpenPositions/>");
    assert.deepEqual(parseFlexReport(cashOnly).snapshots.at(-1).holdings, []);
});

test("GitHub connection setup contains scheduling settings but no credential fields", () => {
    const setup = connectScreen(null, { github: true, ready: true });
    assert.match(setup, /GitHub Actions/);
    assert.match(setup, /Europe\/Berlin/);
    assert.match(setup, /value="8"/);
    assert.doesNotMatch(setup, /name="(?:token|queryId|historyQueryId)"/);
    assert.doesNotMatch(connectScreen(null, { github: true }), /data-connect/);
});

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
    const analyticsBefore = (await portfolioOverview(db, "owner")).ytd;
    db.sql.exec("UPDATE ibkr_connections SET tracking_start='2026-11-01'");
    assert.deepEqual((await portfolioOverview(db, "owner")).ytd, analyticsBefore);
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
