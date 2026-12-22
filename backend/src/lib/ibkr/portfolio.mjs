import { investmentAnalytics } from "./analytics.mjs";

function sumComplete(rows, field) {
    if (!rows || rows.some(item => item[field] == null)) return null;
    return rows.reduce((total, item) => total + item[field], 0);
}

export function brokerageBudgetRange(db, userId, start, end) {
    return db.prepare(`
            SELECT substr(t.date,1,7) AS month,
            COALESCE(SUM(CASE WHEN t.effective_type<>'transfer_unclassified' THEN t.eur_cents END),0) AS transfer_cents,
            COUNT(CASE WHEN t.effective_type<>'transfer_unclassified' AND t.eur_cents IS NULL THEN 1 END) AS unconverted,
            COUNT(CASE WHEN t.effective_type='transfer_unclassified' THEN 1 END) AS unclassified
        FROM ibkr_effective_transactions t JOIN ibkr_connections c ON c.user_id=t.user_id
        WHERE t.user_id=? AND t.effective_type IN ('deposit','withdrawal','transfer_unclassified') AND t.cancelled=0
            AND t.date BETWEEN ? AND ? AND t.date>=c.tracking_start
        GROUP BY month
    `).bind(userId, start, end);
}

export async function brokerageBudget(db, userId, month) {
    return await brokerageBudgetRange(db, userId, `${month}-01`, `${month}-31`).first()
        ?? { transfer_cents: 0, unconverted: 0, unclassified: 0 };
}

export async function portfolioOverview(db, userId) {
    const [valuation, flows] = await db.batch([
        db.prepare(`
            SELECT date,nav_cents,detail FROM ibkr_snapshots WHERE user_id=? ORDER BY date DESC LIMIT 1
        `).bind(userId),
        db.prepare(`
            SELECT effective_type AS type,SUM(eur_cents) AS cents,COUNT(*)-COUNT(eur_cents) AS missing
            FROM ibkr_effective_transactions WHERE user_id=? AND cancelled=0 AND effective_type IN ('deposit','withdrawal')
                AND date<=(SELECT max(date) FROM ibkr_snapshots WHERE user_id=?)
            GROUP BY effective_type
        `).bind(userId, userId)
    ]);
    const row = valuation.results[0];
    if (!row) return null;
    const snapshot = JSON.parse(row.detail);
    const positions = sumComplete(snapshot.holdings, "eur_cents");
    const cash = snapshot.cash_report_cents ??
        (snapshot.cash?.length ? sumComplete(snapshot.cash, "eur_cents") : null);
    const contributions = sumComplete(flows.results.map(flow => ({ cents: flow.missing ? null : flow.cents })), "cents");
    return {
        ytd: await investmentAnalytics(db, userId, row),
        valuation_date: row.date, portfolio_cents: snapshot.nav_cents, holdings_cents: positions,
        cash_cents: cash, net_contributions_cents: contributions,
        deposits_cents: flows.results.find(item => item.type === "deposit" && !item.missing)?.cents ??
            (flows.results.some(item => item.type === "deposit") ? null : 0),
        withdrawals_cents: flows.results.find(item => item.type === "withdrawal" && !item.missing)?.cents ??
            (flows.results.some(item => item.type === "withdrawal") ? null : 0),
        profit_cents: snapshot.performance?.profit_cents ?? null,
        total_return: snapshot.performance?.simple_return ?? null,
        performance: snapshot.performance ?? null,
        unrealized_cents: sumComplete(snapshot.holdings, "unrealized_cents"),
        valuation_fx_date: snapshot.nav_fx_date ?? null,
        holdings: snapshot.holdings ?? [], cash: snapshot.cash ?? []
    };
}

export async function portfolioHistory(db, userId) {
    const [points, flows, metrics, instruments] = await db.batch([
        db.prepare("SELECT date,nav_cents FROM ibkr_snapshots WHERE user_id=? ORDER BY date").bind(userId),
        db.prepare(`
            SELECT date, SUM(eur_cents) AS cents, COUNT(*)-COUNT(eur_cents) AS missing FROM ibkr_effective_transactions
            WHERE user_id=? AND effective_type IN ('deposit','withdrawal') AND cancelled=0 GROUP BY date ORDER BY date
        `).bind(userId),
        db.prepare(`
            SELECT substr(date,1,7) AS month,type,SUM(eur_cents) AS cents,COUNT(*)-COUNT(eur_cents) AS missing
            FROM ibkr_transactions WHERE user_id=? AND cancelled=0 AND type IN ('dividend','tax','reinvestment','fee','commission')
                AND (type<>'reinvestment' OR source_id LIKE 'trade:%')
            GROUP BY month,type
            UNION ALL
            SELECT substr(date,1,7) AS month,'trade_commission' AS type,
                SUM(json_extract(detail,'$.commission_eur_cents')) AS cents,
                COUNT(*)-COUNT(json_extract(detail,'$.commission_eur_cents')) AS missing
            FROM ibkr_transactions WHERE user_id=? AND cancelled=0 AND source_id LIKE 'trade:%'
                AND json_extract(detail,'$.commission') IS NOT NULL GROUP BY month
            ORDER BY month
        `).bind(userId, userId),
        db.prepare(`
            SELECT conid, MAX(json_extract(detail,'$.symbol')) AS symbol, MAX(json_extract(detail,'$.name')) AS name
            FROM ibkr_transactions WHERE user_id=? AND cancelled=0 AND conid IS NOT NULL
            GROUP BY conid ORDER BY symbol LIMIT 1000
        `).bind(userId)
    ]);
    let index = 0;
    let net = 0;
    let missing = false;
    const history = points.results.map(point => {
        while (flows.results[index]?.date <= point.date) {
            const flow = flows.results[index++];
            missing ||= Boolean(flow.missing);
            net += flow.cents ?? 0;
        }
        return { ...point, contributions_cents: missing || index === 0 ? null : net };
    });
    return { history, activity: metrics.results, instruments: instruments.results };
}
