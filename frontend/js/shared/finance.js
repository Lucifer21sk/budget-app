import { dateLabel } from "./format.js";

export const frequencies = {
    weekly: "Weekly", biweekly: "Every two weeks", monthly: "Monthly",
    quarterly: "Quarterly", yearly: "Yearly"
};

export function money(cents, currency = "EUR", signed = false) {
    return new Intl.NumberFormat("en-IE", {
        style: "currency", currency, signDisplay: signed ? "exceptZero" : "auto"
    }).format(cents / 100);
}

export function scheduleLabel(source) {
    return source.frequency === "monthly"
        ? source.monthly_day === 0 ? "Last day of the month" : `Day ${source.monthly_day}`
        : `From ${dateLabel(source.start_date)}`;
}
