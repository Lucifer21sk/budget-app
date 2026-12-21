import { localDateKey, monthLabel } from "../month-navigation.js";
import {
    categories, dateLabel, escapeHTML, frequencies, money, scheduleLabel
} from "./model.js";

function options(values, selected) {
    return Object.entries(values).map(([value, label]) =>
        `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`).join("");
}

function categoryField(selected) {
    const labels = Object.fromEntries(Object.entries(categories).map(([key, value]) => [key, value.label]));
    return `<label>Category<select name="category">${options(labels, selected)}</select></label>`;
}

function notesField(notes) {
    return `<label>Notes (optional)<textarea name="notes" maxlength="1000" rows="2">${escapeHTML(notes)}</textarea></label>`;
}

function amountField(label, amount, currency = "EUR") {
    return `<label>${label} (${escapeHTML(currency)})
        <input type="number" name="amount" inputmode="decimal" min="0.01"
            max="90071992547409" step="0.01" value="${amount == null ? "" : (amount / 100).toFixed(2)}" required>
    </label>`;
}

function amountCents(value) {
    const [whole, fraction = ""] = String(value).split(".");
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!/^\d+(\.\d{1,2})?$/.test(String(value)) || !Number.isSafeInteger(cents) || cents < 1) {
        throw new Error("Enter a positive amount with up to two decimal places.");
    }
    return cents;
}

function dateField(label, name, value, required = true) {
    return `<label>${label}<input type="date" name="${name}" value="${escapeHTML(value)}"
        min="0001-01-01" max="9999-12-31" ${required ? "required" : ""}></label>`;
}

function nameField(value) {
    return `<label>Income name<input type="text" name="name" maxlength="100" value="${escapeHTML(value)}" required></label>`;
}

export function mountIncomeDialog(dialog, onSaved) {
    const title = dialog.querySelector("h2");
    const body = dialog.querySelector(".income-dialog-body");
    const close = dialog.querySelector("[data-close]");
    let busy = false;
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => {
        if (busy) event.preventDefault();
    });

    function show(heading, markup) {
        title.textContent = heading;
        body.innerHTML = markup;
        if (!dialog.open) dialog.showModal();
        window.lucide?.createIcons();
    }

    function form(heading, markup, action, save, { tabs = "", danger = false } = {}) {
        show(heading, `${tabs}<form class="income-form">
            ${markup}
            <p class="form-error" role="alert"></p>
            <div class="income-actions">
                <button type="button" class="secondary-button" data-cancel>Cancel</button>
                <button class="${danger ? "delete-confirm-button" : "primary-button"}" type="submit">${action}</button>
            </div>
        </form>`);
        const element = body.querySelector("form");
        const cancel = element.querySelector("[data-cancel]");
        const submit = element.querySelector("[type=submit]");
        cancel.addEventListener("click", () => dialog.close());
        element.addEventListener("submit", async event => {
            event.preventDefault();
            if (busy) return;
            busy = true;
            const error = element.querySelector("[role=alert]");
            error.textContent = "";
            const inputs = new FormData(element);
            close.disabled = cancel.disabled = submit.disabled = true;
            const modeButtons = [...body.querySelectorAll("[data-mode]")];
            modeButtons.forEach(button => { button.disabled = true; });
            try {
                await save(inputs);
                dialog.close();
                await onSaved();
            } catch (failure) {
                error.textContent = failure.message || "Could not save your changes.";
            } finally {
                busy = false;
                close.disabled = cancel.disabled = submit.disabled = false;
                modeButtons.forEach(button => { button.disabled = false; });
            }
        });
        return element;
    }

    function tabsMarkup(mode) {
        return `<div class="income-modes" role="group" aria-label="Income type">
            <button type="button" data-mode="source" aria-pressed="${mode === "source"}">Recurring income</button>
            <button type="button" data-mode="transaction" aria-pressed="${mode === "transaction"}">One-time income</button>
        </div>`;
    }

    function sourceForm(source, month, save, tabs = "") {
        const start = source?.start_date ?? defaultDate(month);
        const selectedDay = source?.monthly_day ?? Number(start.slice(8));
        const dayOptions = Array.from({ length: 31 }, (_, index) => {
            const day = index + 1;
            return `<option value="${day}" ${day === selectedDay ? "selected" : ""}>Day ${day}</option>`;
        }).join("");
        const element = form(source ? "Edit recurring income" : "Add income", `
            ${nameField(source?.name)}
            <div class="income-fields">
                ${categoryField(source?.category ?? "salary")}
                ${amountField("Expected net amount", source?.amount_cents, source?.currency)}
                <label>Frequency<select name="frequency">${options(frequencies, source?.frequency ?? "monthly")}</select></label>
                <label data-monthly>Expected payment schedule<select name="monthlyDay">
                    <option value="0" ${selectedDay === 0 ? "selected" : ""}>Last day of the month</option>
                    ${dayOptions}
                </select></label>
                ${dateField("Start date", "startDate", start)}
                ${dateField("End date (optional)", "endDate", source?.end_date, false)}
            </div>
            <label class="income-checkbox"><input type="checkbox" name="isActive"
                ${source?.is_active === 0 ? "" : "checked"}> Active</label>
            ${notesField(source?.notes)}
        `, source ? "Save changes" : "Create source", data => {
            const values = {
                name: nameValue(data), category: data.get("category"), amountCents: amountCents(data.get("amount")),
                frequency: data.get("frequency"), startDate: data.get("startDate"),
                endDate: data.get("endDate") || null, isActive: data.has("isActive"), notes: notesValue(data)
            };
            if (values.endDate && values.endDate < values.startDate) throw new Error("End date must be on or after the start date.");
            if (values.frequency === "monthly") values.monthlyDay = Number(data.get("monthlyDay"));
            if (!source) return save(values);
            const original = {
                name: source.name, category: source.category, amountCents: source.amount_cents,
                frequency: source.frequency, startDate: source.start_date, endDate: source.end_date,
                isActive: Boolean(source.is_active), notes: source.notes, monthlyDay: source.monthly_day
            };
            const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => original[key] !== value));
            if (Object.keys(changes).length) return save(changes);
        }, { tabs });
        const frequency = element.elements.frequency;
        const monthly = element.querySelector("[data-monthly]");
        function updateSchedule() { monthly.hidden = frequency.value !== "monthly"; }
        frequency.addEventListener("change", updateSchedule);
        updateSchedule();
    }

    function transactionForm(payment, month, save, tabs = "") {
        const element = form(payment ? "Edit income transaction" : "Add income", `
            ${nameField(payment?.description)}
            <div class="income-fields">
                ${categoryField(payment?.category ?? "other")}
                ${amountField("Received amount", payment?.amount_cents, payment?.currency)}
                ${dateField("Payment date", "incomeDate", payment?.income_date ?? defaultDate(month))}
            </div>
            <p class="income-muted" data-received-month></p>
            ${payment?.scheduled_date ? `<p class="income-muted">Scheduled payment: ${dateLabel(payment.scheduled_date)}</p>` : ""}
            ${notesField(payment?.notes)}
        `, payment ? "Save changes" : "Record income", data => save({
            description: nameValue(data), category: data.get("category"), amountCents: amountCents(data.get("amount")),
            incomeDate: data.get("incomeDate"), notes: notesValue(data)
        }), { tabs });
        showReceivedMonth(element);
    }

    return {
        add(month, saveSource, savePayment, initialMode = "source") {
            function switchMode(mode) {
                const tabs = tabsMarkup(mode);
                if (mode === "source") sourceForm(null, month, saveSource, tabs);
                else transactionForm(null, month, savePayment, tabs);
                for (const button of body.querySelectorAll("[data-mode]")) {
                    button.addEventListener("click", () => {
                        if (button.dataset.mode === mode) return;
                        switchMode(button.dataset.mode);
                        body.querySelector('[aria-pressed="true"]').focus();
                    });
                }
            }
            switchMode(initialMode);
        },
        sourceForm, transactionForm,
        confirm(payment, save, canUpdateFuture) {
            const currency = payment.currency;
            const element = form("Confirm income", `
                <div><strong>${escapeHTML(payment.name)}</strong>
                    <p class="income-muted">Scheduled for ${dateLabel(payment.scheduled_date)}</p></div>
                <p>Expected amount: <strong>${money(payment.expected_amount_cents, currency)}</strong></p>
                ${amountField("Actual received amount", payment.expected_amount_cents, currency)}
                <p class="income-muted">Difference: <output></output></p>
                ${dateField("Actual payment date", "incomeDate", localDateKey())}
                <p class="income-muted" data-received-month></p>
                ${notesField()}
                ${canUpdateFuture ? `<label class="income-checkbox"><input type="checkbox" name="updateFutureAmount">
                    Update expected amount for future payments</label>` : ""}
            `, "Confirm income", data => save({
                incomeSourceId: payment.source_id, scheduledDate: payment.scheduled_date,
                amountCents: amountCents(data.get("amount")), incomeDate: data.get("incomeDate"),
                notes: notesValue(data), updateFutureAmount: data.has("updateFutureAmount")
            }));
            const difference = element.querySelector("output");
            function updateDifference() {
                try {
                    difference.textContent = money(amountCents(element.elements.amount.value) -
                        payment.expected_amount_cents, currency, true);
                } catch {
                    difference.textContent = "—";
                }
            }
            element.elements.amount.addEventListener("input", updateDifference);
            updateDifference();
            showReceivedMonth(element);
        },
        details(source, payments, { edit, toggle, archive }) {
            show("Recurring income source", `
                <h3>${escapeHTML(source.name)}</h3>
                <p>${money(source.amount_cents, source.currency)} · ${frequencies[source.frequency]} ·
                    ${scheduleLabel(source)}</p>
                <p class="income-muted">${categories[source.category]?.label ?? "Other"} ·
                    ${source.is_active ? "Active" : "Inactive"} · Starts ${dateLabel(source.start_date)}
                    ${source.end_date ? ` · Ends ${dateLabel(source.end_date)}` : ""}</p>
                ${source.notes ? `<p class="income-notes">${escapeHTML(source.notes)}</p>` : ""}
                <div class="income-actions">
                    <button class="secondary-button" type="button" data-edit>Edit source</button>
                    <button class="secondary-button" type="button" data-toggle>${source.is_active ? "Deactivate" : "Activate"}</button>
                    <button class="delete-confirm-button" type="button" data-archive>Delete source</button>
                </div>
                <h3>Payment history</h3>
                ${payments?.length ? `<ul class="income-list income-detail-history">
                    ${payments.map(payment => `<li><span><strong>${escapeHTML(payment.description)}</strong><br>
                        <small>${dateLabel(payment.income_date)}${payment.scheduled_date ? ` · Scheduled ${dateLabel(payment.scheduled_date)}` : ""}</small>
                        </span><strong>${money(payment.amount_cents, payment.currency)}</strong></li>`).join("")}</ul>`
                    : `<p class="income-muted">${payments ? "No received payments yet." : "Payment history is unavailable."}</p>`}
            `);
            body.querySelector("[data-edit]").addEventListener("click", edit);
            body.querySelector("[data-toggle]").addEventListener("click", toggle);
            body.querySelector("[data-archive]").addEventListener("click", archive);
        },
        confirmAction(heading, message, action, save, danger = true) {
            form(heading, `<p>${escapeHTML(message)}</p>`, action, save, { danger });
        }
    };
}

function defaultDate(month) {
    const today = localDateKey();
    return today.startsWith(month) ? today : `${month}-01`;
}

function nameValue(data) {
    const name = data.get("name").trim();
    if (!name) throw new Error("Enter an income name.");
    return name;
}

function notesValue(data) {
    return data.get("notes").trim() || null;
}

function showReceivedMonth(form) {
    const input = form.elements.incomeDate;
    function update() {
        form.querySelector("[data-received-month]").textContent = input.value
            ? `Counts toward ${monthLabel(input.value.slice(0, 7))} received income.` : "";
    }
    input.addEventListener("input", update);
    update();
}
