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
    ["Return YTD", "return_pct", "percent"],
    ["Profit / loss YTD", "profit_cents", "trending-up"],
    ["Realized P&L YTD", "realized_cents", "check-check"],
    ["Unrealized P&L", "unrealized_cents", "layers"]
];

export function cards(portfolio) {
    const ytd = portfolio.ytd ?? {};
    return cardFields.map(([title, field, icon, neutral]) => {
        const value = ["portfolio_cents", "unrealized_cents"].includes(field) ? portfolio[field] : ytd[field];
        const style = value == null || value === 0 ? "investment-neutral" : neutral ?? (value > 0 ? "green" : "investment-loss");
        const format = field === "return_pct" ? pct : euro;
        return `<button type="button" class="savings-summary-card investment-metric" data-action="performance">
            <div class="summary-card-icon ${style}" aria-hidden="true"><i data-lucide="${icon}"></i></div>
            <span>${title}</span><strong class="investment-metric-value">${format(value)}</strong>
            ${field === "portfolio_cents" ? `<small>As of ${dateLabel(portfolio.valuation_date)}</small>` : ""}
            ${field === "return_pct" && value != null ? "<small>Modified Dietz estimate</small>" : ""}
            ${field === "deposits_cents" ? `<small>Withdrawals ${euro(ytd.withdrawals_cents)}</small>
                <small class="investment-net">Net invested ${euro(ytd.net_cents)}</small>` : ""}
        </button>`;
    }).join("");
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
