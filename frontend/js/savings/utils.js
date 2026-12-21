export function savingsMoney(cents, currency = "EUR") {
    return new Intl.NumberFormat("en-DE", { style: "currency", currency }).format(cents / 100);
}

export function progressPercent(balance, target) {
    return target > 0 ? Math.min((balance / target) * 100, 100) : 0;
}
