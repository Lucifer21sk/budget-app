import { getAppConfig, settingsRequest } from "./api.js";
import { dateLabel, timestampDateKey } from "./shared/format.js";
import { updateSidebarProfile, initials } from "./auth.js";
import { loadPreferences, observePreferences, updatePreferences } from "./settings/preferences.js";
import { changePassword, mountSessions } from "./settings/security.js";
import { exportDialog } from "./settings/export.js";
import { formActions, handleForm, openDialog } from "./settings/dialog.js";

const card = (name, icon, content) => `<section class="income-panel">
    <header class="settings-card-heading"><span class="summary-card-icon blue"><i data-lucide="${icon}" aria-hidden="true"></i></span>
    <h2>${name}</h2></header>${content}</section>`;

let cleanup;

export function destroySettings() {
    cleanup?.();
    cleanup = null;
}

export function renderSettings(host) {
    destroySettings();
    host.innerHTML = `<section class="settings-page"><h1>Settings</h1><div class="settings-grid">
        ${card("Profile", "user", `<div class="settings-profile">
            <span class="user-avatar" data-initials aria-hidden="true"></span>
            <div><strong data-name>Loading profile…</strong><p data-email></p><p class="settings-muted" data-created></p></div></div>
            <button class="secondary-button" type="button" data-edit disabled>Edit display name</button>`)}
        ${card("Appearance", "palette", `<fieldset class="settings-prefs" disabled>
            <legend>Theme</legend><div class="settings-segments">
            ${[["light","sun","Light"],["dark","moon","Dark"],["system","monitor","System"]].map(([value, icon, label]) =>
                `<label><input type="radio" name="theme" value="${value}"><span><i data-lucide="${icon}" aria-hidden="true"></i>${label}</span></label>`
            ).join("")}</div></fieldset><p class="settings-message" data-theme-status role="status"></p>`)}
        ${card("Financial preferences", "wallet", `<dl class="settings-values">
            <div><dt>Reporting currency</dt><dd>EUR (€)</dd></div><div><dt>Financial timezone</dt><dd>Europe/Berlin</dd></div></dl>
            <p class="settings-muted">The accounting calendar and IBKR sync timezone are unchanged.</p>
            <fieldset class="settings-prefs settings-fields" disabled>
                <label>Date format<select name="date_format">
                    <option>DD.MM.YYYY</option><option>DD/MM/YYYY</option><option>YYYY-MM-DD</option><option>MM/DD/YYYY</option>
                </select></label>
                <label>Default chart period<select name="chart_period">
                    <option value="3">3 months</option><option value="6">6 months</option><option value="12">12 months</option>
                    <option value="all">All available history</option>
                </select></label>
            </fieldset><p class="settings-message" data-finance-status role="status"></p>`)}
        ${card("Security", "shield", `<button class="secondary-button" type="button" data-password>Change password</button>
            <div class="settings-session-header"><h3>Active sessions</h3></div>
            <ul class="settings-sessions" data-sessions></ul><p class="settings-message" role="status" data-session-status></p>
            <button class="secondary-button" type="button" data-other-sessions disabled>Sign out other devices</button>`)}
        ${card("Data management", "database", `<button class="secondary-button" type="button" data-export>Export financial data</button>`)}
        ${card("Application information", "info", `<dl class="settings-values">
            <div><dt>Application</dt><dd>Budget App</dd></div><div><dt>Version</dt><dd data-version>—</dd></div></dl>`)}
    </div><p data-page-status class="settings-message" role="status"></p>
    <button class="secondary-button" type="button" data-retry hidden>Retry settings</button></section>`;
    const page = host.firstElementChild;
    const q = selector => page.querySelector(selector);
    let account;
    let disposed = false;
    let dialog;
    let saving = false;
    let prefs;
    const sessions = mountSessions(page);
    const status = q("[data-page-status]");
    const retry = q("[data-retry]");

    function showAccount() {
        if (!account) return;
        q("[data-name]").textContent = account.name;
        q("[data-email]").textContent = account.email;
        q("[data-initials]").textContent = initials(account.name);
        q("[data-created]").textContent = account.createdAt ? `Member since ${dateLabel(timestampDateKey(account.createdAt))}` : "";
    }

    function syncControls(values) {
        prefs = values;
        for (const input of page.querySelectorAll('input[name="theme"]')) input.checked = input.value === values.theme;
        q("[name=date_format]").value = values.date_format;
        q("[name=chart_period]").value = values.chart_period;
        showAccount();
    }
    const unobserve = observePreferences(syncControls);

    function enable(enabled) {
        for (const fieldset of page.querySelectorAll(".settings-prefs")) fieldset.disabled = !enabled;
    }

    async function load() {
        retry.hidden = true;
        status.textContent = "Loading settings…";
        try {
            const result = await loadPreferences();
            if (disposed) return;
            account = result.user;
            showAccount();
            q("[data-edit]").disabled = false;
            enable(true);
            status.textContent = "";
        } catch {
            if (disposed) return;
            status.textContent = "Could not load settings.";
            retry.hidden = false;
        }
    }
    getAppConfig().then(config => {
        if (!disposed) q("[data-version]").textContent = config.version ?? "Not available";
    }).catch(() => {});

    page.addEventListener("change", async event => {
        const { name, value } = event.target;
        if (!["theme", "date_format", "chart_period"].includes(name) || saving) return;
        const message = q(name === "theme" ? "[data-theme-status]" : "[data-finance-status]");
        enable(false);
        saving = true;
        message.textContent = "Saving…";
        try {
            await updatePreferences({ [name]: value });
            message.textContent = "Saved.";
            if (name === "date_format") sessions.load();
        } catch (error) {
            syncControls(prefs);
            message.textContent = error.message;
        } finally {
            saving = false;
            enable(true);
        }
    });
    q("[data-edit]").addEventListener("click", () => {
        const current = openDialog("Edit display name", `<form class="income-form">
            <label>Display name<input name="name" autocomplete="name" maxlength="100" required></label>
            ${formActions()}</form>`);
        dialog = current;
        const form = current.querySelector("form");
        form.elements.name.value = account.name;
        handleForm(form, async fields => {
            const { name } = await settingsRequest("/profile", "PATCH", { name: fields.get("name") });
            account = { ...account, name };
            if (disposed) return;
            updateSidebarProfile(account);
            showAccount();
            if (current.open) current.close();
            status.textContent = "Display name updated.";
        });
    });
    q("[data-password]").addEventListener("click", () => {
        dialog = changePassword(() => {
            if (disposed) return;
            status.textContent = "Password changed.";
            sessions.load();
        });
    });
    q("[data-export]").addEventListener("click", () => { dialog = exportDialog(); });
    retry.addEventListener("click", load);
    load();
    cleanup = () => {
        disposed = true;
        unobserve();
        sessions.destroy();
        if (dialog?.open) dialog.close();
    };
    window.lucide?.createIcons();
}
