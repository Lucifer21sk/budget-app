import { dateLabel } from "../shared/format.js";
import { localDateKey } from "../month-navigation.js";
import { escapeHTML as escape } from "../shared/format.js";

export function connectionFields(connection = null, { token = false, lockQuery = false, github = false } = {}) {
    const zone = connection?.sync_zone ?? (github ? "Europe/Berlin" : Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC");
    return `
        ${token ? `<label>Flex Web Service token
            <input name="token" type="password" inputmode="numeric" autocomplete="off" maxlength="48" required></label>` : ""}
        <div class="income-fields">
            ${github ? "" : `<label>Valuation query ID <input name="queryId" inputmode="numeric" pattern="[0-9]{1,20}"
                value="${escape(connection?.query_id)}" ${lockQuery ? "readonly" : "required"}></label>
            <label>Historical query ID (optional)<input name="historyQueryId" inputmode="numeric" pattern="[0-9]{1,20}"
                value="${escape(connection?.history_query_id)}"></label>`}
            <label>Budget tracking start <input name="trackingStart" type="date" required
                value="${escape(connection?.tracking_start ?? localDateKey())}"></label>
            <label>Token expiry (optional)<input name="expires" type="date" value="${escape(connection?.token_expires)}"></label>
            <label>Preferred sync hour (0–23)<input name="hour" type="number" min="0" max="23" required
                value="${connection?.sync_hour ?? (github ? 8 : 12)}"></label>
            <label>Time zone <input name="timezone" value="${escape(zone)}" maxlength="80" required></label>
        </div>
        <label class="income-checkbox"><input type="checkbox" name="autoSync" ${(connection?.auto_sync ?? github) ? "checked" : ""}> Sync automatically each day</label>
    `;
}

export function connectionData(data) {
    return {
        ...(data.has("queryId") ? { queryId: data.get("queryId"), historyQueryId: data.get("historyQueryId") || null } : {}),
        trackingStart: data.get("trackingStart"), expires: data.get("expires") || null,
        hour: Number(data.get("hour")), timezone: data.get("timezone").trim(), autoSync: data.has("autoSync"),
        ...(data.has("token") ? { token: data.get("token").trim() } : {})
    };
}

export function connectScreen(connection, { github = false, ready = false } = {}) {
    if (github) return `
        <h3>Connect Interactive Brokers</h3>
        <p>GitHub Actions fetches your Flex reports using repository secrets. Enter no IBKR credentials here.</p>
        ${ready ? `<form class="income-form" data-connect>
            ${connectionFields(connection, { github })}
            <p class="form-error" role="alert"></p>
            <div class="income-actions"><button class="primary-button" type="submit" value="connect">Connect and import</button></div>
        </form>` : `<p>GitHub synchronization is not configured for this account.</p>`}`;
    return `
        <h3>Connect Interactive Brokers</h3>
        <p>In Client Portal, open Performance &amp; Reports → Flex Queries. Enable Flex Web Service and create an XML Activity Flex Query.
            Do not use your IBKR username or password.</p>
        <p><a href="https://www.ibkrguides.com/clientportal/performanceandstatements/activityflex.htm" target="_blank" rel="noopener noreferrer">IBKR query setup</a>
            · <a href="https://www.interactivebrokers.com/docs/web-api/flex-web-service/client-portal-configuration/enable-and-create-access-token" target="_blank" rel="noopener noreferrer">Enable and create a token</a></p>
        <details><summary>Required query sections</summary>
            <p>Choose one account, XML, and Last 30 Calendar Days. Include Account Information (base currency), NAV in Base by report date,
                Open Positions at Summary level, Cash Report by currency, Trades at Executions level, and Cash Transactions with all types.
                Include all fields in these sections. For backfill, use the same sections with Last 365 Calendar Days.</p>
        </details>
        <form class="income-form" data-connect>
            ${connectionFields(connection, { token:true })}
            <p class="form-error" role="alert"></p>
            <div class="income-actions">
                <button class="secondary-button" type="submit" value="test">Test connection</button>
                <button class="primary-button" type="submit" value="connect">Connect account</button>
            </div>
        </form>`;
}

export function settingsActions(github) {
    return `
        <div class="income-actions">
            <button type="button" class="secondary-button" data-settings="edit">Edit settings</button>
            ${github ? "" : '<button type="button" class="secondary-button" data-settings="replace">Replace token or valuation query</button>'}
            <button type="button" class="secondary-button" data-settings="history">Backfill history</button>
            <button type="button" class="delete-confirm-button" data-settings="disconnect">Disconnect</button>
        </div>`;
}

export function bindSettingsActions(view, dialog, connection, { save, replace, disconnect, backfill, github = false }) {
    view.body.querySelector('[data-settings="edit"]').onclick = () => dialog.form("Synchronization settings",
        connectionFields(connection, { lockQuery:true, github }), "Save settings", data => save(connectionData(data)),
        { before: '<p class="income-muted">Budget tracking start affects the personal budget, not investment returns.</p>' });
    if (!github) view.body.querySelector('[data-settings="replace"]').onclick = () => dialog.form("Replace Flex credentials",
        connectionFields(connection, { token:true }), "Validate and replace", data => replace(connectionData(data)));
    view.body.querySelector('[data-settings="history"]').onclick = () => dialog.form("Backfill IBKR history",
        `<p class="income-muted">Request up to 365 days. Leave both dates blank to use the Historical query’s configured range.</p>
        ${github ? '<p class="income-muted">Weekend boundaries expand to weekdays to include weekend activity. The job shows the selected and adjusted ranges; coverage only shows imported report dates.</p>' : ''}
        <div class="income-fields"><label>From <input type="date" name="from"></label>
        <label>To <input type="date" name="to" max="${localDateKey()}"></label></div>`,
        "Queue historical import", data => backfill({ history:true, from:data.get("from"), to:data.get("to") }));
    view.body.querySelector('[data-settings="disconnect"]').onclick = () => dialog.confirm("Disconnect Interactive Brokers?",
        github ? "This stops GitHub synchronization. Imported records and your GitHub secrets are retained." :
            "This removes the stored token and stops synchronization. Imported data and historical budget entries are retained.",
        "Disconnect", disconnect);
}

export function connectionDetails(state, jobs, latest, github, { stamp, jobStatus }) {
    const connection = state?.connection;
        const expiry = connection?.token_expires ? dateLabel(connection.token_expires) : "Not provided by IBKR";
        const coverage = state?.coverage ?? [];
        const latestReport = latest?.report_date ?? jobs.find(job => job.report_date)?.report_date;
        return `<header class="income-section-heading"><h3>${connection?.connected ? "Interactive Brokers connected" : "Interactive Brokers not connected"}</h3>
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
}
