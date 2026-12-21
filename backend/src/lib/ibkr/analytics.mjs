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
    const complete = end >= start && covers(coverage, start, end);
    const rows = activity.filter(row => row.date >= start && row.date <= end);
    const sum = type => complete ? total(rows.filter(row => row.type === type)) : null;
    const ambiguous = rows.some(row => row.type === "transfer_unclassified");
    const deposits = ambiguous ? null : sum("deposit");
    const withdrawals = ambiguous ? null : sum("withdrawal");
    const net = deposits == null || withdrawals == null ? null : deposits + withdrawals;
    const capitalRisk = rows.some(row => row.type === "capital_adjustment");
    const elapsed = opening ? (Date.parse(end) - Date.parse(opening.date)) / day : 0;
    const bridge = opening && Date.parse(start) - Date.parse(opening.date) <= 7 * day && (nextDate(opening.date) === start ||
        (covers(coverage, nextDate(opening.date), end) && !activity.some(row => row.date > opening.date && row.date < start &&
            ["capital_adjustment", "transfer_unclassified", "deposit", "withdrawal"].includes(row.type))));
    const profit = net != null && !capitalRisk && bridge && opening.nav_cents != null && closing.nav_cents != null ?
        closing.nav_cents - opening.nav_cents - net : null;
    const weighted = profit == null || !elapsed ? null : opening.nav_cents + rows
        .filter(row => ["deposit", "withdrawal"].includes(row.type))
        .reduce((sum, row) => sum + row.cents * (Date.parse(end) - Date.parse(row.date)) / day / elapsed, 0);
    const gross = sum("dividend");
    const withholding = sum("tax");
    const netDividends = gross == null || withholding == null ? null : gross + withholding;
    const coverageReasons = [];
    if (end < start) coverageReasons.push("no_ytd_valuation");
    else if (!complete) {
        if (!covers(coverage, start, end, { allowWarnings: true })) coverageReasons.push("coverage_gap");
        if (coverage.some(range => range.warnings && range.from_date <= end && range.to_date >= start)) {
            coverageReasons.push("coverage_warnings");
        }
    }
    const cashReasons = type => [...coverageReasons, ...(ambiguous ? ["ambiguous_transfers"] : []),
        ...(rows.some(row => row.type === type && (row.missing || row.cents == null)) ? ["missing_flow_fx"] : [])];
    const depositReasons = cashReasons("deposit");
    const withdrawalReasons = cashReasons("withdrawal");
    const netReasons = [...new Set([...depositReasons, ...withdrawalReasons])];
    const profitReasons = [...netReasons, ...(capitalRisk ? ["capital_adjustments"] : []),
        ...(!opening || opening.nav_cents == null ? ["missing_opening_valuation"] : !bridge ? ["unverified_opening_bridge"] : []),
        ...(closing.nav_cents == null ? ["missing_closing_valuation"] : [])];
    return { start, end, complete, ambiguous, capital_risk: capitalRisk, opening_date: opening?.date ?? null,
        unavailable_reasons: {
            deposits_cents: depositReasons,
            withdrawals_cents: withdrawalReasons,
            net_cents: netReasons,
            profit_cents: profitReasons,
            return_pct: [...profitReasons, ...(profit != null && !(weighted > 0) ? ["invalid_return_base"] : [])],
            realized_cents: [...coverageReasons, ...(capitalRisk ? ["capital_adjustments"] : []),
                ...(total(trades) == null ? ["missing_realized_data"] : [])]
        },
        deposits_cents: deposits, withdrawals_cents: withdrawals == null ? null : -withdrawals,
        net_cents: net, profit_cents: profit, return_pct: weighted > 0 ? profit / weighted * 100 : null,
        realized_cents: complete && !capitalRisk ? total(trades) : null,
        realized_by_holding: complete && !capitalRisk ? trades.filter(row => row.conid && !row.missing) : [],
        gross_dividends_cents: gross, withholding_cents: withholding, net_dividends_cents: netDividends,
        average_dividends_cents: netDividends == null ? null : Math.round(netDividends / Number(end.slice(5, 7))) };
}

export async function investmentAnalytics(db, user, closing) {
    const config = await db.prepare("SELECT sync_zone FROM ibkr_connections WHERE user_id=?").bind(user).first();
    const year = new Intl.DateTimeFormat("en", { timeZone: config?.sync_zone ?? "UTC", year: "numeric" }).format(new Date());
    const start = `${year}-01-01`;
    const [opening, coverage, activity, trades] = await db.batch([
        db.prepare("SELECT date,nav_cents FROM ibkr_snapshots WHERE user_id=? AND date<? AND nav_cents IS NOT NULL ORDER BY date DESC LIMIT 1").bind(user, start),
        db.prepare("SELECT from_date,to_date,warnings FROM ibkr_coverage WHERE user_id=? ORDER BY from_date,to_date").bind(user),
        db.prepare(`SELECT t.date, CASE WHEN t.source_id LIKE 'transfer:%' OR t.type='corporate' THEN 'capital_adjustment' ELSE t.type END AS type,
            SUM(t.eur_cents) AS cents,COUNT(*)-COUNT(t.eur_cents) AS missing
            FROM ibkr_transactions t WHERE t.user_id=? AND t.cancelled=0 AND t.date<=? AND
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
