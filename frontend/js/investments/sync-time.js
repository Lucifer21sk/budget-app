import { dateLabel, timestampDateKey } from "../shared/format.js";

export function lastSyncLabel(value, zone, now = new Date()) {
    if (!value) return "";
    const date = new Date(typeof value === "number" || value.includes("T") ? value : value.replace(" ", "T") + "Z");
    if (!Number.isFinite(date.getTime())) return "";
    const timeZone = zone || "UTC";
    const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const key = timestampDateKey(date, timeZone);
    const day = key === timestampDateKey(now, timeZone) ? "today" : dateLabel(key);
    return `Last synced ${day}, ${time.format(date)}`;
}
