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

export function showSettings(dialog, connection, { save, replace, disconnect, backfill, github = false }) {
    const view = dialog.show("IBKR settings", `
        <p class="income-muted">Changing the budget tracking date changes historical personal budgets.
            It does not change imported transactions or portfolio valuations.</p>
        <div class="income-actions">
            <button type="button" class="secondary-button" data-settings="edit">Edit settings</button>
            ${github ? "" : '<button type="button" class="secondary-button" data-settings="replace">Replace token or valuation query</button>'}
            <button type="button" class="secondary-button" data-settings="history">Backfill history</button>
            <button type="button" class="delete-confirm-button" data-settings="disconnect">Disconnect</button>
        </div>`);
    view.body.querySelector('[data-settings="edit"]').onclick = () => dialog.form("Synchronization settings",
        connectionFields(connection, { lockQuery:true, github }), "Save settings", data => save(connectionData(data)));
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
