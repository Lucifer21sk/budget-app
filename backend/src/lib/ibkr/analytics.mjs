import { evidenceFor, missingRanges } from "./reconciliation.mjs";

const day = 86_400_000;
const nextDate = date => new Date(Date.parse(date) + day).toISOString().slice(0, 10);
const total = rows => rows.some(row => row.cents == null || row.missing) ? null :
    rows.reduce((sum, row) => sum + row.cents, 0);

export function covers(ranges, from, to, { allowWarnings = false } = {}) {
    let remaining = from;
    for (const range of ranges) {
        if ((!allowWarnings && range.warnings) || range.to_date < remaining) continue;
        if (range.from_date > remaining) return false;
        if (range.to_date >= to) return true;
        remaining = nextDate(range.to_date);
    }
    return false;
}

export function ytdMetrics({ start, closing, opening, coverage, activity, trades }) {
    const end = closing.date;
    const evidenced = key => coverage.filter(range => evidenceFor(range)?.[key]);
    const cashCoverage = evidenced("cash");
    const tradeCoverage = evidenced("trades");
    const capitalCoverage = evidenced("capital");
    const inPeriod = range => range.from_date <= end && range.to_date >= start;
    const complete = end >= start && covers(cashCoverage, start, end, { allowWarnings: true });
    const tradesComplete = end >= start && covers(tradeCoverage, start, end, { allowWarnings: true });
    const rows = activity.filter(row => row.date >= start && row.date <= end);
    const sum = type => complete ? total(rows.filter(row => row.type === type)) : null;
    const ambiguous = rows.some(row => row.type === "transfer_unclassified");
    const deposits = ambiguous ? null : sum("deposit");
    const withdrawals = ambiguous ? null : sum("withdrawal");
    const net = deposits == null || withdrawals == null ? null : deposits + withdrawals;
    const tradeCapitalRisk = rows.some(row => row.type === "capital_adjustment");
    const capitalRisk = tradeCapitalRisk || coverage.some(range => inPeriod(range) && evidenceFor(range)?.capital_adjustment);
    const capitalVerified = end >= start && covers(capitalCoverage, start, end, { allowWarnings: true });
    const elapsed = opening ? (Date.parse(end) - Date.parse(opening.date)) / day : 0;
    const bridge = opening && Date.parse(start) - Date.parse(opening.date) <= 7 * day && (nextDate(opening.date) === start ||
        (covers(cashCoverage, nextDate(opening.date), end, { allowWarnings: true }) &&
         covers(capitalCoverage, nextDate(opening.date), end, { allowWarnings: true }) &&
         !coverage.some(range => range.to_date > opening.date && range.from_date < start && evidenceFor(range)?.capital_adjustment) &&
         !activity.some(row => row.date > opening.date && row.date < start &&
            ["capital_adjustment", "transfer_unclassified", "deposit", "withdrawal"].includes(row.type))));
    const profit = net != null && !capitalRisk && capitalVerified && bridge && opening.nav_cents != null && closing.nav_cents != null ?
        closing.nav_cents - opening.nav_cents - net : null;
    const weighted = profit == null || !elapsed ? null : opening.nav_cents + rows
        .filter(row => ["deposit", "withdrawal"].includes(row.type))
        .reduce((sum, row) => sum + row.cents * (Date.parse(end) - Date.parse(row.date)) / day / elapsed, 0);
    const gross = sum("dividend");
    const withholding = sum("tax");
    const netDividends = gross == null || withholding == null ? null : gross + withholding;
    const sectionReasons = (verified, section) => end < start ? ["no_ytd_valuation"] : verified ? [] :
        [...(!covers(coverage, start, end, { allowWarnings: true }) ? ["coverage_gap"] : []), section];
    const tradeReasons = sectionReasons(tradesComplete, "trade_coverage_unverified");
    const cashReasons = type => [...sectionReasons(complete, "cash_coverage_unverified"), ...(ambiguous ? ["ambiguous_transfers"] : []),
        ...(rows.some(row => row.type === type && (row.missing || row.cents == null)) ? ["missing_flow_fx"] : [])];
    const depositReasons = cashReasons("deposit");
    const withdrawalReasons = cashReasons("withdrawal");
    const netReasons = [...new Set([...depositReasons, ...withdrawalReasons])];
    const profitReasons = [...netReasons, ...(capitalRisk ? ["capital_adjustments"] : []),
        ...sectionReasons(capitalVerified, "capital_coverage_unverified").filter(code => !netReasons.includes(code)),
        ...(!opening || opening.nav_cents == null ? ["missing_opening_valuation"] : !bridge ? ["unverified_opening_bridge"] : []),
        ...(closing.nav_cents == null ? ["missing_closing_valuation"] : [])];
    const gapsFor = ranges => end >= start ? missingRanges(ranges, start, end) : [];
    const capitalGaps = gapsFor(capitalCoverage);
    const capitalIssues = [...new Set(coverage.filter(range => capitalGaps.some(gap =>
        range.from_date <= gap.to && range.to_date >= gap.from)).flatMap(range => {
        const evidence = evidenceFor(range);
        return evidence?.capital ? [] : evidence?.capital_issues ?? ["change_in_nav_legacy_unknown"];
    }))];
    return { start, end, complete, ambiguous, capital_risk: capitalRisk, opening_date: opening?.date ?? null,
        coverage_gaps: { cash_coverage_unverified: gapsFor(cashCoverage), trade_coverage_unverified: gapsFor(tradeCoverage),
            capital_coverage_unverified: capitalGaps, coverage_gap: gapsFor(coverage) },
        capital_issues: capitalIssues,
        unavailable_reasons: {
            deposits_cents: depositReasons,
            withdrawals_cents: withdrawalReasons,
            net_cents: netReasons,
            profit_cents: profitReasons,
            return_pct: [...profitReasons, ...(profit != null && !(weighted > 0) ? ["invalid_return_base"] : [])],
            realized_cents: [...tradeReasons, ...(tradeCapitalRisk ? ["capital_adjustments"] : []),
                ...(total(trades) == null ? ["missing_realized_data"] : [])]
        },
        deposits_cents: deposits, withdrawals_cents: withdrawals == null ? null : 0 - withdrawals,
        net_cents: net, profit_cents: profit, return_pct: weighted > 0 ? profit / weighted * 100 : null,
        realized_cents: tradesComplete && !tradeCapitalRisk ? total(trades) : null,
        realized_by_holding: tradesComplete && !tradeCapitalRisk ? trades.filter(row => row.conid && !row.missing) : [],
        gross_dividends_cents: gross, withholding_cents: withholding, net_dividends_cents: netDividends,
        average_dividends_cents: netDividends == null ? null : Math.round(netDividends / Number(end.slice(5, 7))) };
}

export async function investmentAnalytics(db, user, closing) {
    const config = await db.prepare("SELECT sync_zone FROM ibkr_connections WHERE user_id=?").bind(user).first();
    const year = new Intl.DateTimeFormat("en", { timeZone: config?.sync_zone ?? "UTC", year: "numeric" }).format(new Date());
    const start = `${year}-01-01`;
    const [opening, coverage, activity, trades] = await db.batch([
        db.prepare("SELECT date,nav_cents FROM ibkr_snapshots WHERE user_id=? AND date<? AND nav_cents IS NOT NULL ORDER BY date DESC LIMIT 1").bind(user, start),
        db.prepare("SELECT from_date,to_date,warnings,evidence FROM ibkr_coverage WHERE user_id=? ORDER BY from_date,to_date").bind(user),
        db.prepare(`SELECT t.date, CASE WHEN t.source_id LIKE 'transfer:%' OR t.type='corporate' THEN 'capital_adjustment' ELSE t.effective_type END AS type,
            SUM(t.eur_cents) AS cents,COUNT(*)-COUNT(t.eur_cents) AS missing
            FROM ibkr_effective_transactions t WHERE t.user_id=? AND t.cancelled=0 AND t.date<=? AND
            t.date>COALESCE((SELECT max(date) FROM ibkr_snapshots WHERE user_id=? AND date<? AND nav_cents IS NOT NULL),date(?,'-1 day')) AND
            (t.type IN ('deposit','withdrawal','transfer_unclassified','dividend','tax','corporate') OR t.source_id LIKE 'transfer:%')
            GROUP BY t.date,2
            UNION ALL
            SELECT date,'capital_adjustment',NULL,0 FROM ibkr_snapshots WHERE user_id=? AND date BETWEEN ? AND ?
                AND json_extract(detail,'$.performance.capital_adjustment')=1`).bind(user, closing.date, user, start, start, user, start, closing.date),
        db.prepare(`SELECT conid,SUM(json_extract(detail,'$.realized_cents')) AS cents,
            COUNT(*)-COUNT(json_extract(detail,'$.realized_cents')) AS missing FROM ibkr_transactions
            WHERE user_id=? AND date BETWEEN ? AND ? AND cancelled=0 AND source_id LIKE 'trade:%' AND type<>'conversion'
            AND COALESCE(json_extract(detail,'$.open_close'),'')<>'O' GROUP BY conid`).bind(user, start, closing.date)
    ]);
    return ytdMetrics({ start, closing, opening: opening.results[0], coverage: coverage.results,
        activity: activity.results, trades: trades.results });
}
