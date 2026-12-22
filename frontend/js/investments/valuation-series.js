import { shiftMonth } from "../month-navigation.js";

const day = 86_400_000;
const iso = timestamp => new Date(timestamp).toISOString().slice(0, 10);

export function firstPortfolioDate(period, overview) {
    if (period === "all") return "";
    if (period === "ytd") return overview.ytd?.start ?? "";
    const month = shiftMonth(overview.valuation_date.slice(0, 7), -Number(period));
    const lastDay = new Date(Date.parse(shiftMonth(month, 1) + "-01") - day).getUTCDate();
    return `${month}-${String(Math.min(lastDay, Number(overview.valuation_date.slice(8)))).padStart(2, "0")}`;
}

export function valuationSeries(history, first, breakOnMissingDates = true) {
    const series = [];
    for (const point of history) {
        if (point.date < first) continue;
        const x = Date.parse(point.date);
        const previous = series.at(-1);
        // A week accommodates routine closures without joining prolonged gaps.
        // A null marker breaks the line; it is not an estimated valuation.
        if (breakOnMissingDates && previous?.y != null && x - previous.x > 7 * day) {
            series.push({ x: previous.x + day, y: null });
        }
        series.push({ x, y: Number.isFinite(point.nav_cents) ? point.nav_cents / 100 : null });
    }
    return series;
}

export function valuationTicks(min, max, maxTicks) {
    if (max - min < 45 * day) {
        const step = Math.max(1, Math.ceil((max - min) / day / (maxTicks - 1))) * day;
        return Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, index) => min + index * step);
    }
    const start = iso(min).slice(0, 7);
    const end = iso(max).slice(0, 7);
    const months = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
        Number(end.slice(5)) - Number(start.slice(5)) + 1;
    const step = Math.ceil(months / maxTicks);
    return Array.from({ length: Math.ceil(months / step) }, (_, index) =>
        Math.max(min, Date.parse(shiftMonth(start, index * step) + "-01")));
}
