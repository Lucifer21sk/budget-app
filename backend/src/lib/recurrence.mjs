export const frequencies = ["weekly", "biweekly", "monthly", "quarterly", "yearly"];
const dayMillis = 86_400_000;

export function validDate(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        value >= "0001-01-01" && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value;
}

export function todayKey() {
    return new Date().toISOString().slice(0, 10);
}

export function validMonth(month) {
    return validDate(`${month}-01`);
}

export function daysInMonth(month) {
    const last = new Date(`${month}-28T00:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    return last.getUTCDate();
}

export function scheduledOn(source, date) {
    if (!source?.is_active || date < source.start_date ||
        (source.end_date && date > source.end_date)) return false;

    const { frequency, start_date: start } = source;
    if (frequency === "weekly" || frequency === "biweekly") {
        const interval = frequency === "weekly" ? 7 : 14;
        return (Date.parse(date) - Date.parse(start)) / dayMillis % interval === 0;
    }

    const monthOffset = (Number(date.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
        Number(date.slice(5, 7)) - Number(start.slice(5, 7));
    const interval = { monthly: 1, quarterly: 3, yearly: 12 }[frequency];
    const day = frequency === "monthly" ? source.monthly_day : Number(start.slice(8));
    const lastDay = daysInMonth(date.slice(0, 7));
    return monthOffset % interval === 0 && Number(date.slice(8)) === Math.min(day || lastDay, lastDay);
}

export function followingDay(date) {
    return new Date(Date.parse(date) + dayMillis).toISOString().slice(0, 10);
}
