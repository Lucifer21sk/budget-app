import { localDateKey, monthLabel } from "../month-navigation.js";
import { dateLabel, escapeHTML as escape } from "../shared/format.js";
import { frequencies, money, scheduleLabel } from "../shared/finance.js";
import { categoryIcon, categoryName, empty } from "./views.js";

function option(value, label, selected) {
    return `<option value="${escape(value)}"${String(value) === String(selected) ? " selected" : ""}>${escape(label)}</option>`;
}

function categoriesField(categories, selected) {
    return `<label>Category<select name="categoryId" required>
        ${option("", "Choose a category", selected)}
        ${categories.filter(item => !item.archived || item.id === selected)
            .map(item => option(item.id, item.name + (item.archived ? " (archived)" : ""), selected)).join("")}
    </select></label>`;
}

const nameField = value => `<label>Expense name<input name="name" maxlength="100" required value="${escape(value)}"></label>`;
const amountField = (label, amount) => `<label>${label} (EUR)
    <input type="number" name="amount" min="0.01" max="90071992547409" step="0.01" inputmode="decimal"
        required value="${amount == null ? "" : (amount / 100).toFixed(2)}"></label>`;
const dateField = (label, name, value, required = true) => `<label>${label}
    <input type="date" name="${name}" value="${escape(value)}" min="0001-01-01" max="9999-12-31"
        ${required ? "required" : ""}></label>`;
const notesField = value => `<label>Notes (optional)<textarea name="notes" rows="2" maxlength="1000">${escape(value)}</textarea></label>`;
const notes = data => data.get("notes").trim() || null;

function cents(value) {
    if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error("Enter a positive amount with up to two decimals.");
    const [whole, fraction = ""] = value.split(".");
    const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Enter a valid EUR amount.");
    return amount;
}

function expenseName(data) {
    const name = data.get("name").trim();
    if (!name) throw new Error("Enter an expense name.");
    return name;
}

function everydayForm(dialog, categories, item, save, before) {
    return dialog.form(item ? "Edit everyday expense" : "Add expense", `
        ${nameField(item?.description)}
        <div class="income-fields">
            ${categoriesField(categories, item?.category_id)}
            ${amountField("Amount", item?.amount_cents)}
            ${dateField("Transaction date", "expenseDate", item?.expense_date ?? localDateKey())}
        </div>
        ${notesField(item?.notes)}
    `, item ? "Save changes" : "Record expense", data => save({
        description: expenseName(data), categoryId: Number(data.get("categoryId")),
        amountCents: cents(data.get("amount")), expenseDate: data.get("expenseDate"), notes: notes(data)
    }), { before });
}

function fixedForm(dialog, categories, source, save, before) {
    const start = source?.start_date ?? localDateKey();
    const day = source?.monthly_day ?? Number(start.slice(8));
    const result = dialog.form(source ? "Edit fixed expense" : "Add expense", `
        ${nameField(source?.name)}
        <p class="income-muted">Fixed expenses are automatically reserved from your budget. Confirming payment is optional.</p>
        <div class="income-fields">
            ${categoriesField(categories, source?.category_id)}
            ${amountField("Expected amount", source?.amount_cents)}
            <label>Frequency<select name="frequency">
                ${Object.entries(frequencies).map(([key, label]) => option(key, label, source?.frequency ?? "monthly")).join("")}
            </select></label>
            <label data-monthly>Payment schedule<select name="monthlyDay">
                ${option(0, "Last day of the month", day)}
                ${Array.from({ length: 31 }, (_, i) => option(i + 1, `Day ${i + 1}`, day)).join("")}
            </select></label>
            ${dateField("Start date", "startDate", start)}
            ${dateField("End date (optional)", "endDate", source?.end_date, false)}
        </div>
        <label class="income-checkbox"><input type="checkbox" name="isActive" ${source?.is_active === 0 ? "" : "checked"}> Active</label>
        ${notesField(source?.notes)}
    `, source ? "Save changes" : "Create fixed expense", data => {
        const values = {
            name: expenseName(data), categoryId: Number(data.get("categoryId")), amountCents: cents(data.get("amount")),
            frequency: data.get("frequency"), startDate: data.get("startDate"), endDate: data.get("endDate") || null,
            isActive: data.has("isActive"), notes: notes(data)
        };
        if (values.endDate && values.endDate < values.startDate) throw new Error("End date must be on or after the start date.");
        if (values.frequency === "monthly") values.monthlyDay = Number(data.get("monthlyDay"));
        if (!source) return save(values);
        const original = {
            name: source.name, categoryId: source.category_id, amountCents: source.amount_cents,
            frequency: source.frequency, startDate: source.start_date, endDate: source.end_date,
            isActive: Boolean(source.is_active), notes: source.notes, monthlyDay: source.monthly_day
        };
        const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== original[key]));
        if (Object.keys(changes).length) return save(changes);
    }, { before });
    const select = result.element.elements.frequency;
    const sync = () => { result.element.querySelector("[data-monthly]").hidden = select.value !== "monthly"; };
    select.addEventListener("change", sync);
    sync();
    return result;
}

export function addExpense(dialog, categories, save) {
    function selectMode(mode) {
        const tabs = `<div class="income-modes" role="group" aria-label="Expense type">
            <button type="button" data-mode="everyday" aria-pressed="${mode === "everyday"}">Everyday expense</button>
            <button type="button" data-mode="fixed" aria-pressed="${mode === "fixed"}">Fixed expense</button>
        </div>`;
        const mount = mode === "fixed" ? fixedForm : everydayForm;
        const { body } = mount(dialog, categories, null, value => save(mode, value), tabs);
        body.querySelector('[aria-pressed="false"]').addEventListener("click", event => selectMode(event.currentTarget.dataset.mode));
    }
    selectMode("everyday");
}

export function paymentForm(dialog, item, save, { edit = false, allowFuture = false } = {}) {
    const heading = edit ? "Edit fixed payment" : "Confirm fixed payment";
    const { element } = dialog.form(heading, `
        <div><strong>${escape(item.name)}</strong><p class="income-muted">Scheduled ${dateLabel(item.scheduled_date)}</p></div>
        <p>Original expected amount: <strong>${money(item.expected_amount_cents)}</strong></p>
        ${amountField("Actual payment amount", item.actual_amount_cents ?? item.expected_amount_cents)}
        <p>Difference: <output></output></p>
        ${dateField("Actual payment date", "paymentDate", item.payment_date ?? localDateKey())}
        <p class="income-muted">The budget deduction stays in ${monthLabel(item.scheduled_date.slice(0, 7))}.</p>
        ${notesField(item.notes)}
        ${allowFuture ? `<label class="income-checkbox"><input type="checkbox" name="future">
            Update expected amount for future payments</label>` : ""}
    `, edit ? "Save changes" : "Mark as paid", data => {
        const values = { amountCents: cents(data.get("amount")), paymentDate: data.get("paymentDate"), notes: notes(data) };
        return save(edit ? values : {
            ...values, sourceId: item.source_id, scheduledDate: item.scheduled_date, updateFutureAmount: data.has("future")
        });
    });
    const amount = element.elements.amount;
    const output = element.querySelector("output");
    function update() {
        try { output.textContent = money(cents(amount.value) - item.expected_amount_cents, "EUR", true); }
        catch { output.textContent = "—"; }
    }
    amount.addEventListener("input", update);
    update();
}

export function sourceDetails(dialog, source, category, categories, { save, archive, loadHistory }) {
    const view = dialog.show("Fixed expense source", `
        <h3>${escape(source.name)}</h3>
        <p>${money(source.amount_cents)} · ${frequencies[source.frequency]} · ${scheduleLabel(source)}</p>
        <p class="income-muted">${escape(categoryName(category))} · ${source.is_active ? "Active" : "Inactive"}
            · Starts ${dateLabel(source.start_date)}${source.end_date ? ` · Ends ${dateLabel(source.end_date)}` : ""}</p>
        ${source.notes ? `<p class="income-notes">${escape(source.notes)}</p>` : ""}
        <div class="income-actions">
            <button type="button" class="secondary-button" data-edit>Edit source</button>
            <button type="button" class="secondary-button" data-toggle>${source.is_active ? "Deactivate" : "Activate"}</button>
            <button type="button" class="delete-confirm-button" data-remove>Archive source</button>
        </div>
        <h3>Payment history</h3><div data-history role="status">${empty("Loading payment history…")}</div>
    `);
    view.body.querySelector("[data-edit]").addEventListener("click", () => fixedForm(dialog, categories, source, save));
    view.body.querySelector("[data-toggle]").addEventListener("click", () => {
        const action = source.is_active ? "Deactivate" : "Activate";
        dialog.confirm(`${action} source?`, "This changes the schedule from today. Past reservations and recorded payments are kept.",
            action, () => save({ isActive: !source.is_active }), { danger: false });
    });
    view.body.querySelector("[data-remove]").addEventListener("click", () => dialog.confirm("Archive source?",
        "New occurrences will stop from today. Past reservations and recorded payments are kept.",
        "Archive source", archive));
    loadHistory().then(({ payments }) => {
        if (!view.current()) return;
        view.body.querySelector("[data-history]").innerHTML = payments.length ? `
            <ul class="income-list income-detail-history">${payments.map(item => `<li>
                <span>Paid ${dateLabel(item.payment_date)}<br><small>Scheduled ${dateLabel(item.scheduled_date)}</small></span>
                <strong>${money(item.actual_amount_cents)}</strong></li>`).join("")}</ul>` : empty("No confirmed payments.");
    }).catch(() => {
        if (view.current()) view.body.querySelector("[data-history]").textContent = "Could not load payment history.";
    });
}

export function transactionDetails(dialog, item, category, categories, { save, remove }) {
    const fixed = item.type === "payment";
    const view = dialog.show(fixed ? "Fixed payment details" : "Everyday expense details", `
        <h3>${escape(item.name)}</h3>
        <p>${categoryIcon(category)} ${escape(categoryName(category))} · ${dateLabel(item.date)}</p>
        <strong>${money(item.amount_cents)}</strong>
        ${fixed ? `<p class="income-muted">Scheduled ${dateLabel(item.scheduled_date)} · Expected ${money(item.expected_amount_cents)}</p>` : ""}
        ${item.notes ? `<p class="income-notes">${escape(item.notes)}</p>` : ""}
        <div class="income-actions">
            <button type="button" class="secondary-button" data-edit>Edit transaction</button>
            <button type="button" class="delete-confirm-button" data-remove>${fixed ? "Undo confirmation" : "Delete expense"}</button>
        </div>
    `);
    view.body.querySelector("[data-edit]").addEventListener("click", () => {
        if (fixed) paymentForm(dialog, item, save, { edit: true });
        else everydayForm(dialog, categories, item, save);
    });
    view.body.querySelector("[data-remove]").addEventListener("click", () => {
        dialog.confirm(fixed ? "Undo payment confirmation?" : "Delete expense?",
            fixed ? "The actual payment will disappear from history and its scheduled month will reserve the original expected amount again."
                : "This removes the transaction from its month’s expenses.",
            fixed ? "Undo confirmation" : "Delete expense", remove);
    });
}

export function manageCategories(dialog, readSetup, save, remove) {
    function showList() {
        const { categories, icons, colors } = readSetup();
        const view = dialog.show("Manage categories", `
            <div><button type="button" class="primary-button" data-add>Add category</button></div>
            ${categories.length ? `<ul class="income-list">${categories.map(item => `
                <li class="income-row">
                    ${categoryIcon(item)} <span class="income-row-text"><strong>${escape(item.name)}</strong>
                        <small>${item.archived ? "Archived" : "Active"}</small></span>
                    <button class="secondary-button" type="button" data-category="${item.id}">Edit</button>
                </li>`).join("")}</ul>` : empty("No categories. Add one to record expenses.")}
        `);
        function edit(item) {
            const fields = `
                <label>Name<input name="name" required maxlength="60" value="${escape(item?.name)}"></label>
                <div class="income-fields">
                    <label>Icon<select name="icon">${icons.map(icon => option(icon, icon.replaceAll("-", " "), item?.icon ?? "wallet")).join("")}</select></label>
                    <label>Color<select name="color">${colors.map(color => option(color, color, item?.color ?? "slate")).join("")}</select></label>
                </div>
                <div data-preview></div>
                ${item ? `<div class="income-actions"><button type="button" class="secondary-button" data-toggle>
                    ${item.archived ? "Restore category" : "Archive category"}</button>
                    <button class="delete-confirm-button" type="button" data-remove>Delete category</button></div>` : ""}
            `;
            const { element } = dialog.form(item ? "Edit category" : "Add category", fields, item ? "Save category" : "Create category",
                data => save({ name: data.get("name"), icon: data.get("icon"), color: data.get("color") }, item?.id),
                { afterSave: showList });
            const preview = element.querySelector("[data-preview]");
            function updatePreview() {
                preview.innerHTML = categoryIcon({ icon: element.elements.icon.value, color: element.elements.color.value });
                window.lucide?.createIcons();
            }
            element.addEventListener("change", updatePreview);
            updatePreview();
            if (!item) return;
            const action = item.archived ? "Restore category" : "Archive category";
            element.querySelector("[data-toggle]").addEventListener("click", () => dialog.confirm(`${action}?`,
                item.archived ? "It will be available for new expenses again." : "Existing expenses keep this category.",
                action, () => save({ archived: !item.archived }, item.id), { danger: false, afterSave: showList }));
            element.querySelector("[data-remove]").addEventListener("click", () => dialog.confirm("Delete category?",
                "Only unused categories can be deleted. Archive a category to hide it without changing historical expenses.",
                "Delete category", () => remove(item.id), { afterSave: showList }));
        }
        view.body.querySelector("[data-add]").addEventListener("click", () => edit(null));
        view.body.querySelectorAll("[data-category]").forEach(button => button.addEventListener("click", () =>
            edit(categories.find(item => item.id === Number(button.dataset.category)))));
    }
    showList();
}
