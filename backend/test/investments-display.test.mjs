import assert from "node:assert/strict";
import test from "node:test";
import { firstPortfolioDate, valuationSeries, valuationTicks } from "../../frontend/js/investments/valuation-series.js";
import { lastSyncLabel } from "../../frontend/js/investments/sync-time.js";
import { cards, profitBreakdown } from "../../frontend/js/investments/views.js";

test("NAV chart retains warned-period valuations and crosses weekends and holidays only when observations are close", () => {
    const data = [
        { date: "2026-02-13", nav_cents: 100 },
        { date: "2026-02-17", nav_cents: 200 }, // Friday through a Monday holiday
        { date: "2026-02-18", nav_cents: 220 },
        { date: "2026-03-16", nav_cents: 260 },
        { date: "2026-03-17", nav_cents: null },
        { date: "2026-03-18", nav_cents: 300 }
    ];
    assert.deepEqual(valuationSeries(data, "2026-01-01").map(point => point.y), [1, 2, 2.2, null, 2.6, null, 3]);
    assert.equal(valuationSeries(data, "2026-03-16")[0].x, Date.parse("2026-03-16"));
});

test("period starts use calendar months and month ticks represent actual elapsed time", () => {
    const overview = { valuation_date: "2024-03-31", ytd: { start: "2024-01-01" } };
    const periods = ["1", "3", "6", "ytd", "12", "all"];
    assert.deepEqual(periods.map(period => firstPortfolioDate(period, overview)),
        ["2024-02-29", "2023-12-31", "2023-09-30", "2024-01-01", "2023-03-31", ""]);
    assert.deepEqual(valuationTicks(Date.parse("2024-01-01"), Date.parse("2024-12-30"), 4)
        .map(tick => new Date(tick).toISOString().slice(0, 10)), ["2024-01-01", "2024-04-01", "2024-07-01", "2024-10-01"]);
});

test("last sync uses the configured timezone even when today differs from UTC", () => {
    const now = new Date("2026-12-21T23:30:00Z");
    assert.equal(lastSyncLabel("2026-12-21 23:15:00", "Europe/Berlin", now), "Last synced today, 00:15");
    assert.equal(lastSyncLabel("2026-12-21 18:36:00", "Europe/Berlin", now), "Last synced 21.12.2026, 19:36");
});

test("unavailable card values preserve semantic icon colors and have a diagnostic", () => {
    const portfolio = { valuation_date: "2026-12-18", portfolio_cents: null, unrealized_cents: -100,
        ytd: { unavailable_reasons: { deposits_cents: ["ambiguous_transfers"] } } };
    const markup = cards(portfolio);
    assert.deepEqual([...markup.matchAll(/summary-card-icon (\w+)/g)].map(match => match[1]),
        ["blue", "purple", "green", "green", "blue", "green"]);
    assert.match(markup, /aria-label="Unavailable">&mdash;/);
    assert.match(markup, /investment-negative/);
    assert.match(profitBreakdown(portfolio, []), /Unclassified transfers have not been verified/);
});

test("performance groups a shared blocker once and leaves portfolio balance neutral", () => {
    const portfolio = { valuation_date: "2026-12-18", portfolio_cents: 50000, unrealized_cents: -100,
        ytd: { unavailable_reasons: {
            deposits_cents: ["cash_coverage_unverified"], withdrawals_cents: ["cash_coverage_unverified"],
            net_cents: ["cash_coverage_unverified"], realized_cents: ["trade_coverage_unverified"]
        }, coverage_gaps: { cash_coverage_unverified: [{ from: "2026-12-01", to: "2026-12-18" }] } } };
    const detail = profitBreakdown(portfolio, []);
    assert.equal(detail.split("Complete Cash Transactions coverage is not verified.").length - 1, 1);
    assert.match(detail, /Deposits YTD, Withdrawals YTD, Net invested YTD/);
    assert.match(detail, /01\.12\.2026.*18\.12\.2026/);
    assert.doesNotMatch(cards(portfolio).split("</button>")[0], /investment-positive/);
});
