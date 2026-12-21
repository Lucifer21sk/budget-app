import { localDateKey, shiftMonth } from "../month-navigation.js";
export { dateLabel, escapeHTML } from "../shared/format.js";

export const categories = {
    salary: { label: "Salary", icon: "briefcase-business", color: "green" },
    bonus: { label: "Bonus", icon: "award", color: "blue" },
    gift: { label: "Gift", icon: "gift", color: "purple" },
    sales: { label: "Sales", icon: "shopping-bag", color: "orange" },
    other: { label: "Other", icon: "wallet", color: "neutral" }
};

export { frequencies, money, scheduleLabel } from "../shared/finance.js";

export function isRecurring(payment) {
    return payment.income_source_id !== null;
}

export function receivedTotals(transactions) {
    return transactions.reduce((totals, payment) => {
        const key = isRecurring(payment) ? "recurring" : "additional";
        totals[key] += payment.amount_cents_eur ?? (payment.currency === "EUR" ? payment.amount_cents : 0);
        return totals;
    }, { recurring: 0, additional: 0 });
}

export function incomeSeries(transactions, period, today = localDateKey()) {
    const totals = new Map();
    for (const payment of transactions) {
        if (payment.currency !== "EUR" && payment.amount_cents_eur == null) continue;
        const month = payment.income_date.slice(0, 7);
        const total = totals.get(month) ?? { recurring: 0, additional: 0 };
        total[isRecurring(payment) ? "recurring" : "additional"] += payment.amount_cents_eur ?? payment.amount_cents;
        totals.set(month, total);
    }

    const current = today.slice(0, 7);
    const months = [...totals.keys()].sort();
    const end = period === "all" ? (months.at(-1) > current ? months.at(-1) : current) : current;
    const start = period === "all" ? months[0] : shiftMonth(end, period === "6" ? -5 : -11);
    if (!months.some(month => month >= start && month <= end)) return [];

    const points = [];
    for (let month = start; month <= end; month = shiftMonth(month, 1)) {
        points.push({ month, ...(totals.get(month) ?? { recurring: 0, additional: 0 }) });
        if (month === end) break;
    }
    return points;
}
