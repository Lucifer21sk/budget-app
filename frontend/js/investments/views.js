import { dateLabel, escapeHTML as escape } from "../shared/format.js";
import { money } from "../shared/finance.js";

export const euro = value => value == null ? "Unavailable" : money(value);
export const pct = value => value == null || !Number.isFinite(value) ? "Unavailable" : `${value.toFixed(2)}%`;
export const empty = message => `<p class="income-empty">${escape(message)}</p>`;
export function original(value, currency) {
    return value == null ? "Unavailable" : `${escape(value)} ${escape(currency)}`;
}

const cardFields = [
    ["Portfolio value", "portfolio_cents", "chart-no-axes-combined", "blue"],
    ["Deposits YTD", "deposits_cents", "arrow-down-up", "purple"],
    ["Return YTD", "return_pct", "percent", "green"],
    ["Profit / loss YTD", "profit_cents", "trending-up", "green"],
    ["Realized P&L YTD", "realized_cents", "check-check", "blue"],
    ["Unrealized P&L", "unrealized_cents", "layers", "green"]
];

const metricTone = value => value == null || value === 0 ? "" : value > 0 ? "investment-positive" : "investment-negative";
const metricText = (value, format = euro) => value == null ? '<span aria-label="Unavailable">&mdash;</span>' : format(value);

export function cards(portfolio) {
    const ytd = portfolio.ytd ?? {};
    return cardFields.map(([title, field, icon, iconColor]) => {
        const value = ["portfolio_cents", "unrealized_cents"].includes(field) ? portfolio[field] : ytd[field];
        const format = field === "return_pct" ? pct : euro;
        return `<button type="button" class="savings-summary-card investment-metric" data-action="performance">
            <div class="summary-card-icon ${iconColor}" aria-hidden="true"><i data-lucide="${icon}"></i></div>
            <span class="investment-metric-label">${title}</span>
            <strong class="investment-metric-value ${field === "portfolio_cents" ? "" : metricTone(value)}">${metricText(value, format)}</strong>
            ${field === "portfolio_cents" ? `<small>As of ${dateLabel(portfolio.valuation_date)}</small>` : ""}
            ${field === "return_pct" && value != null ? "<small>Modified Dietz estimate</small>" : ""}
            ${field === "deposits_cents" ? `<small class="investment-metric-row"><span>Withdrawals</span><strong>${metricText(ytd.withdrawals_cents)}</strong></small>
                <small class="investment-metric-row investment-net"><span>Net invested</span><strong class="${metricTone(ytd.net_cents)}">${metricText(ytd.net_cents)}</strong></small>` : ""}
        </button>`;
    }).join("");
}

const reasonText = {
    no_ytd_valuation: "No valuation in the reporting year.",
    coverage_gap: "The imported statement date ranges do not cover the full YTD period.",
    coverage_warnings: "Some relevant statements have import warnings.",
    cash_coverage_unverified: "Complete Cash Transactions coverage is not verified. Check coverage and reimport affected dates.",
    trade_coverage_unverified: "Complete execution coverage is not verified. Check coverage and reimport affected dates.",
    capital_coverage_unverified: "Capital adjustments are not verified. Include Change in NAV with Asset Transfers and Linking Adjustments in the reimport.",
    ambiguous_transfers: "Unclassified transfers have not been verified as external.",
    missing_flow_fx: "Some external cash flows have no EUR conversion.",
    capital_adjustments: "Potential non-cash capital adjustments need verification.",
    missing_opening_valuation: "No opening valuation was available.",
    unverified_opening_bridge: "The opening valuation is too old or activity before January 1 cannot be verified.",
    missing_closing_valuation: "The closing valuation is unavailable in EUR.",
    invalid_return_base: "The weighted capital base is not positive or the measurement period is too short.",
    missing_realized_data: "Some executions lack reported realized P&L or its EUR conversion."
};

export const capitalIssueText = {
    change_in_nav_absent: "Change in NAV section absent",
    change_in_nav_row_unverified: "No single account-level Change in NAV row could be identified",
    asset_transfers_missing: "Asset Transfers missing or not numeric",
    linking_adjustments_missing: "Linking Adjustments missing or not numeric",
    change_in_nav_date_mismatch: "Change in NAV dates do not match the statement",
    change_in_nav_legacy_unknown: "Older imports did not record which Change in NAV fields were present"
};

function metricDiagnostics(portfolio) {
    const ytd = portfolio.ytd ?? {};
    const groups = new Map();
    const add = (code, label) => {
        if (!groups.has(code)) groups.set(code, []);
        groups.get(code).push(label);
    };
    for (const [label, key] of [
        ["Deposits YTD", "deposits_cents"], ["Withdrawals YTD", "withdrawals_cents"],
        ["Net invested YTD", "net_cents"], ["Return YTD", "return_pct"],
        ["Profit / loss YTD", "profit_cents"], ["Realized P&L YTD", "realized_cents"]
    ].filter(([, key]) => ytd[key] == null)) {
        const codes = (ytd.unavailable_reasons?.[key] ?? []).filter(code => Object.hasOwn(reasonText, code));
        for (const code of codes.length ? codes : ["unknown"]) add(code, label);
    }
    if (portfolio.portfolio_cents == null) add("missing_closing_valuation", "Portfolio value");
    if (portfolio.unrealized_cents == null) add("missing_unrealized", "Unrealized P&L");
    if (!groups.size) return "";
    return `<h3>Why values are unavailable</h3><ul class="investment-blockers">${[...groups].map(([code, labels]) => {
        const ranges = ytd.coverage_gaps?.[code] ?? [];
        const fields = code === "capital_coverage_unverified" ?
            (ytd.capital_issues ?? []).map(issue => capitalIssueText[issue]).filter(Boolean) : [];
        const reason = reasonText[code] ?? (code === "missing_unrealized" ? "Open-position P&L or its EUR conversion is missing." :
            "The imported data does not support this metric.");
        return `<li><strong>${labels.join(", ")}</strong><p>${reason}</p>
            ${ranges.length ? `<small>${ranges.map(range => `${dateLabel(range.from)} &ndash; ${dateLabel(range.to)}`).join("; ")}</small>` : ""}
            ${fields.length ? `<small>${fields.join("; ")}</small>` : ""}</li>`;
    }).join("")}</ul>`;
}

function sumActivity(records, type) {
    const subset = records.filter(record => record.type === type);
    if (!subset.length || subset.some(row => row.missing)) return null;
    return subset.reduce((total, item) => total + item.cents, 0);
}

function facts(values) {
    return `<dl class="investment-facts">${values.map(([label, amount]) =>
        `<div><dt>${label}</dt><dd>${amount}</dd></div>`).join("")}</dl>`;
}

export function profitBreakdown(portfolio, activity) {
    const period = portfolio.performance;
    const ytd = portfolio.ytd;
    return `
        ${metricDiagnostics(portfolio)}
        <p>YTD through ${dateLabel(portfolio.valuation_date)}. ${ytd?.complete ? "Imported coverage spans the period." :
            "Complete imported coverage is not available."}
            ${ytd?.ambiguous ? "Unclassified transfers prevent a reliable contribution total." : ""}
            ${ytd?.capital_risk ? "Potential capital adjustments prevent a reliable return." : ""}</p>
        <p>Opening valuation: ${ytd?.opening_date ? dateLabel(ytd.opening_date) : "Unavailable"}.
            YTD return uses Modified Dietz; it is not an IBKR-reported return.</p>
        ${period ? `<p class="income-muted">IBKR report period: ${dateLabel(period.from)}–${dateLabel(period.to)}.
            Snapshot metrics and imported-period activity below are not additive.</p>`
            : '<p class="income-muted">No reconciled profit and loss report is available. Imported activity is not a lifetime return.</p>'}
        ${facts([
            ["Realized (report period)", euro(period?.realized_cents)], ["Unrealized (open positions)", euro(portfolio.unrealized_cents)],
            ["FX translation (report period)", euro(period?.fx_cents)], ["Imported dividends", euro(sumActivity(activity, "dividend"))],
            ["Imported withholding", euro(sumActivity(activity, "tax"))], ["Imported cash fees", euro(sumActivity(activity, "fee"))],
            ["Imported cash commissions", euro(sumActivity(activity, "commission"))],
            ["Execution commissions (reported on trades)", euro(sumActivity(activity, "trade_commission"))],
            ["Identified reinvestment purchases", euro(sumActivity(activity, "reinvestment"))],
            ["Imported deposits", euro(portfolio.deposits_cents)], ["Imported withdrawals", euro(portfolio.withdrawals_cents)]
        ])}`;
}

export function dividends(ytd) {
    return facts([
        ["Gross dividends YTD", euro(ytd?.gross_dividends_cents)],
        ["Gross less imported withholding YTD", euro(ytd?.net_dividends_cents)],
        ["Imported withholding YTD", euro(ytd?.withholding_cents)],
        ["Monthly average after imported withholding", euro(ytd?.average_dividends_cents)]
    ]);
}

export function cashBalances(portfolio) {
    if (!portfolio.cash.length) return empty(portfolio.cash_cents == null ? "Currency cash balances are unavailable."
        : `IBKR reported ${euro(portfolio.cash_cents)} in closing cash but did not provide a currency breakdown.`);
    return `<p><strong>${euro(portfolio.cash_cents)}</strong> total brokerage cash</p>
        ${facts(portfolio.cash.map(item => [escape(item.currency), `${original(item.balance, item.currency)}
          <small>${euro(item.eur_cents)}${item.fx_date && item.fx_date !== portfolio.valuation_date ? ` · FX ${dateLabel(item.fx_date)}` : ""}</small>`]))}`;
}

const holdingReturn = item => item.cost_cents && item.unrealized_cents != null ?
    item.unrealized_cents / Math.abs(item.cost_cents) * 100 : null;
const holdingWeight = (item, portfolio) => portfolio.holdings_cents > 0 && item.eur_cents != null ?
    item.eur_cents / portfolio.holdings_cents * 100 : null;

export function holdings(portfolio, sort) {
    const sortValue = item => sort === "return" ? holdingReturn(item) :
        sort === "weight" ? holdingWeight(item, portfolio) : item[sort];
    const rows = [...portfolio.holdings].sort((a, b) => sort === "name"
        ? (a.symbol || a.name).localeCompare(b.symbol || b.name)
        : (sortValue(b) ?? -Infinity) - (sortValue(a) ?? -Infinity));
    if (!rows.length) return empty("No open positions in the latest detailed valuation.");
    return `<table class="investment-holdings"><thead><tr><th>Instrument</th><th>Market value</th>
        <th>Unrealized P&amp;L</th><th title="Share of total holdings market value, excluding cash">Allocation</th>
        </tr></thead><tbody>${rows.map(item => {
            const weight = holdingWeight(item, portfolio);
            return `<tr><th scope="row"><button class="investment-holding-link" type="button" data-holding="${escape(item.conid)}">
                <strong>${escape(item.symbol || item.conid)}</strong><small>${escape(item.name)}</small></button></th>
                <td data-label="Market value">${euro(item.eur_cents)}</td>
                <td data-label="Unrealized P&L">${euro(item.unrealized_cents)}<small>${pct(holdingReturn(item))}</small></td>
                <td data-label="Allocation">${pct(weight)}${weight == null ? "" : `<progress aria-label="Allocation excluding cash" value="${Math.max(0, Math.min(100, weight))}" max="100"></progress>`}</td></tr>`;
        }).join("")}</tbody></table>`;
}

export function holdingFacts(item, portfolio) {
    return facts([
        ["Instrument", escape(item.name)], ["Exchange", escape(item.exchange || "Unavailable")],
        ["Quantity", escape(item.quantity)], ["Average cost", original(item.average,item.currency)],
        ["Reported price", original(item.price,item.currency)], ["Price date", dateLabel(portfolio.valuation_date)],
        ["Market value", euro(item.eur_cents)], ["Cost basis", original(item.cost,item.currency)],
        ["Unrealized P/L", euro(item.unrealized_cents)],
        ["Unrealized return", pct(holdingReturn(item))],
        ["Realized P/L YTD", euro(portfolio.ytd?.realized_by_holding.find(row => row.conid === item.conid)?.cents)],
        ["Allocation excluding cash", pct(holdingWeight(item, portfolio))]
    ]);
}

const labels = {
    deposit:"Deposit", withdrawal:"Withdrawal", buy:"Buy", sell:"Sell", dividend:"Dividend",
    tax:"Withholding tax", commission:"Commission", fee:"Brokerage fee", conversion:"Currency conversion",
    reinvestment:"Dividend reinvestment", corporate:"Corporate action", internal:"Brokerage transfer",
    transfer_unclassified:"Unclassified transfer", other:"Other activity"
};
export function transactionRows(items) {
    return items.length ? `<ul class="income-list investment-list">${items.map(item => `
        <li class="income-row"><div class="income-row-text">
          <strong>${labels[item.type] ?? "Other activity"}${item.symbol ? ` · ${escape(item.symbol)}` : ""}</strong>
          <small>${dateLabel(item.date)}${item.quantity ? ` · Quantity ${escape(item.quantity)}` : ""}
              ${item.commission ? ` · Commission ${original(item.commission,item.commission_currency)}` : ""}</small>
        </div><span class="income-source-value"><strong>${original(item.amount,item.currency)}</strong>
            <small>${euro(item.eur_cents)}${item.fx_date && item.fx_date !== item.date ? ` · FX ${dateLabel(item.fx_date)}` : ""}</small></span></li>
    `).join("")}</ul>` : empty("No matching imported transactions.");
}
