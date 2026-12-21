import {
    deleteIncomeSource, deleteIncomeTransaction, getIncomeSources, getIncomeTransactions,
    saveIncomeSource, saveIncomeTransaction
} from "./api.js";
import { mountMonthNavigation } from "./month-navigation.js";
import { mountIncomeChart } from "./income/chart.js";
import { mountIncomeDialog } from "./income/forms.js";
import { renderPending, renderSources, renderSummary, renderTransactions, summaryCards } from "./income/views.js";

let activeChart;

export function refreshIncomeTheme() {
    activeChart?.render();
}

export function destroyIncomePage() {
    activeChart?.destroy();
    activeChart = null;
}

export function renderIncomePage(host) {
    destroyIncomePage();
    host.innerHTML = `<div class="income-page">
        <header class="savings-page-header">
            <h2>Income</h2>
            <button class="primary-button" type="button" data-add-income>
                <i data-lucide="plus"></i> Add income
            </button>
        </header>
        <nav class="income-month" aria-label="Income month"></nav>
        <div class="income-load" role="status"></div>
        <button class="secondary-button income-retry" type="button" hidden>Retry</button>
        <div class="savings-summary-grid">${summaryCards()}</div>
        <section class="income-panel">
            <h3>Pending income confirmations</h3>
            <div data-pending></div>
        </section>
        <section class="income-panel" data-chart>
            <header class="income-section-heading">
                <div><h3>Income development</h3><p>Track your received income over time.</p></div>
                <select aria-label="Income chart period" disabled>
                    <option value="6">Last 6 months</option>
                    <option value="12" selected>Last 12 months</option>
                    <option value="all">All time</option>
                </select>
            </header>
            <div class="income-chart-frame" hidden>
                <canvas role="img" aria-label="Monthly received income in euros by income type"></canvas>
            </div>
            <p class="income-empty" role="status">Loading received income…</p>
        </section>
        <section class="income-panel">
            <header class="income-section-heading">
                <h3>Recurring income sources</h3>
                <select aria-label="Filter recurring sources" data-source-filter>
                    <option value="all">All sources</option><option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                </select>
            </header>
            <div data-sources></div>
        </section>
        <section class="income-panel">
            <header class="income-section-heading">
                <h3>Income transactions</h3>
                <select aria-label="Filter income transactions" data-transaction-filter>
                    <option value="all">All income</option><option value="recurring">Recurring</option>
                    <option value="one-time">One-time</option>
                </select>
            </header>
            <div data-transactions></div>
        </section>
        <dialog class="income-dialog" aria-labelledby="income-dialog-title">
            <header class="income-section-heading">
                <h2 id="income-dialog-title"></h2>
                <button class="modal-close-button" type="button" data-close aria-label="Close">
                    <i data-lucide="x"></i>
                </button>
            </header>
            <div class="income-dialog-body"></div>
        </dialog>
    </div>`;

    const page = host.firstElementChild;
    const status = page.querySelector(".income-load");
    const retry = page.querySelector(".income-retry");
    const sourceFilter = page.querySelector("[data-source-filter]");
    const transactionFilter = page.querySelector("[data-transaction-filter]");
    const sourceList = page.querySelector("[data-sources]");
    const transactionList = page.querySelector("[data-transactions]");
    const pendingList = page.querySelector("[data-pending]");
    const chart = mountIncomeChart(page.querySelector("[data-chart]"));
    activeChart = chart;
    const modal = mountIncomeDialog(page.querySelector("dialog"), () => load(true));

    let payments = null;
    let sources = null;
    let transactions = null;
    let scheduleError = false;
    let transactionError = false;
    let scheduleRequest = 0;
    let transactionRequest = 0;
    let loadingSchedule = false;
    let loadingTransactions = false;
    let month = mountMonthNavigation(page.querySelector("nav"), selected => {
        month = selected;
        load(false);
    });

    function monthTransactions() {
        return transactions?.filter(payment => payment.income_date.startsWith(month)) ?? null;
    }

    function renderMonth() {
        const received = monthTransactions();
        renderSummary(page, payments, received);
        renderPending(pendingList, payments);
        renderTransactions(transactionList, received, transactionFilter.value);
        const missingRate = payments?.some(payment => payment.expected_amount_cents_eur === null) ||
            transactions?.some(payment => payment.amount_cents_eur === null);
        const errors = [];
        if (scheduleError) errors.push("Could not load recurring income.");
        if (transactionError) errors.push("Could not load received income.");
        if (missingRate) errors.push("Records without an exchange rate are not included in EUR totals.");
        if (loadingSchedule || loadingTransactions) errors.push("Loading income…");
        status.textContent = errors.join(" ");
        retry.hidden = !(scheduleError || transactionError);
        window.lucide?.createIcons();
    }

    async function loadSchedule() {
        const request = ++scheduleRequest;
        loadingSchedule = true;
        scheduleError = false;
        payments = null;
        renderMonth();
        try {
            const data = await getIncomeSources(month);
            if (!page.isConnected || request !== scheduleRequest) return;
            sources = data.incomeSources;
            payments = data.payments;
            renderSources(sourceList, sources, sourceFilter.value);
        } catch {
            if (request === scheduleRequest) scheduleError = true;
        } finally {
            if (page.isConnected && request === scheduleRequest) {
                loadingSchedule = false;
                renderMonth();
            }
        }
    }

    async function loadTransactions() {
        const request = ++transactionRequest;
        loadingTransactions = true;
        transactionError = false;
        renderMonth();
        try {
            const data = await getIncomeTransactions();
            if (!page.isConnected || request !== transactionRequest) return;
            transactions = data.transactions;
            chart.setHistory(transactions);
        } catch {
            if (request === transactionRequest && page.isConnected) {
                transactionError = true;
                transactions = null;
                chart.setHistory(null);
            }
        } finally {
            if (page.isConnected && request === transactionRequest) {
                loadingTransactions = false;
                renderMonth();
            }
        }
    }

    function load(refreshTransactions) {
        if (!page.isConnected) return;
        return Promise.all([loadSchedule(), refreshTransactions ? loadTransactions() : undefined]);
    }

    function showSource(source) {
        const history = transactions?.filter(payment => payment.income_source_id === source.id);
        modal.details(source, history, {
            edit: () => modal.sourceForm(source, month, body => saveIncomeSource(body, source.id)),
            toggle: () => modal.confirmAction(
                source.is_active ? "Deactivate source?" : "Activate source?",
                source.is_active ? "Upcoming payments will stop. Received payments and past expectations are kept."
                    : "This source will schedule payments again from now on, within its configured dates.",
                source.is_active ? "Deactivate" : "Activate",
                () => saveIncomeSource({ isActive: !source.is_active }, source.id), false
            ),
            archive: () => modal.confirmAction("Delete recurring source?",
                "The source will be archived and upcoming payments will stop. Received payments and past expectations will be kept.",
                "Delete source", () => deleteIncomeSource(source.id))
        });
    }

    page.querySelector("[data-add-income]").addEventListener("click", () => {
        modal.add(month, saveIncomeSource, saveIncomeTransaction);
    });
    retry.addEventListener("click", () => load(true));
    sourceFilter.addEventListener("change", () => {
        renderSources(sourceList, sources, sourceFilter.value);
        window.lucide?.createIcons();
    });
    transactionFilter.addEventListener("change", renderMonth);
    pendingList.addEventListener("click", event => {
        const button = event.target.closest("[data-confirm-source]");
        if (!button) return;
        const id = Number(button.dataset.confirmSource);
        const payment = payments?.find(item => !item.confirmed && item.source_id === id &&
            item.scheduled_date === button.dataset.occurrence);
        if (payment) modal.confirm(payment, saveIncomeTransaction, sources?.some(source => source.id === id));
    });
    sourceList.addEventListener("click", event => {
        const id = Number(event.target.closest("[data-source]")?.dataset.source);
        const source = sources?.find(item => item.id === id);
        if (source) showSource(source);
    });
    transactionList.addEventListener("click", event => {
        const edit = event.target.closest("[data-edit-payment]");
        const remove = event.target.closest("[data-delete-payment]");
        const id = Number(edit?.dataset.editPayment ?? remove?.dataset.deletePayment);
        const payment = transactions?.find(item => item.id === id);
        if (!payment) return;
        if (edit) modal.transactionForm(payment, month, body => saveIncomeTransaction(body, id));
        else modal.confirmAction("Delete income transaction?",
            payment.scheduled_date
                ? "This removes the received amount. Its scheduled payment can be confirmed again if it is still valid."
                : "This permanently removes the transaction from received income.",
            "Delete transaction", () => deleteIncomeTransaction(id));
    });
    renderSources(sourceList, null, sourceFilter.value);
    load(true);
}
