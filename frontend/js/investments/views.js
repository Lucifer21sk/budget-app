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
    ["Imported net contributions", "net_contributions_cents", "arrow-down-up", "purple"],
    ["Report profit / loss", "profit_cents", "trending-up", "green"],
    ["Simple report return", "total_return", "percent", "green"],
    ["Holdings market value", "holdings_cents", "layers", "blue"],
    ["Brokerage cash", "cash_cents", "wallet", "orange"]
];

export function cards(portfolio) {
    return cardFields.map(([title, field, icon, color]) => {
        const value = portfolio[field];
        const style = color === "green" && value < 0 ? "investment-loss" : color;
        return `<div class="savings-summary-card">
            <div class="summary-card-icon ${style}" aria-hidden="true"><i data-lucide="${icon}"></i></div>
            <span>${title}</span><h3>${field === "total_return" ? pct(value) : euro(value)}</h3>
        </div>`;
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
    return `
        ${period ? `<p class="income-muted">IBKR report period: ${dateLabel(period.from)}–${dateLabel(period.to)}.
            Snapshot metrics and imported-period activity below are not additive.</p>`
            : '<p class="income-muted">No reconciled profit and loss report is available. Imported activity is not a lifetime return.</p>'}
        ${facts([
            ["Realized (report period)", euro(period?.realized_cents)], ["Unrealized (open positions)", euro(portfolio.unrealized_cents)],
            ["FX translation (report period)", euro(period?.fx_cents)], ["Imported dividends", euro(sumActivity(activity, "dividend"))],
            ["Imported withholding", euro(sumActivity(activity, "tax"))], ["Imported cash fees", euro(sumActivity(activity, "fee"))],
            ["Imported cash commissions", euro(sumActivity(activity, "commission"))],
            ["Execution commissions (reported on trades)", euro(sumActivity(activity, "trade_commission"))],
            ["Imported deposits", euro(portfolio.deposits_cents)], ["Imported withdrawals", euro(portfolio.withdrawals_cents)]
        ])}`;
}

export function dividends(activity, today) {
    const month = today.slice(0, 7);
    const year = today.slice(0, 4);
    const gross = sumActivity(activity, "dividend");
    const withholding = sumActivity(activity, "tax");
    const reinvested = sumActivity(activity, "reinvestment");
    if ([gross, withholding, reinvested].every(value => value === null)) return empty("No dividend analytics available in imported reports.");
    const months = new Set(activity.filter(item => item.type === "dividend").map(item => item.month)).size;
    return `<p class="income-muted">Imported periods only. Withholding is not linked to individual dividends;
        retained amounts and reinvestment rates are unavailable without a reliable linkage.</p>
        ${facts([
            ["Gross this month", euro(sumActivity(activity.filter(item => item.month === month), "dividend"))],
            ["Gross this year", euro(sumActivity(activity.filter(item => item.month.startsWith(year)), "dividend"))],
            ["Average per dividend-paying month", euro(gross == null || !months ? null : Math.round(gross / months))],
            ["Gross imported dividends", euro(gross)], ["Imported withholding", euro(withholding)],
            ["Gross less imported withholding", euro(gross == null || withholding == null ? null : gross - Math.abs(withholding))],
            ["Identified reinvestment purchases", euro(reinvested == null ? null : Math.abs(reinvested))]
        ])}`;
}

export function cashBalances(portfolio) {
    if (!portfolio.cash.length) return empty(portfolio.cash_cents == null ? "Currency cash balances are unavailable."
        : `IBKR reported ${euro(portfolio.cash_cents)} in closing cash but did not provide a currency breakdown.`);
    return `<p class="income-muted">Reported closing cash, not cash available for withdrawal.</p>
        ${facts(portfolio.cash.map(item => [escape(item.currency), `${original(item.balance, item.currency)}
          <small>${euro(item.eur_cents)}${item.fx_date && item.fx_date !== portfolio.valuation_date ? ` · FX ${dateLabel(item.fx_date)}` : ""}</small>`]))}`;
}

export function holdings(portfolio, sort) {
    const rows = [...portfolio.holdings].sort((a, b) => sort === "name"
        ? a.name.localeCompare(b.name) : (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity));
    if (!rows.length) return empty("No open positions in the latest detailed valuation.");
    return `<ul class="income-list investment-list">${rows.map(item => `
        <li><button type="button" class="income-row income-source-row" data-holding="${escape(item.conid)}">
            <span class="income-row-text"><strong>${escape(item.symbol || item.conid)}</strong>
                <small>${escape(item.name)} · ${escape(item.asset)} · ${escape(item.exchange)} · ${escape(item.currency)}</small>
                <small>${escape(item.quantity)} shares · Avg ${original(item.average,item.currency)} · Price ${original(item.price,item.currency)}</small>
            </span>
            <span class="income-source-value"><strong>${euro(item.eur_cents)}</strong>
                <small>Unrealized ${euro(item.unrealized_cents)} · ${pct(item.cost_cents > 0 && item.unrealized_cents != null ? item.unrealized_cents / item.cost_cents * 100 : null)}</small>
                <small>Weight ${pct(portfolio.portfolio_cents > 0 && item.eur_cents != null ? item.eur_cents / portfolio.portfolio_cents * 100 : null)}</small>
            </span>
        </button></li>`).join("")}</ul>`;
}

export function holdingFacts(item, portfolio) {
    return facts([
        ["Instrument", escape(item.name)], ["Exchange", escape(item.exchange || "Unavailable")],
        ["Quantity", escape(item.quantity)], ["Average cost", original(item.average,item.currency)],
        ["Reported price", original(item.price,item.currency)], ["Price date", dateLabel(portfolio.valuation_date)],
        ["Market value", euro(item.eur_cents)], ["Cost basis", original(item.cost,item.currency)],
        ["Unrealized P/L", euro(item.unrealized_cents)],
        ["Weight", pct(portfolio.portfolio_cents > 0 && item.eur_cents != null ? item.eur_cents / portfolio.portfolio_cents * 100 : null)]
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
