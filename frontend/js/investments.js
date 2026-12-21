import { transactionMarkup } from "./investments/transactions.js";
import { mountReconciliation } from "./investments/reconciliation.js";
import { lastSyncLabel } from "./investments/sync-time.js";
import { ibkrRequest } from "./api.js";
import { dateLabel, escapeHTML as escape } from "./shared/format.js";
import { dialogMarkup, mountExpenseDialog } from "./expenses/dialog.js";
import { holdingChart, mountInvestmentCharts } from "./investments/charts.js";
import { connectionData, connectScreen, settingsActions, bindSettingsActions, connectionDetails } from "./investments/settings.js";
import { cards, cashBalances, dividends, euro, holdingFacts, holdings, profitBreakdown, transactionRows } from "./investments/views.js";

let active;
export function destroyInvestmentsPage() { active?.destroy(); active = null; }
export function refreshInvestmentsTheme() { active?.render(); }

const periods = '<option value="1">1M</option><option value="3">3M</option><option value="6">6M</option><option value="ytd" selected>YTD</option><option value="12">1Y</option><option value="all">All</option>';
const dividendPeriods = '<option value="ytd" selected>YTD</option><option value="12">Last 12 months</option><option value="all">All</option>';
const chartMarkup = label => `<div class="income-chart-frame" hidden><canvas role="img" aria-label="${label}"></canvas></div><p role="status" class="income-empty"></p>`;
const running = job => job && ["queued","waiting"].includes(job.status);
const jobStatus = job => running(job) && job.phase ? job.phase : job.status;
const stamp = value => value ? new Date(typeof value === "number" || value.includes("T")
    ? value : value.replace(" ", "T") + "Z").toLocaleString() : "—";

export function renderInvestmentsPage(host) {
    destroyInvestmentsPage();
    host.innerHTML = `<div class="investments-page income-page">
        <header class="savings-page-header investment-header">
            <h2>Investments</h2><div class="investment-header-actions">
                <div data-connection-status role="status"></div>
                <button type="button" class="secondary-button investment-gear" data-action="settings" aria-label="IBKR settings" title="IBKR settings">
                    <i data-lucide="settings" aria-hidden="true"></i>
                </button>
            </div>
        </header>
        <p class="income-load" data-status role="status">Loading investments…</p>
        <button type="button" class="secondary-button income-retry" data-action="retry" hidden>Retry</button>
        <div data-portfolio class="investment-content" hidden>
            <div class="savings-summary-grid investment-cards" data-cards></div>
            <section class="income-panel" data-portfolio-chart><header class="income-section-heading">
                <h3>Portfolio development</h3><select aria-label="Portfolio chart period">${periods}</select></header>
                <p class="income-muted">IBKR valuations only; gaps are not filled.</p>
                ${chartMarkup("Portfolio value")}</section>
            <section class="income-panel"><header class="income-section-heading"><div><h3>Current holdings</h3><span data-holdings-total></span></div><div class="income-actions"><button type="button" class="secondary-button" data-action="transactions">View transactions</button>
                <select aria-label="Sort holdings" data-sort><option value="eur_cents">Market value</option>
                    <option value="unrealized_cents">Profit / loss</option><option value="weight">Portfolio weight</option>
                    <option value="return">Return</option><option value="name">Ticker</option></select></div></header><div data-holdings></div>
                <p class="income-muted">Allocation excludes cash.</p></section>
            <section class="income-panel"><h3>Brokerage cash</h3><div data-cash></div></section>
            <section class="income-panel" data-dividend-chart><header class="income-section-heading"><h3>Dividend analytics</h3>
                <select aria-label="Dividend chart period">${dividendPeriods}</select></header><div data-dividends></div>
                ${chartMarkup("Monthly gross dividends and withholding")}</section>

        </div>
        ${dialogMarkup}
    </div>`;
    const page = host.firstElementChild;
    const q = selector => page.querySelector(selector);
    const charts = mountInvestmentCharts(page);
    const dialog = mountExpenseDialog(q("dialog"), load);
    const reconciliation = mountReconciliation(dialog, { backfill: data => start("/sync", data), back: openSettings });
    let timer;
    let alive = true;
    let state;
    let history;
    let currentJob;
    let mutating = false;
    let advances = 0;
    let recordPage = 1;
    let historyRequest = 0;
    let mainRequest = 0;
    let holdingPlot;
    let filter = "";
    let settingsView;
    let transactionsView;
    let syncNotice = "";
    const isCurrent = () => alive && page.isConnected;
    active = {
        destroy() { alive = false; clearTimeout(timer); charts.destroy(); holdingPlot?.destroy(); },
        render() { if (state?.portfolio) charts.render(); }
    };
    q("dialog").addEventListener("close", () => { holdingPlot?.destroy(); holdingPlot = null; });

    function status(message, retry = false) {
        q("[data-status]").textContent = message;
        q('[data-action="retry"]').hidden = !retry;
    }

    function renderConnection() {
        const connection = state?.connection;
        const jobs = state?.jobs ?? [];
        const latest = currentJob ?? jobs[0];
        const github = state?.provider === "github";
        const attention = connection?.connected && (syncNotice || latest?.status === "failed" || (github && !state?.syncReady));
        const label = !state ? "Checking connection" : !connection?.connected ? "Disconnected" :
            latest?.status === "failed" ? "Sync failed" : attention ? "Needs attention" : running(latest) ? "Syncing" : "Connected";
        const lastSync = lastSyncLabel(connection?.last_success, connection?.sync_zone);
        q("[data-connection-status]").innerHTML = `<span class="investment-status-dot ${!state ? "" :
            !connection?.connected ? "disconnected" : attention || running(latest) ? "attention" : "connected"}"></span>
            <span class="investment-status-label">${label}</span>
            ${lastSync ? `<small class="investment-last-sync">${escape(lastSync)}</small>` : ""}`;
        if (settingsView?.current()) {
            settingsView.body.querySelector("[data-sync-notice]").textContent = syncNotice;
            settingsView.body.querySelector('[data-action="check-sync"]').hidden = !syncNotice;
            const details = settingsView.body.querySelector("[data-ibkr-details]");
            const expanded = [...details.querySelectorAll("details[open]")].map(item => item.firstElementChild.textContent);
            details.innerHTML = connectionDetails(state, jobs, latest, github, { stamp, jobStatus });
            details.querySelectorAll("details").forEach(item => { item.open = expanded.includes(item.firstElementChild.textContent); });
            const sync = settingsView.body.querySelector('[data-action="sync"]');
            if (sync) sync.disabled = Boolean(running(latest) || mutating || (github && !state.syncReady));
            settingsView.body.querySelectorAll("[data-connect] button").forEach(button => {
                button.disabled = Boolean(running(latest) || mutating);
            });
        }
        window.lucide?.createIcons();
    }

    function renderPortfolio() {
        const portfolio = state?.portfolio;
        q("[data-portfolio]").hidden = !portfolio;
        if (!portfolio) return;
        q("[data-cards]").innerHTML = cards(portfolio);
        q("[data-cash]").innerHTML = cashBalances(portfolio);
        q("[data-dividends]").innerHTML = dividends(portfolio.ytd);
        renderHoldings();
        charts.set(portfolio, history, state.coverage);
        window.lucide?.createIcons();
    }

    function renderHoldings() {
        q("[data-holdings-total]").textContent = euro(state.portfolio.holdings_cents);
        const sort = q("[data-sort]").value;
        q("[data-holdings]").innerHTML = holdings(state.portfolio, sort);
    }

    async function readTransactions() {
        const request = ++historyRequest;
        if (!transactionsView?.current()) return;
        const box = q("[data-transactions]");
        q('[data-action="prev"]').disabled = true;
        q('[data-action="next"]').disabled = true;
        box.textContent = "Loading transactions…";
        try {
            const data = await ibkrRequest(`/transactions?page=${recordPage}&${filter}`);
            if (!isCurrent() || request !== historyRequest || !transactionsView?.current()) return;
            box.innerHTML = transactionRows(data.transactions);
            q('[data-action="prev"]').disabled = recordPage <= 1;
            q('[data-action="next"]').disabled = !data.more;
        } catch (error) {
            if (isCurrent() && request === historyRequest && transactionsView?.current()) {
                box.textContent = error.message || "Could not load transactions. Reapply the filters to retry.";
            }
        }
    }

    async function load() {
        const request = ++mainRequest;
        try {
            const data = await ibkrRequest();
            if (!isCurrent() || request !== mainRequest) return;
            const firstLoad = !state;
            state = data;
            currentJob = data.jobs.find(running) ?? data.jobs[0];
            status("");
            if (firstLoad && settingsView?.current()) openSettings();
            else renderConnection();
            if (data.portfolio) {
                const details = await ibkrRequest("/history").catch(() => null);
                if (!isCurrent() || request !== mainRequest) return;
                history = details;
                if (!history) status("Could not load portfolio history.", true);
                renderPortfolio();
            } else renderPortfolio();
            if (running(currentJob)) schedule();
        } catch (error) {
            if (isCurrent() && request === mainRequest) status(error.message || "Could not load investments.", true);
        }
    }

    function schedule() {
        clearTimeout(timer);
        if (!isCurrent() || !running(currentJob)) return;
        const github = currentJob.provider === "github";
        if (advances >= (github ? 30 : 12)) {
            syncNotice = "Synchronization is still processing. Check again to refresh its status.";
            renderConnection();
            return;
        }
        const id = currentJob.id;
        timer = setTimeout(async () => {
            if (!isCurrent()) return;
            advances++;
            try {
                const result = github ? await ibkrRequest(`/sync/${id}`) :
                    await ibkrRequest(`/sync/${id}/advance`, "POST", {});
                if (!isCurrent()) return;
                currentJob = result.job;
                syncNotice = "";
                renderConnection();
                if (running(currentJob)) schedule();
                else {
                    advances = 0;
                    await load();
                    if (settingsView?.current()) openSettings();
                }
            } catch (error) {
                if (isCurrent()) {
                    syncNotice = error.message || "Could not check synchronization.";
                    renderConnection();
                }
            }
        }, github ? 5000 : Math.max(1000, Math.min(20_000, currentJob.due - Date.now() + 100)));
    }

    async function start(path, body) {
        if (mutating || running(currentJob)) throw new Error("Synchronization is already running.");
        mutating = true;
        renderConnection();
        try {
            const result = await ibkrRequest(path, "POST", body);
            if (!isCurrent()) return;
            currentJob = result.job;
            syncNotice = "";
            advances = 0;
            status("");
            schedule();
        } finally {
            mutating = false;
            if (isCurrent()) renderConnection();
        }
    }

    function openSettings() {
        const connection = state?.connection;
        const github = state?.provider === "github";
        const view = dialog.show("IBKR settings", `
            ${!state ? "<p>Connection information is not available yet.</p>" : connection?.connected ? `
                <div class="income-actions">
                    <button class="primary-button" type="button" data-action="sync">Sync now</button>
                </div>${settingsActions(github)}` : connectScreen(connection, { github, ready: state.syncReady })}
            <p class="form-error" data-sync-notice role="status"></p>
            <button type="button" class="secondary-button" data-action="check-sync" hidden>Check synchronization</button>
            <div class="income-actions">
                <button type="button" class="secondary-button" data-action="coverage">Historical coverage</button>
                <button type="button" class="secondary-button" data-action="transfer-review">Review transfers</button>
            </div>
            <p class="form-error" data-settings-error role="alert"></p>
            <div data-ibkr-details></div>`);
        settingsView = view;
        ibkrRequest("/transfer-reviews").then(result => {
            if (view.current()) view.body.querySelector('[data-action="transfer-review"]').textContent =
                `Review transfers (${result.unresolved} awaiting review)`;
        }).catch(() => {});
        if (connection?.connected) bindSettingsActions(view, dialog, connection, {
            github, save: data => ibkrRequest("/settings", "PATCH", data), replace: data => start("/connection", data),
            disconnect: () => ibkrRequest("/connection", "DELETE"), backfill: data => start("/sync", data)
        });
        renderConnection();
    }

    function openTransactions() {
        transactionsView = dialog.show("Transactions", transactionMarkup);
        const portfolio = state.portfolio;
        const select = q('select[name="conid"]');
        const selected = select.value;
        const instruments = history?.instruments ?? portfolio.holdings;
        select.innerHTML = '<option value="">All instruments</option>' +
            instruments.map(item => `<option value="${escape(item.conid)}">${escape(item.symbol || item.conid)} · ${escape(item.name)}</option>`).join("");
        select.value = instruments.some(item => item.conid === selected) ? selected : "";
        filter = "";
        recordPage = 1;
        readTransactions();
    }

    async function openHolding(conid) {
        const item = state.portfolio.holdings.find(row => row.conid === conid);
        if (!item) return;
        holdingPlot?.destroy();
        const { body, current } = dialog.show(item.symbol || item.name,
            `${holdingFacts(item, state.portfolio)}<div data-holding-detail role="status">Loading holding history…</div>`);
        try {
            const detail = await ibkrRequest(`/holdings/${encodeURIComponent(conid)}`);
            if (!current()) return;
            const panel = body.querySelector("[data-holding-detail]");
            panel.removeAttribute("role");
            panel.innerHTML = `<p>Imported dividends (all available dates): ${euro(detail.dividends_cents)}</p>
                ${chartMarkup("Holding valuation history")}<h3>Recent holding transactions</h3>${transactionRows(detail.transactions)}`;
            holdingPlot = holdingChart(panel, detail.history);
        } catch {
            if (current()) body.querySelector("[data-holding-detail]").textContent = "Could not load holding history.";
        }
    }

    page.addEventListener("submit", async event => {
        if (event.target.matches("[data-connect]")) {
            event.preventDefault();
            const form = event.target;
            const input = new FormData(form);
            try {
                await start("/connection", { ...connectionData(input), test:event.submitter?.value === "test" });
                const tokenField = form.elements.namedItem("token");
                if (tokenField instanceof HTMLInputElement) tokenField.value = "";
                form.querySelector("[role=alert]").textContent = "";
            } catch (error) {
                form.querySelector("[role=alert]").textContent = error.message;
            }
        } else if (event.target.matches(".investment-filters")) {
            event.preventDefault();
            filter = new URLSearchParams(new FormData(event.target)).toString();
            recordPage = 1;
            readTransactions();
        }
    });
    page.addEventListener("click", async event => {
        const holding = event.target.closest("[data-holding]");
        if (holding) { openHolding(holding.dataset.holding); return; }
        const action = event.target.closest("[data-action]")?.dataset.action;
        try {
            if (action === "sync") await start("/sync", {});
            else if (action === "check-sync") { syncNotice = ""; advances = 0; await load(); }
            else if (action === "retry") { advances = 0; await load(); }
            else if (action === "settings") openSettings();
            else if (action === "transactions") openTransactions();
            else if (action === "coverage") await reconciliation.coverage();
            else if (action === "transfer-review") await reconciliation.transfers();
            else if (action === "performance") dialog.show("Performance details", `${profitBreakdown(state.portfolio, history?.activity ?? [])}
                <div class="income-actions">
                    <button class="secondary-button" type="button" data-action="coverage">Check historical coverage</button>
                    <button class="secondary-button" type="button" data-action="transfer-review">Review transfers</button>
                </div>`);
            else if (action === "prev" || action === "next") {
                recordPage = Math.max(1, recordPage + (action === "next" ? 1 : -1));
                readTransactions();
            }
        } catch (error) {
            if (settingsView?.current()) settingsView.body.querySelector("[data-settings-error]").textContent = error.message;
            else if (isCurrent()) status(error.message, true);
        }
    });
    q("[data-sort]").addEventListener("change", renderHoldings);
    load();
}
