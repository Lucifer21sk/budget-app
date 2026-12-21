import assert from "node:assert/strict";
import test from "node:test";
import { covers, ytdMetrics } from "../src/lib/ibkr/analytics.mjs";

const start = "2026-01-01";
const closing = { date: "2026-02-28", nav_cents: 130_000 };
const opening = { date: "2025-12-31", nav_cents: 100_000 };
const coverage = [{ from_date: start, to_date: closing.date, warnings: 0, evidence: { cash: true, trades: true, capital: true } }];
const activity = [
    { date: "2026-01-30", type: "deposit", cents: 20_000 },
    { date: closing.date, type: "withdrawal", cents: -5_000 },
    { date: closing.date, type: "dividend", cents: 600 },
    { date: closing.date, type: "tax", cents: -100 }
];
const calculate = overrides => ytdMetrics({ start, closing, opening, coverage, activity,
    trades: [{ conid: "101", cents: 800, missing: 0 }, { conid: "102", cents: -300, missing: 0 }], ...overrides });

test("YTD uses opening NAV, weighted cash flows, imported trade P&L and elapsed calendar months", () => {
    const result = calculate();
    assert.equal(result.deposits_cents, 20_000);
    assert.equal(result.withdrawals_cents, 5_000);
    assert.equal(result.net_cents, 15_000);
    assert.equal(result.profit_cents, 15_000);
    assert.ok(Math.abs(result.return_pct - 15000 / (100000 + 20000 * 29 / 59) * 100) < 1e-10);
    assert.equal(result.realized_cents, 500);
    assert.equal(result.net_dividends_cents, 500);
    assert.equal(result.average_dividends_cents, 250);
});

test("YTD suppresses unverified figures for missing coverage, transfer ambiguity, FX or capital adjustments", () => {
    assert.equal(calculate({ coverage: [] }).deposits_cents, null);
    assert.equal(calculate({ opening: null }).profit_cents, null);
    assert.equal(calculate({ opening: { ...opening, date: "2025-12-01" } }).return_pct, null);
    assert.equal(calculate({ activity: [...activity, { date: start, type: "transfer_unclassified", cents: 10 }] }).net_cents, null);
    assert.equal(calculate({ activity: [...activity, { date: start, type: "capital_adjustment", cents: 10 }] }).profit_cents, null);
    assert.equal(calculate({ trades: [{ conid: "101", missing: 1, cents: null }] }).realized_cents, null);
    assert.equal(calculate({ closing: { ...closing, date: "2025-12-31" } }).net_cents, null);
    assert.equal(covers([{ from_date: start, to_date: "2026-01-31" },
        { from_date: "2026-02-01", to_date: closing.date }], start, closing.date), true);
});

test("reason codes distinguish coverage warnings from gaps and cash ambiguity from realized P&L", () => {
    const result = calculate({
        coverage: [{ ...coverage[0], warnings: 1 }],
        activity: [...activity, { date: start, type: "transfer_unclassified", cents: 100 }]
    });
    assert.deepEqual(result.unavailable_reasons.deposits_cents, ["ambiguous_transfers"]);
    assert.deepEqual(result.unavailable_reasons.realized_cents, []);
    assert.equal(result.realized_cents, 500);
    assert.equal(calculate({ coverage: [{ ...coverage[0], evidence: { cash: true, trades: false } }] }).realized_cents, null);
    assert.equal(calculate({ coverage: [{ ...coverage[0], evidence: null }] }).realized_cents, null);
    assert.deepEqual(calculate({ coverage: [], opening: null }).unavailable_reasons.return_pct,
        ["coverage_gap", "cash_coverage_unverified", "capital_coverage_unverified", "missing_opening_valuation"]);
});

test("overlapping evidence can verify YTD only through the latest valuation despite resolved historical warnings", () => {
    const result = calculate({
        coverage: [
            { from_date: start, to_date: "2026-02-28", warnings: 3 },
            { from_date: start, to_date: "2026-01-31", warnings: 1,
                evidence: { cash: true, trades: true, capital: false, warnings: { "cash:ambiguous_transfer": 1 } } },
            { from_date: "2026-01-30", to_date: "2026-02-28", warnings: 0,
                evidence: { cash: true, trades: true, capital: false, capital_issues: ["linking_adjustments_missing"] } }
        ],
        closing: { ...closing, date: "2026-02-18" },
        activity: [...activity, { date: "2026-02-19", type: "transfer_unclassified", cents: 100 }]
    });
    assert.equal(result.deposits_cents, 20_000);
    assert.equal(result.withdrawals_cents, 0);
    assert.equal(result.realized_cents, 500);
    assert.equal(result.profit_cents, null);
    assert.deepEqual(result.coverage_gaps.cash_coverage_unverified, []);
    assert.deepEqual(result.coverage_gaps.capital_coverage_unverified, [{ from: start, to: "2026-02-18" }]);
    assert.ok(result.capital_issues.includes("linking_adjustments_missing"));
});
