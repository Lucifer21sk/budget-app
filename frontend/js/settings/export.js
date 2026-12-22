import { settingsRequest } from "../api.js";
import { escapeHTML } from "../shared/format.js";
import { openDialog } from "./dialog.js";

const labels = { income: "Income", expenses: "Expenses", savings: "Savings", investments: "Investments" };

async function download(query) {
    const response = await fetch(`/api/settings/export?${query}`, { credentials: "same-origin" });
    if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error ?? "Could not download the export.");
    }
    const filename = /filename="([\w.-]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
    if (!filename) throw new Error("The server did not provide a download.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportDialog() {
    const dialog = openDialog("Export financial data", `<form class="income-form">
        <fieldset><legend>Sections</legend><div class="settings-export-sections">
            <label class="settings-check"><input type="checkbox" name="all" checked> All financial data</label>
            ${Object.entries(labels).map(([key, label]) => `<label class="settings-check">
                <input type="checkbox" name="section" value="${key}" checked> ${label}</label>`).join("")}
        </div></fieldset>
        <div class="settings-fields"><label>Date range<select name="range">
            <option value="all">All time</option><option value="current">Current year</option>
            <option value="previous">Previous year</option><option value="custom">Custom date range</option>
        </select></label><label>Format<select name="format"><option>JSON</option><option>CSV</option></select></label></div>
        <div class="settings-fields" data-custom hidden>
            <label>From<input type="date" name="from" disabled></label>
            <label>Through<input type="date" name="to" disabled></label>
        </div>
        <p class="settings-muted">Ranges filter transaction, scheduled allocation and observation dates.
            Categories, schedules and current savings balances are included regardless of range.
            This export is for analysis and portability, not a restorable backup.</p>
        <div data-export-files></div>
        <p class="settings-message" role="status"></p>
        <div class="settings-actions"><button class="secondary-button" type="button" data-close>Close</button>
            <button type="submit" class="primary-button">Download JSON</button></div>
    </form>`);
    const form = dialog.querySelector("form");
    const status = form.querySelector("[role=status]");
    const files = form.querySelector("[data-export-files]");
    const submit = form.querySelector("[type=submit]");
    let catalog;
    let busy = false;

    function update() {
        const custom = form.elements.range.value === "custom";
        form.querySelector("[data-custom]").hidden = !custom;
        for (const field of [form.elements.from, form.elements.to]) {
            field.disabled = !custom;
            field.required = custom;
        }
        const csv = form.elements.format.value === "CSV";
        submit.hidden = csv;
        files.hidden = !csv;
        const selected = new FormData(form).getAll("section");
        files.innerHTML = csv && catalog ? selected.map(group => `<section class="settings-export-files">
            <strong>${labels[group]}</strong>${Object.entries(catalog[group] ?? {}).map(([key, title]) =>
                `<button type="button" class="secondary-button" data-section="${escapeHTML(group)}" data-table="${escapeHTML(key)}">
                    ${escapeHTML(title)} CSV</button>`).join("")}</section>`).join("") : "";
    }

    async function run(button, group, table) {
        if (busy || !form.reportValidity()) return;
        const fields = new FormData(form);
        const groups = group ? [group] : fields.getAll("section");
        if (!groups.length) { status.textContent = "Select at least one section."; return; }
        if (fields.get("range") === "custom" && fields.get("from") > fields.get("to")) {
            status.textContent = "The end date must be on or after the start date.";
            return;
        }
        const query = new URLSearchParams({ sections: groups.join(","), range: fields.get("range"), format: table ? "csv" : "json" });
        if (table) query.set("table", table);
        if (fields.has("from")) {
            query.set("from", fields.get("from"));
            query.set("to", fields.get("to"));
        }
        button.disabled = true;
        busy = true;
        status.textContent = "Preparing download…";
        try {
            await download(query);
            status.textContent = "Download ready.";
        } catch (error) {
            status.textContent = error.message;
        } finally {
            busy = false;
            button.disabled = false;
        }
    }

    form.addEventListener("change", event => {
        if (event.target.name === "all") {
            for (const input of form.elements.section) input.checked = event.target.checked;
        } else if (event.target.name === "section") {
            form.elements.all.checked = [...form.elements.section].every(input => input.checked);
        }
        update();
    });
    form.addEventListener("submit", event => {
        event.preventDefault();
        if (!submit.hidden) run(submit);
    });
    files.addEventListener("click", event => {
        const button = event.target.closest("[data-table]");
        if (button) run(button, button.dataset.section, button.dataset.table);
    });
    settingsRequest("/export/catalog").then(result => {
        catalog = result;
        if (dialog.open) update();
    }).catch(() => {
        if (dialog.open) status.textContent = "Could not load CSV record types. Reopen this dialog to retry.";
    });
    update();
    return dialog;
}
