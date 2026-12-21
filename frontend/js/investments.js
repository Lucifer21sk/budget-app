import { ibkrRequest } from "./api.js";
import { localDateKey } from "./month-navigation.js";
import { dateLabel, escapeHTML as escape } from "./shared/format.js";
import { dialogMarkup, mountExpenseDialog } from "./expenses/dialog.js";
import { holdingChart, mountInvestmentCharts } from "./investments/charts.js";
import { connectionData, connectScreen, showSettings } from "./investments/settings.js";
import { cards, cashBalances, dividends, empty, euro, holdingFacts, holdings, profitBreakdown, transactionRows } from "./investments/views.js";

let active;
export function destroyInvestmentsPage() { active?.destroy(); active = null; }
export function refreshInvestmentsTheme() { active?.render(); }

const periods = '<option value="6">Last 6 months</option><option value="12" selected>Last 12 months</option><option value="all">All available history</option>';
const chartMarkup = label => `<div class="income-chart-frame" hidden><canvas role="img" aria-label="${label}"></canvas></div><p role="status" class="income-empty"></p>`;
const groups = {
    "deposit,withdrawal": "Deposits and withdrawals", "buy,sell": "Buys and sells", dividend: "Dividends",
    reinvestment: "Dividend reinvestment", "tax,commission,fee": "Fees and taxes", conversion: "Currency conversions",
    corporate: "Corporate actions", "internal,transfer_unclassified,other": "Other brokerage activity"
};
const running = job => job && ["queued","waiting"].includes(job.status);
const jobStatus = job => running(job) && job.phase ? job.phase : job.status;
const stamp = value => value ? new Date(typeof value === "number" || value.includes("T")
    ? value : value.replace(" ", "T") + "Z").toLocaleString() : "—";

export function renderInvestmentsPage(host) {
    destroyInvestmentsPage();
    host.innerHTML = `<div class="investments-page income-page">
        <header class="savings-page-header investment-header">
            <h2>Investments</h2><div class="income-actions">
                <button type="button" class="secondary-button" data-action="settings" hidden>Connection settings</button>
                <button type="button" class="primary-button" data-action="sync" hidden><i data-lucide="refresh-cw"></i> Sync now</button>
            </div>
        </header>
        <p class="income-load" data-status role="status">Loading investments…</p>
        <button type="button" class="secondary-button income-retry" data-action="retry" hidden>Retry</button>
        <section class="income-panel" data-connection hidden></section>
        <section class="income-panel investment-setup" data-setup hidden></section>
        <div data-portfolio class="investment-content" hidden>
            <div class="savings-summary-grid investment-cards" data-cards></div>
            <section class="income-panel" data-portfolio-chart><header class="income-section-heading">
                <h3>Portfolio development</h3><select aria-label="Portfolio chart period">${periods}</select></header>
                <p class="income-muted">Observed IBKR valuation dates only. Consecutive points are joined for readability.</p>
                ${chartMarkup("Portfolio value and imported net contributions")}</section>
            <section class="income-panel"><h3>Profit and loss</h3><div data-profit></div></section>
            <section class="income-panel" data-allocation-chart><h3>Portfolio allocation</h3>
                <p class="income-muted">Positive reported holdings and cash only; weights use the displayed allocation total.</p>
                <div class="investment-allocation">${chartMarkup("Allocation by holding")}<ul class="investment-legend"></ul></div></section>
            <section class="income-panel"><header class="income-section-heading"><h3>Current holdings</h3>
                <select aria-label="Sort holdings" data-sort><option value="eur_cents">Market value</option>
                    <option value="unrealized_cents">Profit / loss</option><option value="weight">Portfolio weight</option>
                    <option value="name">Name</option></select></header><div data-holdings></div></section>
            <section class="income-panel"><h3>Brokerage cash</h3><div data-cash></div></section>
            <section class="income-panel" data-dividend-chart><header class="income-section-heading"><h3>Dividend analytics</h3>
                <select aria-label="Dividend chart period">${periods}</select></header><div data-dividends></div>
                ${chartMarkup("Monthly gross dividends and withholding")}</section>
            <section class="income-panel"><h3>Transaction history</h3><form class="investment-filters">
                <label>Transaction type<select name="types"><option value="">All transactions</option>
                    ${Object.entries(groups).map(([key,title]) => `<option value="${key}">${title}</option>`).join("")}</select></label>
                <label>Instrument<select name="conid"><option value="">All instruments</option></select></label>
                <label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label>
                <button type="submit" class="secondary-button">Apply filters</button>
            </form><div data-transactions></div>
            <div class="income-actions">
                <button type="button" class="secondary-button" data-action="prev" disabled>Previous</button>
                <button type="button" class="secondary-button" data-action="next" disabled>Next</button>
            </div></section>
        </div>
        ${dialogMarkup}
    </div>`;
    const page = host.firstElementChild;
    const q = selector => page.querySelector(selector);
    const charts = mountInvestmentCharts(page);
    const dialog = mountExpenseDialog(q("dialog"), load);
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
        const box = q("[data-connection]");
        box.hidden = !connection && !latest;
        q('[data-action="settings"]').hidden = !connection?.connected;
        const sync = q('[data-action="sync"]');
        sync.hidden = !connection?.connected;
        const github = state?.provider === "github";
        sync.disabled = running(latest) || mutating || (github && !state.syncReady);
        sync.setAttribute("aria-busy", String(Boolean(running(latest))));
        const expiry = connection?.token_expires ? dateLabel(connection.token_expires) : "Not provided by IBKR";
        const coverage = state?.coverage ?? [];
        const latestReport = latest?.report_date ?? jobs.find(job => job.report_date)?.report_date;
        box.innerHTML = `<header class="income-section-heading"><h3>${connection?.connected ? "Interactive Brokers connected" : "Interactive Brokers not connected"}</h3>
            ${latest ? `<span>${escape(jobStatus(latest))}</span>` : ""}</header>
            <dl class="investment-facts">
              <div><dt>Provider</dt><dd>${github ? "GitHub Actions" : "Direct Flex"}</dd></div>
              <div><dt>Last successful import</dt><dd>${escape(stamp(connection?.last_success))}</dd></div>
              <div><dt>Latest valuation</dt><dd>${state?.portfolio?.valuation_date ? dateLabel(state.portfolio.valuation_date) : "—"}</dd></div>
              <div><dt>Latest report</dt><dd>${latestReport ? dateLabel(latestReport) : "—"}</dd></div>
              ${latest?.effective_from ? `<div><dt>IBKR request range</dt><dd>${dateLabel(latest.effective_from)}–${dateLabel(latest.effective_to)}</dd></div>` : ""}
              <div><dt>Automatic sync</dt><dd>${connection?.connected && connection.auto_sync ? "On" : "Off"}</dd></div>
              ${connection?.connected && connection.auto_sync ? `<div><dt>Next expected sync</dt><dd>${escape(stamp(connection.next_sync))}</dd></div>` : ""}
              <div><dt>Token expiry</dt><dd>${expiry}</dd></div>
            </dl>
            ${latest?.error ? `<p class="form-error">${escape(latest.error)}</p>` : ""}
            ${coverage.length ? `<details><summary>Imported periods and coverage</summary>
                <p class="income-muted">Imported ranges do not prove complete account history. Review gaps and unclassified records before using totals.</p>
                <ul>${coverage.map(range => `<li>${dateLabel(range.from_date)}–${dateLabel(range.to_date)} · ${range.warnings} incomplete or unclassified records</li>`).join("")}</ul></details>` : ""}
            ${jobs.length ? `<details><summary>Synchronization history</summary><ul>${jobs.map(job => `<li>
                ${escape(job.kind)} · ${escape(jobStatus(job))} · ${escape(job.trigger_source ?? "manual")} · ${escape(stamp(job.started_at))}–${escape(stamp(job.completed_at))} ·
                ${job.imported} imported, ${job.updated} updated, ${job.duplicates} duplicates
                ${job.report_date ? ` · Report ${dateLabel(job.report_date)}` : ""}
                ${job.requested_from ? ` · Selected ${dateLabel(job.requested_from)}–${dateLabel(job.requested_to)}` : ""}
                ${job.effective_from ? ` · IBKR range ${dateLabel(job.effective_from)}–${dateLabel(job.effective_to)}` : ""}
                ${job.imported_from ? ` · Returned ${dateLabel(job.imported_from)}–${dateLabel(job.imported_to)}` : ""}
                ${job.imported_from && (job.imported_from > job.requested_from || job.imported_to < job.requested_to)
                    ? " · IBKR returned only part of the selected range" : ""}
                ${/^[1-9]\d{0,19}$/.test(job.workflow_run ?? "") ? ` · <a href="https://github.com/Lucifer21sk/budget-app/actions/runs/${job.workflow_run}" target="_blank" rel="noopener noreferrer">Workflow run</a>` : ""}
                ${job.error ? ` · ${escape(job.error)}` : ""}</li>`).join("")}</ul></details>` : ""}`;
        const setup = q("[data-setup]");
        setup.hidden = Boolean(connection?.connected);
        if (!setup.hidden && !setup.firstElementChild) setup.innerHTML = connectScreen(connection, { github, ready: state?.syncReady });
        setup.querySelectorAll("button").forEach(button => { button.disabled = Boolean(running(latest)) || mutating; });
        window.lucide?.createIcons();
    }

    function renderPortfolio() {
        const portfolio = state?.portfolio;
        q("[data-portfolio]").hidden = !portfolio;
        if (!portfolio) return;
        const activity = history?.activity ?? [];
        q("[data-cards]").innerHTML = cards(portfolio);
        q("[data-profit]").innerHTML = profitBreakdown(portfolio, activity);
        q("[data-cash]").innerHTML = cashBalances(portfolio);
        q("[data-dividends]").innerHTML = dividends(activity, localDateKey());
        renderHoldings();
        charts.set(portfolio, history);
        const select = q('select[name="conid"]');
        const selected = select.value;
        const instruments = history?.instruments ?? portfolio.holdings;
        select.innerHTML = '<option value="">All instruments</option>' +
            instruments.map(item => `<option value="${escape(item.conid)}">${escape(item.symbol || item.conid)} · ${escape(item.name)}</option>`).join("");
        select.value = instruments.some(item => item.conid === selected) ? selected : "";
        window.lucide?.createIcons();
    }

    function renderHoldings() {
        const sort = q("[data-sort]").value;
        q("[data-holdings]").innerHTML = holdings(state.portfolio, sort === "weight" ? "eur_cents" : sort);
    }

    async function readTransactions() {
        const request = ++historyRequest;
        const box = q("[data-transactions]");
        q('[data-action="prev"]').disabled = true;
        q('[data-action="next"]').disabled = true;
        box.textContent = "Loading transactions…";
        try {
            const data = await ibkrRequest(`/transactions?page=${recordPage}&${filter}`);
            if (!isCurrent() || request !== historyRequest) return;
            box.innerHTML = transactionRows(data.transactions);
            q('[data-action="prev"]').disabled = recordPage <= 1;
            q('[data-action="next"]').disabled = !data.more;
        } catch (error) {
            if (isCurrent() && request === historyRequest) {
                box.textContent = error.message || "Could not load transactions. Reapply the filters to retry.";
            }
        }
    }

    async function load() {
        const request = ++mainRequest;
        try {
            const data = await ibkrRequest();
            if (!isCurrent() || request !== mainRequest) return;
            state = data;
            currentJob = data.jobs.find(running) ?? data.jobs[0];
            status("");
            renderConnection();
            if (data.portfolio) {
                const results = await Promise.allSettled([ibkrRequest("/history"), readTransactions()]);
                if (!isCurrent() || request !== mainRequest) return;
                history = results[0].status === "fulfilled" ? results[0].value : null;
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
            status(github ? "GitHub Actions is still processing the job. Use Retry to check again." :
                "Synchronization is queued. The scheduled Worker can resume it, or use Retry to check again.", true);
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
                renderConnection();
                if (running(currentJob)) schedule();
                else {
                    advances = 0;
                    await load();
                }
            } catch (error) {
                if (isCurrent()) status(error.message || "Could not check synchronization.", true);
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
            advances = 0;
            status("");
            schedule();
        } finally {
            mutating = false;
            if (isCurrent()) renderConnection();
        }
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
            panel.innerHTML = `<p>Imported dividends: ${euro(detail.dividends_cents)} · Reported realized: ${euro(detail.realized_cents)}</p>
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
            else if (action === "retry") { advances = 0; await load(); }
            else if (action === "settings") showSettings(dialog, state.connection, {
                github: state.provider === "github",
                save: data => ibkrRequest("/settings", "PATCH", data), replace: data => start("/connection", data),
                disconnect: () => ibkrRequest("/connection", "DELETE"), backfill: data => start("/sync", data)
            });
            else if (action === "prev" || action === "next") {
                recordPage = Math.max(1, recordPage + (action === "next" ? 1 : -1));
                readTransactions();
            }
        } catch (error) { if (isCurrent()) status(error.message, true); }
    });
    q("[data-sort]").addEventListener("change", renderHoldings);
    load();
}
