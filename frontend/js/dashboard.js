
import { getDashboard } from "./api.js";

/* =========================================
   RENDER DASHBOARD
========================================= */

export function renderDashboard(container) {

    container.innerHTML = `

        <div class="dashboard-grid">

            <div class="stat-card">
                <div class="stat-card-header">
                    <span>Monthly income</span>
                    <div class="stat-icon green">
                        <i data-lucide="trending-up"></i>
                    </div>
                </div>
                <h2 id="monthly-income">--</h2>
                <p>Income this month</p>
            </div>

            <div class="stat-card">
                <div class="stat-card-header">
                    <span>Fixed expenses</span>
                    <div class="stat-icon blue">
                        <i data-lucide="receipt"></i>
                    </div>
                </div>
                <h2 id="fixed-expenses">--</h2>
                <p>Committed monthly</p>
            </div>

            <div class="stat-card">
                <div class="stat-card-header">
                    <span>Everyday expenses</span>
                    <div class="stat-icon orange">
                        <i data-lucide="shopping-cart"></i>
                    </div>
                </div>
                <h2 id="everyday-expenses">--</h2>
                <p>Spent this month</p>
            </div>

            <div class="stat-card">
                <div class="stat-card-header">
                    <span>Available money</span>
                    <div class="stat-icon green">
                        <i data-lucide="wallet"></i>
                    </div>
                </div>
                <h2 id="available-money">--</h2>
                <p>After expenses</p>
            </div>

        </div>

        <div class="dashboard-charts">

            <div class="dashboard-panel income-expense-panel">
                <div class="panel-header">
                    <div>
                        <h3>Income vs. Expenses</h3>
                        <p>Your monthly financial overview</p>
                    </div>
                    <span class="panel-period">This year</span>
                </div>

                <div class="chart-placeholder" id="income-expense-chart">
                    <i data-lucide="chart-no-axes-combined"></i>
                    <span>Chart will appear here</span>
                </div>
            </div>

            <div class="dashboard-panel savings-panel">

                <div class="panel-header">
                    <div>
                        <h3>Savings goals</h3>
                        <p>Your savings progress</p>
                    </div>
                </div>

                <div id="savings-overview"></div>

            </div>

        </div>

        <div class="dashboard-panel investments-panel">
            <div class="panel-header">
                <div>
                    <h3>Investment overview</h3>
                    <p id="investment-valuation-date"></p>
                </div>
            </div>

            <div class="investment-summary" id="investment-overview"></div>
        </div>

        <div class="dashboard-panel transactions-panel">
            <div class="panel-header">
                <div>
                    <h3>Recent transactions</h3>
                    <p>Your latest financial activity</p>
                </div>
            </div>

            <div id="recent-transactions">
                <div class="empty-state">
                    <i data-lucide="history"></i>
                    <p>Your recent transactions will appear here.</p>
                </div>
            </div>
        </div>

    `;

    if (window.lucide) {
        window.lucide.createIcons();
    }
}


/* =========================================
   LOAD DASHBOARD DATA
========================================= */

export async function loadDashboard(container) {
    const incomeValue = container.querySelector("#monthly-income");

    try {

        const data = await getDashboard();
        if (!incomeValue.isConnected) return;

        const formatMoney = (cents) => {

            return new Intl.NumberFormat("en-DE", {
                style: "currency",
                currency: "EUR"
            }).format(cents / 100);

        };

        // Financial summary

        incomeValue.textContent =
            formatMoney(data.income.monthly_received_cents_eur ?? data.income.monthly_recurring_cents_eur);

        container.querySelector("#fixed-expenses").textContent =
            formatMoney(data.fixed_expenses.monthly_recurring_cents_eur);

        container.querySelector("#everyday-expenses").textContent =
            formatMoney(data.everyday_expenses.this_month_cents);

        container.querySelector("#available-money").textContent =
            formatMoney(data.available_money_cents);

        renderBrokerageOverview(container, data, formatMoney);

        // Savings goals

        renderSavingsGoals(data.savings?.goals || [], container);

    } catch (error) {

        console.error("Could not load dashboard:", error);

    }

}


/* =========================================
   RENDER SAVINGS GOALS
========================================= */

export function renderSavingsGoals(goals, dashboardContainer = document) {

    const savingsContainer =
        dashboardContainer.querySelector("#savings-overview");

    if (!savingsContainer) return;

    if (!goals || goals.length === 0) {

        savingsContainer.innerHTML = `
            <div class="empty-state">
                <i data-lucide="piggy-bank"></i>
                <p>You haven't created any savings goals yet.</p>
            </div>
        `;

        if (window.lucide) {
            window.lucide.createIcons();
        }

        return;
    }

    savingsContainer.innerHTML = goals.map(goal => {

        const current = Number(goal.current_balance_cents);
        const target = Number(goal.target_amount_cents);

        const percentage = target > 0
            ? Math.min((current / target) * 100, 100)
            : 0;

        const money = amount => new Intl.NumberFormat("en-DE", {
            style: "currency",
            currency: goal.currency || "EUR"
        }).format(amount / 100);

        return `
            <div class="savings-goal">

                <div class="savings-goal-header">
                    <strong>${escapeHTML(goal.name)}</strong>
                    <span>${percentage.toFixed(1)}%</span>
                </div>

                <div class="savings-progress">
                    <div
                        class="savings-progress-fill"
                        style="width: ${percentage}%"
                    ></div>
                </div>

                <div class="savings-goal-footer">
                    <span>${money(current)} saved</span>
                    <span>Target: ${money(target)}</span>
                </div>

            </div>
        `;

    }).join("");

    if (window.lucide) {
        window.lucide.createIcons();
    }

}


/* =========================================
   HTML ESCAPING
========================================= */

function escapeHTML(value) {

    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);

}

function renderBrokerageOverview(container, data, money) {
    const overview = container.querySelector("#investment-overview");
    const portfolio = data.investments;
    if (!portfolio) {
        overview.textContent = "Connect Interactive Brokers on the Investments page.";
        return;
    }
    const fields = [
        ["Portfolio value", portfolio.portfolio_cents], ["Imported net contributions", portfolio.net_contributions_cents],
        ["Report profit / loss", portfolio.profit_cents], ["Brokerage cash", portfolio.cash_cents]
    ];
    overview.innerHTML = fields.map(([label, amount]) => `
        <div class="investment-stat"><span>${label}</span>
            <strong>${amount == null ? "Unavailable" : money(amount)}</strong></div>
    `).join("") + `<div class="investment-stat"><span>Simple report return</span>
        <strong>${portfolio.total_return == null ? "Unavailable" : portfolio.total_return.toFixed(2) + "%"}</strong></div>`;
    const notes = [`Valued ${portfolio.valuation_date}`];
    if (data.brokerage_transfer_cents) notes.push(`Budget impact this month: ${money(-data.brokerage_transfer_cents)}`);
    if (data.brokerage_unconverted) notes.push("Some transfers lack historical exchange rates");
    if (data.brokerage_unclassified) notes.push("Unclassified transfers excluded from the budget");
    container.querySelector("#investment-valuation-date").textContent = notes.join(" · ");
}
