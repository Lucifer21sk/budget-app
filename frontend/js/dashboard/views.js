import { categories } from "../income/model.js";
import { progressPercent } from "../savings/utils.js";
import { money } from "../shared/finance.js";
import { dateLabel, escapeHTML } from "../shared/format.js";

const amount = (cents, currency, signed) => cents == null ? "&mdash;" : escapeHTML(money(cents, currency, signed));
const tone = value => value > 0 ? "dash-positive" : value < 0 ? "dash-negative" : "";
const icon = (name, color) => `<span class="summary-card-icon ${color}" aria-hidden="true"><i data-lucide="${escapeHTML(name)}"></i></span>`;
const link = (page, label) => `<a class="secondary-button dash-link" href="#${page}">${label}<i data-lucide="arrow-up-right" aria-hidden="true"></i></a>`;
const chart = label => `<div class="dash-chart-frame" hidden><canvas role="img" aria-label="${label}"></canvas></div>
    <p class="dash-muted" role="status" hidden></p>`;

const summary = [
    ["tracked-assets", "Tracked assets", "layers", "blue"],
    ["monthly-income", "Monthly income", "banknote", "green"],
    ["monthly-expenses", "Monthly expenses", "receipt", "orange"],
    ["available-money", "Available budget", "wallet", ""]
];

export function layout() {
    return `<div class="dashboard-v2">
        <header class="dash-header">
            <div><h1>Dashboard</h1><p class="dash-muted">Your assets and monthly finances at a glance.</p></div>
            <nav class="income-month" aria-label="Dashboard month"></nav>
        </header>
        <div class="dash-load" role="status"></div>
        <button type="button" class="secondary-button dash-retry" hidden>Retry</button>
        <div class="dash-summary">
            ${summary.map(([id, title, symbol, color]) => `<article class="savings-summary-card">
                ${icon(symbol, color)}<span>${title}</span><h3 id="${id}">&mdash;</h3><small class="dash-muted"></small>
            </article>`).join("")}
        </div>
        <div class="dash-pair dash-development">
            <section class="income-panel" data-development-chart>
                <header class="dash-panel-header">
                    <h2>Monthly financial development</h2>
                    <select aria-label="Financial development chart period">
                        <option value="3">3M</option><option value="6" selected>6M</option>
                        <option value="12">1Y</option><option value="all">All</option>
                    </select>
                </header>
                ${chart("Monthly confirmed income, total expenses and available budget in euros")}
                <p class="dash-muted" data-development-note></p>
                <button class="secondary-button" type="button" data-development-retry hidden>Retry chart</button>
            </section>
            <section class="income-panel"><h2>Monthly cash flow</h2><div data-cash-flow></div></section>
        </div>
        <div class="dash-pair">
            <section class="income-panel">
                <header class="dash-panel-header"><h2>Savings</h2>${link("savings", "View savings")}</header>
                <div data-savings-overview></div>
            </section>
            <section class="income-panel" data-portfolio-chart>
                <header class="dash-panel-header"><h2>Investments</h2>${link("investments", "View investments")}</header>
                <div data-investment-overview></div>
                ${chart("Recent IBKR portfolio valuations in euros")}
            </section>
        </div>
        <section class="income-panel">
            <header class="dash-panel-header"><h2>Upcoming payments</h2><span class="dash-muted">Next 30 days</span></header>
            <div data-payments></div>
        </section>
    </div>`;
}

function card(page, key, cents, note, className = "") {
    const value = page.querySelector(`#${key}`);
    value.innerHTML = amount(cents);
    value.className = className;
    value.nextElementSibling.textContent = note;
}

export function renderMonth(page, data) {
    const income = data?.income.monthly_received_cents_eur;
    const available = data?.available_money_cents;
    const budget = page.querySelector("#available-money");
    budget.parentElement.querySelector(".summary-card-icon").className =
        `summary-card-icon ${available > 0 ? "green" : available < 0 ? "dash-red-icon" : ""}`;
    card(page, "monthly-income", income, "Confirmed and received");
    card(page, "monthly-expenses", data?.expenses_cents, "Fixed and everyday expenses");
    const partial = data?.brokerage_unconverted || data?.brokerage_unclassified;
    card(page, "available-money", available, partial ? "Some brokerage transfers excluded" : "After expenses and transfers", tone(available));
    const host = page.querySelector("[data-cash-flow]");
    if (!data) {
        host.innerHTML = '<p class="dash-muted">Monthly amounts are not available.</p>';
        return;
    }
    const rows = [
        ["Confirmed income", income, "green"],
        ["Fixed expenses", data.fixed_expenses.monthly_recurring_cents_eur, "blue"],
        ["Everyday expenses", data.everyday_expenses.this_month_cents, "orange"],
        ["Net savings contributions", data.savings_transfer_cents, "purple"],
        ["Net investment contributions", data.brokerage_transfer_cents, "cyan"]
    ];
    const scale = Math.max(1, ...rows.map(([, value]) => Math.abs(value)));
    const hasNegative = rows.some(([, value]) => value < 0);
    host.innerHTML = `<ul class="dash-flow">
        ${rows.map(([name, value, color]) => `<li>
            <div><span>${name}</span><strong>${amount(value)}</strong></div>
            <div class="dash-bar ${hasNegative ? "dash-diverging" : ""}" aria-hidden="true">
                <span class="dash-${color} ${value < 0 ? "dash-left" : ""}"
                    style="--width:${Math.abs(value) / scale * (hasNegative ? 50 : 100)}%"></span>
            </div>
        </li>`).join("")}
    </ul>
    <div class="dash-remaining"><span>Remaining budget</span><strong class="${tone(available)}">${amount(available)}</strong></div>`;
}

function paymentRows(rows, empty) {
    if (!rows.length) return `<p class="dash-muted">${empty}</p>`;
    return `<ul class="dash-payments">${rows.map(row => {
        const income = row.type === "income";
        const symbol = income ? (Object.hasOwn(categories, row.category) ? categories[row.category].icon : "wallet") : row.icon ?? "receipt";
        return `<li><a href="#${income ? "income" : "expenses"}">
            ${icon(symbol, income ? "green" : "orange")}
            <span><strong>${escapeHTML(row.name)}</strong><small class="dash-muted">${dateLabel(row.date)} &middot; ${income ? "Income" : "Expense"}</small></span>
            <strong class="${income ? "dash-positive" : ""}">${amount(income ? row.cents : -row.cents, row.currency, true)}</strong>
        </a></li>`;
    }).join("")}</ul>`;
}

export function renderOverview(page, data) {
    const { assets, savings, investments, payments } = data;
    const dates = assets.valuation_date ? `Portfolio: ${dateLabel(assets.valuation_date)}` : assets.tracks_brokerage
        ? "Portfolio valuation unavailable" : "Current savings only";
    card(page, "tracked-assets", assets.total_cents, assets.partial ? `Partial total · ${dates}` : dates);

    page.querySelector("[data-savings-overview]").innerHTML = `
        <strong class="dash-panel-value">${amount(savings.total_current_balance_cents)}</strong>
        <p class="dash-muted">${savings.active_count} active ${savings.active_count === 1 ? "goal" : "goals"}${savings.missing_rates ? " · Missing exchange rates" : savings.converted ? " · Converted to EUR" : ""}</p>
        ${savings.goals.length ? `<ul class="dash-goals">${savings.goals.map(goal => {
            const progress = Math.max(0, progressPercent(goal.current_balance_cents, goal.target_amount_cents));
            return `<li>
                <div><strong>${escapeHTML(goal.name)}</strong><span>${amount(goal.current_balance_cents, goal.currency)} /
                    ${amount(goal.target_amount_cents, goal.currency)}</span></div>
                <div class="savings-progress" role="progressbar" aria-label="${escapeHTML(goal.name)}"
                    aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress.toFixed(1)}">
                    <div class="savings-progress-fill" style="width:${progress}%"></div>
                </div>
            </li>`;
        }).join("")}</ul>` : ""}`;

    const returns = investments?.ytd?.return_pct;
    const profit = investments?.ytd?.profit_cents;
    page.querySelector("[data-investment-overview]").innerHTML = `
        <strong class="dash-panel-value">${amount(investments?.portfolio_cents)}</strong>
        <p class="dash-muted">${investments ? `Valued ${dateLabel(investments.valuation_date)}` : "No imported portfolio valuation"}</p>
        <dl class="dash-metrics">
            <div><dt>YTD return <small class="dash-muted">(Modified Dietz)</small></dt>
                <dd class="${tone(returns)}">${returns == null ? "&mdash;" : escapeHTML(new Intl.NumberFormat("en-IE", {
                    style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero"
                }).format(returns / 100))}</dd></div>
            <div><dt>YTD profit / loss</dt><dd class="${tone(profit)}">${amount(profit, "EUR", true)}</dd></div>
        </dl>`;

    page.querySelector("[data-payments]").innerHTML =
        paymentRows(payments.upcoming, "No pending payments in the next 30 days.") +
        (payments.overdue.length ? `<h3 class="dash-overdue">Overdue <small class="dash-muted">Last 30 days</small></h3>
            ${paymentRows(payments.overdue, "")}` : "");
}
