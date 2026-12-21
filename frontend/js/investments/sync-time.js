export function lastSyncLabel(value, zone, now = new Date()) {
    if (!value) return "";
    const date = new Date(typeof value === "number" || value.includes("T") ? value : value.replace(" ", "T") + "Z");
    if (!Number.isFinite(date.getTime())) return "";
    const timeZone = zone || "UTC";
    const calendar = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium" });
    const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const day = calendar.format(date) === calendar.format(now) ? "today" : calendar.format(date);
    return `Last synced ${day}, ${time.format(date)}`;
}
