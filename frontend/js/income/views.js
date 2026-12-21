import { localDateKey } from "../month-navigation.js";
import {
    categories, dateLabel, escapeHTML, frequencies, isRecurring, money, receivedTotals, scheduleLabel
} from "./model.js";

const cards = [
    ["expected", "Expected income", "calendar-clock", "blue"],
    ["recurring", "Confirmed income", "wallet", "green"],
    ["additional", "Additional income", "trending-up", "orange"],
    ["total", "Total received", "banknote", "purple"]
];

export function summaryCards() {
    return cards.map(([key, title, icon, color]) => `<div class="savings-summary-card">
        <div class="summary-card-icon ${color}"><i data-lucide="${icon}"></i></div>
        <span>${title}</span><h3 data-summary="${key}">—</h3>
    </div>`).join("");
}

export function renderSummary(container, payments, transactions) {
    const received = transactions === null ? null : receivedTotals(transactions);
    const totals = {
        expected: payments?.reduce((total, payment) => total + (payment.expected_amount_cents_eur ?? 0), 0),
        recurring: received?.recurring, additional: received?.additional,
        total: received ? received.recurring + received.additional : undefined
    };
    for (const [key, total] of Object.entries(totals)) {
        container.querySelector(`[data-summary="${key}"]`).textContent = total === undefined ? "—" : money(total);
    }
}

function categoryIcon(key) {
    const category = categories[key] ?? categories.other;
    return `<span class="summary-card-icon income-category ${category.color}" title="${category.label}">
        <i data-lucide="${category.icon}"></i></span>`;
}

function empty(message) {
    return `<p class="income-empty">${message}</p>`;
}

export function renderPending(container, payments) {
    if (!payments) {
        container.innerHTML = empty("Scheduled payments are not available yet.");
        return;
    }
    const pending = payments.filter(payment => !payment.confirmed);
    if (!pending.length) {
        container.innerHTML = empty("No pending payments this month.");
        return;
    }
    const today = localDateKey();
    container.innerHTML = `<ul class="income-list">${pending.map(payment => {
        const overdue = payment.scheduled_date < today;
        return `<li class="income-row">
            ${categoryIcon(payment.category)}
            <div class="income-row-text"><strong>${escapeHTML(payment.name)}</strong>
                <small>Expected ${dateLabel(payment.scheduled_date)} ·
                    <span class="${overdue ? "income-overdue" : ""}">${overdue ? "Overdue" : "Pending"}</span></small>
            </div>
            <strong>${money(payment.expected_amount_cents, payment.currency)}</strong>
            <button type="button" class="secondary-button" data-confirm-source="${payment.source_id}"
                data-occurrence="${payment.scheduled_date}">Confirm income</button>
        </li>`;
    }).join("")}</ul>`;
}

export function renderSources(container, sources, filter) {
    if (!sources) {
        container.innerHTML = empty("Recurring sources are not available yet.");
        return;
    }
    const visible = sources.filter(source => filter === "all" || Boolean(source.is_active) === (filter === "active"));
    container.innerHTML = visible.length ? `<ul class="income-list">${visible.map(source => `
        <li><button type="button" class="income-row income-source-row" data-source="${source.id}">
            ${categoryIcon(source.category)}
            <span class="income-row-text"><strong>${escapeHTML(source.name)}</strong>
                <small>${frequencies[source.frequency]} · ${scheduleLabel(source)}</small></span>
            <span class="income-source-value"><strong>${money(source.amount_cents, source.currency)}</strong>
                <small>${source.is_active ? "Active" : "Inactive"}</small></span>
            <i data-lucide="chevron-right"></i>
        </button></li>`).join("")}</ul>` : empty("No recurring sources match this filter.");
}

export function renderTransactions(container, transactions, filter) {
    if (transactions === null) {
        container.innerHTML = empty("Received transactions are not available yet.");
        return;
    }
    const visible = transactions.filter(payment => filter === "all" || isRecurring(payment) === (filter === "recurring"));
    const { recurring, additional } = receivedTotals(visible);
    container.innerHTML = `
        ${visible.length ? `<ul class="income-list">${visible.map(payment => `
            <li class="income-row">
                ${categoryIcon(payment.category)}
                <div class="income-row-text"><strong>${escapeHTML(payment.description)}</strong>
                    <small>${categories[payment.category]?.label ?? "Other"} · ${dateLabel(payment.income_date)}</small>
                    ${payment.notes ? `<small class="income-notes">${escapeHTML(payment.notes)}</small>` : ""}
                </div>
                <strong class="income-positive">${money(payment.amount_cents, payment.currency, true)}</strong>
                <div class="income-row-actions">
                    <button class="secondary-button" type="button" data-edit-payment="${payment.id}">Edit</button>
                    <button class="secondary-button income-delete" type="button" data-delete-payment="${payment.id}">Delete</button>
                </div>
            </li>`).join("")}</ul>` : empty("No received income matches this filter.")}
        <div class="income-total"><strong>Filtered total</strong><strong>${money(recurring + additional)}</strong></div>`;
}
