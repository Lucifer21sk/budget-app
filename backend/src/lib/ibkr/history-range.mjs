import { validDate } from "../recurrence.mjs";

const day = 86_400_000;
const iso = value => new Date(value).toISOString().slice(0, 10);

function weekday(value, direction) {
    while ([0, 6].includes(new Date(value).getUTCDay())) value += direction * day;
    return value;
}

export function historicalRanges(from, to, today = new Date().toISOString().slice(0, 10)) {
    if (!validDate(from) || !validDate(to) || from > to) return [];
    const start = weekday(Date.parse(from), -1);
    const end = weekday(Date.parse(to), 1);
    const previous = weekday(start - day, -1);
    const next = weekday(end + day, 1);
    const cutoff = Date.parse(today);
    const later = weekday(next + day, 1);
    const retreatEnd = [later, next, end].find(value => value <= cutoff && value - previous < 365 * day);
    const candidates = [
        [start, end],
        [start, next],
        ...(retreatEnd === undefined ? [] : [[previous, retreatEnd]])
    ];
    // Expand only. If a later weekday is unavailable, never drop the selected weekend.
    return candidates.filter(([first, last]) => last - first < 365 * day && last <= cutoff)
        .map(([first, last]) => ({ from: iso(first), to: iso(last) }));
}
