import { validDate } from "../recurrence.mjs";

const day = 86_400_000;
const iso = value => new Date(value).toISOString().slice(0, 10);
const offset = (date, days) => iso(Date.parse(date) + days * day);

export function evidenceFor(range) {
    try { return typeof range.evidence === "string" ? JSON.parse(range.evidence) : range.evidence; }
    catch { return null; }
}

export function missingRanges(ranges, from, to) {
    const gaps = [];
    let remaining = from;
    for (const range of [...ranges].sort((a, b) => a.from_date.localeCompare(b.from_date))) {
        if (range.from_date > to || remaining > to) break;
        if (range.to_date < remaining) continue;
        if (range.from_date > remaining) gaps.push({ from: remaining, to: offset(range.from_date, -1) });
        remaining = offset(range.to_date, 1);
    }
    if (remaining <= to) gaps.push({ from: remaining, to });
    return gaps;
}

const reviewFields = `t.source_id,t.date,t.type,t.effective_type,t.review_status,t.reviewed_at,t.manual_type,t.eur_cents,
    json_extract(t.detail,'$.amount') AS amount,json_extract(t.detail,'$.currency') AS currency,
    json_extract(t.detail,'$.broker_type') AS broker_type,json_extract(t.detail,'$.name') AS description,c.tracking_start`;
const revision = "json_array(t.source_version,json_extract(t.detail,'$.broker_type'),t.eur_cents,c.tracking_start,t.manual_type,t.reviewed_at,t.review_status)";
const reviewSource = `FROM ibkr_effective_transactions t JOIN ibkr_connections c ON c.user_id=t.user_id
    WHERE t.user_id=? AND (t.type='transfer_unclassified' OR t.reviewed_at IS NOT NULL)`;

export async function listTransfers(db, user, filter, page) {
    const predicate = filter === "unresolved" ? "AND t.cancelled=0 AND t.review_status<>'reviewed'" :
        filter === "reviewed" ? "AND t.review_status='reviewed'" : "";
    const [pageRows, total] = await db.batch([
        db.prepare(`SELECT ${reviewFields},t.cancelled,${revision} AS revision ${reviewSource} ${predicate}
            ORDER BY t.date DESC,t.source_id DESC LIMIT 26 OFFSET ?`).bind(user, page * 25),
        db.prepare(`SELECT COUNT(*) AS count ${reviewSource} AND t.cancelled=0 AND t.review_status<>'reviewed'`).bind(user)
    ]);
    return { transfers: pageRows.results.slice(0, 25), more: pageRows.results.length > 25, unresolved: total.results[0].count };
}

export async function reviewTransfer(db, user, id, classification, expected) {
    if (![null, "deposit", "withdrawal", "internal", "transfer_unclassified"].includes(classification) ||
        typeof expected !== "string" || expected.length > 2048) return "invalid";
    const versioned = `${reviewSource} AND t.source_id=? AND ${revision}=?`;
    if (classification === null) {
        const deleted = await db.prepare(`DELETE FROM ibkr_transfer_reviews WHERE user_id=? AND source_id=?
            AND EXISTS (SELECT 1 ${versioned}) RETURNING source_id`).bind(user, id, user, id, expected).first();
        return deleted ? "ok" : "conflict";
    }
    const amount = "CAST(json_extract(t.detail,'$.amount') AS REAL)";
    const updated = await db.prepare(`INSERT INTO ibkr_transfer_reviews(user_id,source_id,source_version,broker_type,classification)
        SELECT t.user_id,t.source_id,t.source_version,json_extract(t.detail,'$.broker_type'),? ${versioned} AND t.cancelled=0 AND t.type='transfer_unclassified'
        AND (? NOT IN ('deposit','withdrawal') OR (?='deposit' AND ${amount}>0) OR (?='withdrawal' AND ${amount}<0))
        ON CONFLICT(user_id,source_id) DO UPDATE SET source_version=excluded.source_version,broker_type=excluded.broker_type,invalidated=0,
            classification=excluded.classification,reviewed_at=CURRENT_TIMESTAMP RETURNING source_id`)
        .bind(classification, user, id, expected, classification, classification, classification).first();
    return updated ? "ok" : "conflict";
}

function valuationStatus(dates, reports, from, to) {
    if (!dates.length) return "Missing";
    // A week accommodates regular weekends and ordinary multi-day holidays.
    const observations = [from, ...dates, to];
    const verified = reports.filter(report => evidenceFor(report)?.valuation);
    return dates.some(date => !verified.some(range => range.from_date <= date && range.to_date >= date)) ||
        observations.some((date, index) => index && Date.parse(date) - Date.parse(observations[index - 1]) > 7 * day)
        ? "Partial" : "Complete";
}

export function effectiveWarnings(report, unresolvedDates, from = report.from_date, to = report.to_date) {
    const evidence = evidenceFor(report);
    if (!evidence) return null;
    const warnings = { ...evidence.warnings };
    if (warnings["cash:ambiguous_transfer"] && !unresolvedDates.some(date =>
        date >= from && date <= to && date >= report.from_date && date <= report.to_date)) {
        delete warnings["cash:ambiguous_transfer"];
    }
    return warnings;
}

export function coverageMonths(year, today, ranges, dates, unresolvedDates = null) {
    return Array.from({ length: 12 }, (_, index) => {
        const start = iso(Date.UTC(year, index, 1));
        const monthEnd = iso(Date.UTC(year, index + 1, 0));
        const end = monthEnd < today ? monthEnd : today;
        if (start > end) return { start, end: monthEnd, statement: "Future", trades: "Future", cash: "Future",
            capital: "Future", valuation: "Future" };
        const reports = ranges.filter(range => range.from_date <= end && range.to_date >= start)
            .map(report => ({ ...report, effective_warnings: unresolvedDates === null ? evidenceFor(report)?.warnings ?? null :
                effectiveWarnings(report, unresolvedDates) }));
        const gaps = missingRanges(reports, start, end);
        const tradeReports = reports.filter(range => evidenceFor(range)?.trades);
        const cashReports = reports.filter(range => evidenceFor(range)?.cash);
        const capitalReports = reports.filter(range => evidenceFor(range)?.capital);
        const tradeGaps = missingRanges(tradeReports, start, end);
        const cashGaps = missingRanges(cashReports, start, end);
        const capitalGaps = missingRanges(capitalReports, start, end);
        const warningsForMonth = report => unresolvedDates === null ? report.effective_warnings :
            effectiveWarnings(report, unresolvedDates, start, end);
        const replacements = reports.filter(report => evidenceFor(report)?.cash && evidenceFor(report)?.trades &&
            !Object.keys(warningsForMonth(report) ?? {}).length);
        const statementWarning = reports.some(report => {
            const warnings = warningsForMonth(report);
            if (warnings) return Object.keys(warnings).length > 0;
            if (!report.warnings) return false;
            const first = report.from_date > start ? report.from_date : start;
            const last = report.to_date < end ? report.to_date : end;
            return missingRanges(replacements, first, last).length > 0;
        });
        const section = (key, evidence, missing) => {
            if (!evidence.length) return reports.length ? "Partial" : "Missing";
            if (missing.length) return "Partial";
            return evidence.some(range => Object.keys(warningsForMonth(range) ?? {}).some(code =>
                code.startsWith(key === "trades" ? "trade:" : "cash:"))) ? "Contains warnings" : "Complete";
        };
        return { start, end, gaps, tradeGaps, cashGaps, capitalGaps, reports,
            trades: section("trades", tradeReports, tradeGaps), cash: section("cash", cashReports, cashGaps),
            capital: !capitalGaps.length ? "Complete" : reports.length ? "Partial" : "Missing",
            statement: !reports.length ? "Missing" : gaps.length ? "Partial" :
                statementWarning ? "Contains warnings" : "Complete",
            valuation: valuationStatus(dates.filter(date => date >= start && date <= end), reports, start, end) };
    });
}

export async function historicalCoverage(db, user, year) {
    const config = await db.prepare("SELECT sync_zone FROM ibkr_connections WHERE user_id=?").bind(user).first();
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: config?.sync_zone ?? "UTC",
        year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const today = ["year", "month", "day"].map(type => parts.find(part => part.type === type).value).join("-");
    const selected = year || Number(today.slice(0, 4));
    const start = `${selected}-01-01`, end = `${selected}-12-31`;
    if (!validDate(start)) return null;
    const [reports, valuations, jobs, unresolved] = await db.batch([
        db.prepare(`SELECT from_date,to_date,warnings,evidence FROM ibkr_coverage WHERE user_id=?
            AND from_date<=? AND to_date>=? ORDER BY from_date,to_date`).bind(user, end, start),
        db.prepare(`SELECT date FROM ibkr_snapshots WHERE user_id=? AND date BETWEEN ? AND ? AND nav_cents IS NOT NULL
            ORDER BY date`).bind(user, start, end),
        db.prepare(`SELECT id,kind,status,requested_from,requested_to,effective_from,effective_to,imported_from,imported_to,report_date
            FROM ibkr_jobs WHERE user_id=? AND COALESCE(imported_to,effective_to,requested_to,report_date,substr(started_at,1,10))>=?
            AND COALESCE(imported_from,effective_from,requested_from,report_date,substr(started_at,1,10))<=?
            ORDER BY id DESC LIMIT 100`).bind(user, start, end),
        db.prepare(`SELECT DISTINCT date FROM ibkr_effective_transactions WHERE user_id=? AND effective_type='transfer_unclassified'
            AND cancelled=0`).bind(user)
    ]);
    const dates = valuations.results.map(row => row.date);
    const currentYear = Number(today.slice(0, 4));
    const cutoff = selected === currentYear && dates.length && dates.at(-1) < today ? dates.at(-1) : today;
    return { year: selected, currentYear, cutoff, months: coverageMonths(selected, cutoff,
        reports.results.map(range => ({ ...range, evidence: evidenceFor(range) })), dates, unresolved.results.map(row => row.date)), jobs: jobs.results };
}
