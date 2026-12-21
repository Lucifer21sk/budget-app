import { getSavingsGoals, getSavingsTransactions } from "./api.js";
import {
    destroySavingsDevelopmentChart, mountSavingsChart, setSavingsChartState, showSavingsChartHistory
} from "./savings/chart.js";
import { mountSavingsGoals } from "./savings/goals.js";
import { mountSavingsModal, savingsModalMarkup } from "./savings/modal.js";
import { updateSavingsSummary } from "./savings/summary.js";

export function renderSavingsPage(host) {
    destroySavingsDevelopmentChart();
    host.innerHTML = `

        <div class="savings-page">

            <div class="savings-page-header">
                <div>
                    <h2>My Savings</h2>
                    <p>Manage your savings goals and track your progress.</p>
                </div>

                <button class="primary-button" id="add-savings-goal">
                    <i data-lucide="plus"></i>
                    New savings goal
                </button>
            </div>

            <div class="savings-form-panel" id="savings-form-panel" style="display: none;">

                <div class="savings-section-header">
                    <div>
                        <h3>Create a savings goal</h3>
                        <p>Set a target and start saving towards it.</p>
                    </div>
                </div>

                <form id="new-savings-form">

                    <div class="savings-form-grid">

                        <div class="form-field">
                            <label for="new-goal-name">Goal name</label>
                            <input
                                type="text"
                                id="new-goal-name"
                                placeholder="e.g. Emergency Fund"
                                maxlength="100"
                                required
                            >
                        </div>

                        <div class="form-field">
                            <label for="new-goal-target">Target amount (€)</label>
                            <input
                                type="number"
                                id="new-goal-target"
                                placeholder="5000"
                                min="0.01"
                                step="0.01"
                                required
                            >
                        </div>

                        <div class="form-field">
                            <label for="new-goal-date">Target date (optional)</label>
                            <input
                                type="date"
                                id="new-goal-date"
                            >
                        </div>

                    </div>

                    <p id="new-goal-error" class="form-error"></p>

                    <div class="savings-form-actions">
                        <button type="submit" class="primary-button">
                            Create goal
                        </button>

                        <button type="button" class="secondary-button" id="cancel-new-goal">
                            Cancel
                        </button>
                    </div>

                </form>

            </div>

            <div class="savings-summary-grid">

                <div class="savings-summary-card">
                    <div class="summary-card-icon green">
                        <i data-lucide="wallet"></i>
                    </div>
                    <span title="Includes scheduled transactions">Total saved (active goals)</span>
                    <h3 id="total-saved">€0.00</h3>
                </div>

                <div class="savings-summary-card">
                    <div class="summary-card-icon blue">
                        <i data-lucide="target"></i>
                    </div>
                    <span>Total target</span>
                    <h3 id="total-target">€0.00</h3>
                </div>

                <div class="savings-summary-card">
                    <div class="summary-card-icon orange">
                        <i data-lucide="piggy-bank"></i>
                    </div>
                    <span>Active goals</span>
                    <h3 id="active-goals">0</h3>
                </div>

                <div class="savings-summary-card">
                    <div class="summary-card-icon purple">
                        <i data-lucide="chart-no-axes-combined"></i>
                    </div>
                    <span>Overall progress</span>
                    <h3 id="overall-progress">0%</h3>
                </div>

            </div>

            <!-- SAVINGS DEVELOPMENT CHART -->
            <div class="savings-chart-panel">

                <div class="savings-section-header">
                    <div>
                        <h3>Savings development</h3>
                        <p>All goals through today, including inactive goals.</p>
                    </div>

                    <select id="savings-chart-period" aria-label="Savings chart period" disabled>
                        <option value="6">Last 6 months</option>
                        <option value="12" selected>Last 12 months</option>
                        <option value="all">All time</option>
                    </select>
                </div>

                <div id="savings-chart" hidden>
                    <canvas id="savings-development-chart" role="img" aria-label="Savings balance over time in euros"></canvas>
                </div>
                <div id="savings-chart-status" class="savings-chart-status">
                    <p role="status">Loading savings history...</p>
                    <button class="secondary-button" type="button" hidden>Retry</button>
                </div>

            </div>

            <div class="savings-management-panel">

                <div class="savings-section-header">
                    <div>
                        <h3>Your savings goals</h3>
                        <p>Track and manage your financial targets.</p>
                    </div>

                    <select id="savings-filter">
                        <option value="active">Active goals</option>
                        <option value="all">All goals</option>
                        <option value="completed">Completed goals</option>
                    </select>
                </div>

                <div id="savings-goals-list">

                    <div class="empty-state">
                        <i data-lucide="piggy-bank"></i>
                        <p>Loading your savings goals...</p>
                    </div>

                </div>

            </div>

        ${savingsModalMarkup}
        </div>

    `;

    const container = host.querySelector(".savings-page");
    let savingsGoals = [];
    let loadVersion = 0;
    const history = new Map();

    function findGoal(id) {
        return savingsGoals.find(goal => Number(goal.id) === Number(id));
    }

    // One history request per goal per refresh, shared by the chart and modal.
    // Failed reads are evicted so either view can retry independently.
    function getHistory(goalId) {
        const id = Number(goalId);
        if (!history.has(id)) {
            const request = getSavingsTransactions(id).then(data => data.transactions || []).catch(error => {
                if (history.get(id) === request) history.delete(id);
                throw error;
            });
            history.set(id, request);
        }
        return history.get(id);
    }

    const modal = mountSavingsModal(container, { findGoal, refresh, getHistory });
    const goalList = mountSavingsGoals(container, { findGoal, refresh, readGoals: () => savingsGoals, open: modal.open });
    mountSavingsChart(container, refresh);
    window.lucide?.createIcons();
    refresh();

    async function refresh() {
        if (!container.isConnected) return;

        const request = ++loadVersion;
        history.clear();
        const isCurrent = () => container.isConnected && request === loadVersion;
        setSavingsChartState(container, "Loading savings history...");

        try {
            const data = await getSavingsGoals();
            if (!isCurrent()) return;

            savingsGoals = data.goals || [];
            updateSavingsSummary(savingsGoals, container);
            goalList.render();
        } catch (error) {
            if (!isCurrent()) return;

            console.error("Could not load savings:", error);
            goalList.list.textContent = "Could not load your savings goals.";
            setSavingsChartState(container, "Could not load savings history.", { retry: true });
            return;
        }

        try {
            const results = await Promise.all(savingsGoals.map(goal => getHistory(goal.id)));
            if (!isCurrent()) return;

            showSavingsChartHistory(container, results.flat());
        } catch (error) {
            if (!isCurrent()) return;

            console.error("Could not load savings chart history:", error);
            setSavingsChartState(container, "Could not load savings history.", { retry: true });
        }
    }
}
