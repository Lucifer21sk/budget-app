import { decimal, eurCents } from "./report.mjs";

const DAY = 86_400_000;

export async function fillHistoricalRates(db, report, request = fetch) {
    const records = new Map();
    const add = (code, date) => {
        if (!code || code === "EUR") return;
        if (!records.has(code)) records.set(code, new Set());
        records.get(code).add(date);
    };
    for (const item of report.transactions) {
        if (item.cancelled) continue;
        if (item.eur_cents === null) add(item.currency, item.date);
        if (item.realized != null && item.realized_cents == null) add(item.currency, item.date);
        if (item.commission !== null && item.commission_eur_cents === null) add(item.commission_currency, item.date);
    }
    for (const snapshot of report.snapshots) {
        if (snapshot.nav_cents === null) add(snapshot.base, snapshot.date);
        if (snapshot.cash_report_total != null && snapshot.cash_report_cents === null) add(snapshot.base, snapshot.date);
        for (const item of snapshot.cash ?? []) if (item.eur_cents === null) add(item.currency, snapshot.date);
        for (const item of snapshot.holdings ?? []) if (item.eur_cents === null) add(item.currency, snapshot.date);
    }
    const rates = new Map();
    const cache = [];
    for (const [code, dates] of [...records].slice(0, 6)) {
        const sorted = [...dates].sort();
        const start = sorted[0];
        const end = sorted.at(-1);
        const existing = await db.prepare(`
            SELECT requested_date,rate_date,rate FROM ibkr_fx
            WHERE currency=? AND requested_date BETWEEN ? AND ?
        `).bind(code, start, end).all();
        const known = new Map(existing.results.map(row => [row.requested_date, row]));
        const missing = sorted.filter(date => !known.has(date));
        if (missing.length) {
            const url = new URL("https://api.frankfurter.dev/v2/rates");
            url.search = new URLSearchParams({
                base: code, quotes: "EUR", from: new Date(Date.parse(missing[0]) - 7 * DAY).toISOString().slice(0, 10),
                to: missing.at(-1)
            });
            try {
                const response = await request(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
                if (response.ok) {
                    const series = await response.json();
                    if (Array.isArray(series) && series.length <= 1_000) {
                        const points = series.filter(row => row.base === code && row.quote === "EUR" &&
                            /^\d{4}-\d{2}-\d{2}$/.test(row.date) && Number(decimal(row.rate)) > 0)
                            .sort((a, b) => a.date.localeCompare(b.date));
                        let index = 0;
                        for (const date of missing) {
                            while (points[index + 1]?.date <= date) index++;
                            const point = points[index];
                            if (!point || point.date > date || Date.parse(date) - Date.parse(point.date) > 7 * DAY) continue;
                            const result = { currency: code, requested_date: date, rate_date: point.date, rate: decimal(point.rate) };
                            known.set(date, result);
                            cache.push(result);
                        }
                    }
                }
            } catch {
                // A missing historical rate must not substitute a current rate or block an import.
            }
        }
        for (const [date, value] of known) rates.set(`${code}/${date}`, value);
    }
    const convert = (item, date, amount) => {
        if (item.eur_cents !== null) return;
        const lookup = rates.get(`${item.currency}/${date}`);
        if (!lookup) return;
        item.eur_cents = eurCents(amount, lookup.rate);
        item.fx_rate = lookup.rate;
        item.fx_date = lookup.rate_date;
        item.fx_source = "Frankfurter";
    };
    for (const item of report.transactions) {
        if (item.cancelled) continue;
        convert(item, item.date, item.amount);
        if (item.realized != null && item.realized_cents == null) {
            item.realized_cents = eurCents(item.realized, rates.get(`${item.currency}/${item.date}`)?.rate);
            if (item.realized_cents == null && item.open_close !== "O") {
                report.warnings++;
                if (report.evidence) {
                    const warnings = report.evidence.warnings;
                    warnings["trade:missing_realized_fx"] = (warnings["trade:missing_realized_fx"] ?? 0) + 1;
                }
            }
        }
        if (item.commission !== null && item.commission_eur_cents === null) {
            const lookup = rates.get(`${item.commission_currency}/${item.date}`);
            item.commission_eur_cents = eurCents(item.commission, lookup?.rate);
        }
        if (item.eur_cents === null) {
            report.warnings++;
            if (report.evidence) {
                const key = item.source_id.startsWith("trade:") ? "trade:missing_fx" :
                    item.source_id.startsWith("cash:") ? "cash:missing_fx" : "other:missing_fx";
                report.evidence.warnings[key] = (report.evidence.warnings[key] ?? 0) + 1;
            }
        }
    }
    for (const snapshot of report.snapshots) {
        if (snapshot.nav_cents === null) {
            const lookup = rates.get(`${snapshot.base}/${snapshot.date}`);
            snapshot.nav_cents = eurCents(snapshot.nav, lookup?.rate);
            if (lookup) snapshot.nav_fx_date = lookup.rate_date;
        }
        if (snapshot.nav_cents === null) {
            report.warnings++;
            if (report.evidence) report.evidence.warnings["valuation:missing_fx"] =
                (report.evidence.warnings["valuation:missing_fx"] ?? 0) + 1;
        }
        if (snapshot.cash_report_total != null && snapshot.cash_report_cents === null) {
            snapshot.cash_report_cents = eurCents(snapshot.cash_report_total, rates.get(`${snapshot.base}/${snapshot.date}`)?.rate);
        }
        for (const cash of snapshot.cash ?? []) convert(cash, snapshot.date, cash.balance);
        for (const item of snapshot.holdings ?? []) convert(item, snapshot.date, item.value);
    }
    return cache;
}
