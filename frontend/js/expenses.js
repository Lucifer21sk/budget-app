import {
    deleteExpenseRecord, getExpenseDevelopment, getExpenseMonth, getExpenseSetup,
    getFixedExpenseHistory, saveExpenseRecord
} from "./api.js";
import { mountMonthNavigation } from "./month-navigation.js";
import { escapeHTML as escape } from "./shared/format.js";
import { money } from "./shared/finance.js";
import { mountExpenseCharts } from "./expenses/charts.js";
import { dialogMarkup, mountExpenseDialog } from "./expenses/dialog.js";
import { addExpense, manageCategories, paymentForm, sourceDetails, transactionDetails } from "./expenses/forms.js";
import { isPaid, renderHistory, renderOverview, renderSources, renderSummary, summaryCards, transactionRows } from "./expenses/views.js";

let activeCharts;

export function destroyExpensesPage() {
    activeCharts?.destroy();
    activeCharts = null;
}

export function refreshExpensesTheme() {
    activeCharts?.render();
}

export function renderExpensesPage(host) {
    destroyExpensesPage();
    host.innerHTML = `<div class="expenses-page">
        <header class="savings-page-header expense-header">
            <h2>Expenses</h2>
            <div class="income-actions">
                <button type="button" class="secondary-button" data-action="categories" disabled>Manage categories</button>
                <button type="button" class="primary-button" data-action="add" disabled>
                    <i data-lucide="plus" aria-hidden="true"></i> Add expense
                </button>
            </div>
        </header>
        <nav class="income-month" aria-label="Expense month"></nav>
        <p class="income-load" data-status role="status"></p>
        <button type="button" class="secondary-button income-retry" data-action="retry" hidden>Retry</button>
        <div class="savings-summary-grid">${summaryCards()}</div>
        <section class="income-panel">
            <h3>Fixed expense payments</h3>
            <div data-overview></div>
        </section>
        <section class="income-panel" data-development>
            <header class="income-section-heading">
                <h3>Expense development</h3>
                <select aria-label="Expense chart period">
                    <option value="6">Last 6 months</option><option value="12" selected>Last 12 months</option>
                    <option value="all">All time</option>
                </select>
            </header>
            <div class="income-chart-frame" hidden><canvas role="img" aria-label="Monthly allocated expenses"></canvas></div>
            <p class="income-empty" role="status">Loading expense history…</p>
        </section>
        <section class="income-panel" data-distribution>
            <header class="income-section-heading">
                <h3>Spending by category</h3>
                <select aria-label="Category chart expense type">
                    <option value="all">All expenses</option><option value="fixed">Fixed</option><option value="everyday">Everyday</option>
                </select>
            </header>
            <div class="expense-distribution">
                <div class="expense-doughnut" hidden>
                    <canvas role="img" aria-label="Monthly expenses by category"></canvas>
                    <strong class="expense-doughnut-total" aria-hidden="true"></strong>
                </div>
                <ul class="expense-legend"></ul>
            </div>
            <p class="income-empty" role="status">Loading monthly expenses…</p>
        </section>
        <section class="income-panel">
            <header class="income-section-heading">
                <h3>Recurring fixed expense sources</h3>
                <select aria-label="Filter fixed expense sources" data-source-filter>
                    <option value="active" selected>Active</option><option value="all">All</option><option value="inactive">Inactive</option>
                </select>
            </header>
            <div data-sources></div>
        </section>
        <section class="income-panel">
            <header class="income-section-heading">
                <h3>Expense transaction history</h3>
                <div class="expense-filters">
                    <select aria-label="Filter expense type" data-type-filter>
                        <option value="all">All expenses</option><option value="payment">Fixed</option><option value="everyday">Everyday</option>
                    </select>
                    <select aria-label="Filter expense category" data-category-filter><option value="">All categories</option></select>
                </div>
            </header>
            <p class="income-muted expense-history-note">History uses actual payment dates. Fixed expenses count against the budget in their scheduled month.</p>
            <div data-history></div>
        </section>
        ${dialogMarkup}
    </div>`;

    const page = host.firstElementChild;
    const query = selector => page.querySelector(selector);
    const sourceFilter = query("[data-source-filter]");
    const typeFilter = query("[data-type-filter]");
    const categoryFilter = query("[data-category-filter]");
    const retry = query("[data-action=retry]");
    let setup;
    let monthly = null;
    let monthRequest = 0;
    let setupRequest = 0;
    let chartRequest = 0;
    let refreshSections = ["setup", "month", "chart"];
    const errors = new Map();
    const loading = new Set();
    const category = id => setup?.categories.find(item => item.id === id);
    const charts = mountExpenseCharts(page, category);
    activeCharts = charts;
    const dialog = mountExpenseDialog(query("dialog"), () => load(refreshSections));
    let month = mountMonthNavigation(query("nav"), selected => {
        month = selected;
        load(["month"]);
    });

    function renderHistorySection() {
        query("[data-history]").innerHTML = renderHistory(monthly, category, typeFilter.value, categoryFilter.value);
        window.lucide?.createIcons();
    }

    function renderSourceSection() {
        query("[data-sources]").innerHTML = renderSources(setup?.sources, sourceFilter.value, category);
        window.lucide?.createIcons();
    }

    function renderMonth() {
        renderSummary(page, monthly);
        query("[data-overview]").innerHTML = renderOverview(monthly, category);
        renderHistorySection();
        charts.setMonth(monthly, loading.has("month") ? "Loading monthly expenses…"
            : errors.has("month") ? "Monthly spending is unavailable." : undefined);
    }

    function renderSetup() {
        const selected = categoryFilter.value;
        categoryFilter.innerHTML = '<option value="">All categories</option>' +
            setup.categories.map(item => `<option value="${item.id}">${escape(item.name)}${item.archived ? " (archived)" : ""}</option>`).join("");
        if (setup.categories.some(item => String(item.id) === selected)) categoryFilter.value = selected;
        query("[data-action=add]").disabled = false;
        query("[data-action=categories]").disabled = false;
        renderSourceSection();
        renderMonth();
    }

    function showStatus() {
        const warnings = [];
        if (monthly?.savings_cents) warnings.push(`Savings budget impact: ${money(-monthly.savings_cents)}.`);
        if (monthly?.brokerage_transfer_cents) warnings.push(`Brokerage budget impact: ${money(-monthly.brokerage_transfer_cents)}.`);
        if (monthly?.brokerage_unconverted) warnings.push("Some brokerage transfers lack historical exchange rates.");
        if (monthly?.brokerage_unclassified) warnings.push("Unclassified brokerage transfers are excluded from the budget.");
        query("[data-status]").textContent = [...errors.values(), ...warnings, ...(loading.size ? ["Loading expenses…"] : [])].join(" ");
        retry.hidden = errors.size === 0;
    }

    async function read(section, current, fetch, apply, onError) {
        loading.add(section);
        errors.delete(section);
        showStatus();
        try {
            const result = await fetch();
            if (page.isConnected && current()) apply(result);
        } catch {
            if (page.isConnected && current()) {
                errors.set(section, { setup: "Could not load expense categories or sources.",
                    month: "Could not load this month’s expenses.", chart: "Could not load expense development." }[section]);
                onError?.();
            }
        } finally {
            if (page.isConnected && current()) {
                loading.delete(section);
                if (section === "month") renderMonth();
                showStatus();
            }
        }
    }

    function load(sections) {
        if (!page.isConnected) return;
        return Promise.all(sections.map(section => {
            if (section === "setup") {
                const request = ++setupRequest;
                return read("setup", () => request === setupRequest, getExpenseSetup, data => {
                    setup = data;
                    renderSetup();
                });
            }
            if (section === "chart") {
                const request = ++chartRequest;
                return read("chart", () => request === chartRequest, getExpenseDevelopment,
                    data => charts.setHistory(data.months),
                    () => charts.setHistory(null, "Expense development is unavailable."));
            }
            const request = ++monthRequest;
            monthly = null;
            const fetch = read("month", () => request === monthRequest, () => getExpenseMonth(month),
                data => { monthly = data; });
            renderMonth();
            return fetch;
        }));
    }

    function save(type, body, id) {
        refreshSections = type === "category" ? ["setup"]
            : type === "fixed" || (type === "payment" && body.updateFutureAmount) ? ["setup", "month", "chart"] : ["month", "chart"];
        return saveExpenseRecord(type, body, id);
    }
    function remove(type, id) {
        refreshSections = type === "category" ? ["setup"] : type === "fixed" ? ["setup", "month", "chart"] : ["month", "chart"];
        return deleteExpenseRecord(type, id);
    }

    function openTransaction(item) {
        transactionDetails(dialog, item, category(item.category_id), setup.categories, {
            save: body => save(item.type, body, item.id), remove: () => remove(item.type, item.id)
        });
    }

    sourceFilter.addEventListener("change", renderSourceSection);
    typeFilter.addEventListener("change", renderHistorySection);
    categoryFilter.addEventListener("change", renderHistorySection);
    page.addEventListener("click", event => {
        const button = event.target.closest("button[data-action]");
        if (!button || button.disabled) return;
        const { action, id: key } = button.dataset;
        const id = Number(key);
        if (action === "retry") {
            load([...errors.keys()]);
            return;
        }
        if (!setup) return;
        if (action === "add") addExpense(dialog, setup.categories, save);
        else if (action === "categories") manageCategories(dialog, () => setup,
            (body, categoryId) => save("category", body, categoryId), categoryId => remove("category", categoryId));
        else if (action === "source") {
            const source = setup.sources.find(item => item.id === id);
            if (!source) return;
            sourceDetails(dialog, source, category(source.category_id), setup.categories, {
                save: body => save("fixed", body, id), archive: () => remove("fixed", id),
                loadHistory: () => getFixedExpenseHistory(id)
            });
        } else if (action === "occurrence") {
            const item = monthly?.occurrences[id];
            if (!item) return;
            if (isPaid(item)) openTransaction({ ...item, type: "payment", date: item.payment_date, amount_cents: item.actual_amount_cents });
            else paymentForm(dialog, item, body => save("payment", body),
                { allowFuture: setup.sources.some(source => source.id === item.source_id) });
        } else {
            const item = transactionRows(monthly).find(row => row.id === id && row.type === action);
            if (item) openTransaction(item);
        }
    });

    window.lucide?.createIcons();
    load(refreshSections);
}
