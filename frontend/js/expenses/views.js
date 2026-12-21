import { localDateKey } from "../month-navigation.js";
import { dateLabel, escapeHTML as escape } from "../shared/format.js";
import { frequencies, money, scheduleLabel } from "../shared/finance.js";

export const colorNames = ["blue", "orange", "slate", "purple", "green", "red", "cyan", "pink"];
export const categoryName = category => category?.name ?? "Other";
export const categoryColor = category => colorNames.includes(category?.color) ? category.color : "slate";

export function categoryIcon(category) {
    return `<span class="expense-category-icon expense-${categoryColor(category)}">
        <i data-lucide="${escape(category?.icon ?? "wallet")}" aria-hidden="true"></i>
    </span>`;
}

export const empty = message => `<p class="income-empty">${escape(message)}</p>`;
export const allocated = payment => payment.actual_amount_cents ?? payment.expected_amount_cents;
export const isPaid = payment => payment.actual_amount_cents !== null;

const cards = [
    ["fixed_cents", "Fixed expenses", "repeat", "blue"],
    ["everyday_cents", "Everyday expenses", "shopping-bag", "orange"],
    ["total_cents", "Total expenses", "receipt", "red"],
    ["available_cents", "Available budget", "wallet", "green"]
];

export function summaryCards() {
    return cards.map(([key, title, icon, color]) => `<div class="savings-summary-card">
        <div class="summary-card-icon expense-summary-icon expense-${color}" aria-hidden="true">
            <i data-lucide="${icon}"></i>
        </div>
        <span>${title}</span><h3 data-summary="${key}">—</h3>
    </div>`).join("");
}

export function renderSummary(page, data) {
    for (const [key] of cards) {
        const node = page.querySelector(`[data-summary="${key}"]`);
        node.textContent = data ? money(data[key]) : "—";
        if (key === "available_cents") {
            const negative = data?.[key] < 0;
            node.classList.toggle("expense-negative", negative);
            node.classList.toggle("expense-positive", Boolean(data) && !negative);
            const icon = node.parentElement.querySelector(".expense-summary-icon");
            icon.classList.toggle("expense-red", negative);
            icon.classList.toggle("expense-green", !negative);
        }
    }
}

export function renderOverview(data, category) {
    if (!data) return "";
    const paid = data.occurrences.filter(isPaid);
    const paidCents = paid.reduce((sum, item) => sum + item.actual_amount_cents, 0);
    const count = data.occurrences.length;
    if (!count) return empty("No fixed payments scheduled for this month.");
    const today = localDateKey();
    return `
        <dl class="expense-overview">
            <div><dt>Allocated</dt><dd>${money(data.fixed_cents)}</dd></div>
            <div><dt>Confirmed</dt><dd>${money(paidCents)}</dd></div>
            <div><dt>Unpaid reserved</dt><dd>${money(data.fixed_cents - paidCents)}</dd></div>
        </dl>
        <div class="expense-progress"><progress aria-label="Fixed payment completion" value="${paid.length}" max="${count}"></progress>
            <span>${paid.length} of ${count} paid</span></div>
        <ul class="income-list">${data.occurrences.map((item, index) => {
            const status = isPaid(item) ? "Paid" : item.scheduled_date < today ? "Overdue" : "Pending";
            return row("occurrence", index, category(item.category_id), item.name,
                `Scheduled ${dateLabel(item.scheduled_date)}`, allocated(item), status);
        }).join("")}</ul>`;
}

function row(type, id, category, name, subtitle, cents, status = "") {
    return `<li><button type="button" class="income-row income-source-row expense-row" data-action="${type}" data-id="${id}">
        ${categoryIcon(category)}
        <span class="income-row-text"><strong>${escape(name)}</strong><small>${escape(subtitle)}</small></span>
        <span class="income-source-value"><strong>${money(cents)}</strong>
            ${status ? `<small class="expense-status-${status.toLowerCase()}">${status}</small>` : ""}</span>
        <i data-lucide="chevron-right" aria-hidden="true"></i>
    </button></li>`;
}

export function renderSources(sources, filter, category) {
    if (!sources) return "";
    const visible = sources.filter(item => filter === "all" || Boolean(item.is_active) === (filter === "active"));
    return visible.length ? `<ul class="income-list">${visible.map(item =>
        row("source", item.id, category(item.category_id), item.name,
            `${frequencies[item.frequency]} · ${scheduleLabel(item)}`, item.amount_cents,
            item.is_active ? "Active" : "Inactive")).join("")}</ul>`
        : empty("No recurring sources match this filter.");
}

export function transactionRows(data) {
    if (!data) return [];
    return [
        ...data.everyday.map(item => ({
            ...item, type: "everyday", date: item.expense_date, name: item.description
        })),
        ...data.paid.map(item => ({
            ...item, type: "payment", date: item.payment_date, amount_cents: item.actual_amount_cents
        }))
    ].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
}

export function renderHistory(data, category, type, categoryId) {
    if (!data) return "";
    const records = transactionRows(data).filter(item =>
        (type === "all" || type === item.type) && (!categoryId || Number(categoryId) === item.category_id));
    const total = records.reduce((sum, item) => sum + item.amount_cents, 0);
    const list = records.length ? `<ul class="income-list">${records.map(item => {
        const group = category(item.category_id);
        return row(item.type, item.id, group, item.name,
            `${item.type === "payment" ? "Fixed" : "Everyday"} · ${categoryName(group)} · ${dateLabel(item.date)}`,
            item.amount_cents);
    }).join("")}</ul>` : empty("No paid transactions match these filters.");
    return `${list}<div class="income-total"><strong>${records.length} matching transactions</strong>
        <strong>${money(total)}</strong></div>`;
}

export function categoryTotals(data, filter) {
    if (!data) return [];
    const totals = new Map();
    function add(id, cents) {
        totals.set(id, (totals.get(id) ?? 0) + cents);
    }
    if (filter !== "everyday") data.occurrences.forEach(item => add(item.category_id, allocated(item)));
    if (filter !== "fixed") data.everyday.forEach(item => add(item.category_id, item.amount_cents));
    return [...totals].sort((a, b) => b[1] - a[1]);
}
