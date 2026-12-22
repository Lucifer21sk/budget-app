export function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
}

let dateFormat = "DD.MM.YYYY";

export function setDateFormat(format) {
    dateFormat = format;
}

export function dateLabel(date) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
    if (!parts) return "—";
    const [, year, month, day] = parts;
    return dateFormat.replace("YYYY", year).replace("MM", month).replace("DD", day);
}

export function timestampDateKey(value, timeZone = "Europe/Berlin") {
    const date = new Date(value);
    if (value == null || !Number.isFinite(date.getTime())) return "";
    return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
