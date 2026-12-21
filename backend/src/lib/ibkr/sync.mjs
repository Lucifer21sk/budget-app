import { decryptToken } from "./credentials.mjs";
import { fillHistoricalRates } from "./fx.mjs";
import { FlexError, parseFlexReport } from "./report.mjs";
import { fetchFlex } from "./service.mjs";

const active = "status IN ('queued','waiting')";
const guard = "SELECT 1 FROM ibkr_jobs WHERE id=? AND user_id=? AND lease_id=? AND status IN ('queued','waiting')";

export function nextSync(hour, zone, now = Date.now()) {
    const format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit",
        minute: "2-digit", hourCycle: "h23", day: "2-digit" });
    const parts = time => Object.fromEntries(format.formatToParts(time).map(item => [item.type, item.value]));
    const local = parts(now);
    const target = hour * 60;
    const minutes = value => +value.hour * 60 + +value.minute;
    for (let cursor = Math.floor(now / 900_000) * 900_000 + 900_000; cursor <= now + 30 * 3_600_000; cursor += 900_000) {
        const next = parts(cursor);
        if ((minutes(local) < target || next.day !== local.day) && minutes(next) >= target) return cursor;
    }
    return now + 86_400_000;
}

export async function enqueue(db, userId, kind, settings = null, cipher = null) {
    return db.prepare(`
        INSERT INTO ibkr_jobs(user_id,kind,due,settings,token_cipher)
        SELECT ?,?,MAX(?,COALESCE((SELECT MAX(last_request)+6500 FROM ibkr_jobs WHERE user_id=?),0)),?,? WHERE 1
        ON CONFLICT DO NOTHING RETURNING id
    `).bind(userId, kind, Date.now(), userId, settings && JSON.stringify(settings), cipher).first();
}

export async function saveImport(db, job, report, fxRows, config, previous) {
    const args = [job.id, job.user_id, job.lease_id];
    const bindJson = data => {
        const json = JSON.stringify(data);
        if (new TextEncoder().encode(json).length > 700_000) {
            throw new FlexError("Report is too large to import atomically. Use a smaller Flex date range.");
        }
        return json;
    };
    const transactions = bindJson(report.transactions);
    const snapshots = bindJson(report.snapshots);
    const latest = report.snapshots.map(item => item.date).sort().at(-1) ?? null;
    const now = new Date().toISOString();
    const txRows = `
        SELECT ?,json_extract(value,'$.source_id'),json_extract(value,'$.date'),json_extract(value,'$.type'),
        json_extract(value,'$.conid'),json_extract(value,'$.eur_cents'),json_extract(value,'$.cancelled'),?,value
        FROM json_each(?) WHERE EXISTS (${guard})
    `;
    const activate = job.kind === "connect";
    const statements = [
        db.prepare(`
            UPDATE ibkr_jobs SET
                imported=(SELECT count(*) FROM json_each(?) j LEFT JOIN ibkr_transactions x
                    ON x.user_id=? AND x.source_id=json_extract(j.value,'$.source_id') WHERE x.source_id IS NULL),
                updated=(SELECT count(*) FROM json_each(?) j JOIN ibkr_transactions x
                    ON x.user_id=? AND x.source_id=json_extract(j.value,'$.source_id') WHERE x.detail<>j.value AND x.observed_to<=?),
                duplicates=(SELECT count(*) FROM json_each(?) j JOIN ibkr_transactions x
                    ON x.user_id=? AND x.source_id=json_extract(j.value,'$.source_id') WHERE x.detail=j.value OR x.observed_to>?)
            WHERE id=? AND user_id=? AND lease_id=? AND ${active}
        `).bind(transactions, job.user_id, transactions, job.user_id, report.to, transactions, job.user_id, report.to, ...args),
        db.prepare(`
            INSERT INTO ibkr_transactions(user_id,source_id,date,type,conid,eur_cents,cancelled,observed_to,detail) ${txRows}
            ON CONFLICT(user_id,source_id) DO UPDATE SET date=excluded.date,type=excluded.type,
                conid=excluded.conid,eur_cents=excluded.eur_cents,cancelled=excluded.cancelled,
                observed_to=excluded.observed_to,detail=excluded.detail
            WHERE ibkr_transactions.observed_to<=excluded.observed_to
                AND (ibkr_transactions.observed_to<>excluded.observed_to OR ibkr_transactions.detail<>excluded.detail)
        `).bind(job.user_id, report.to, transactions, ...args),
        db.prepare(`
            INSERT INTO ibkr_snapshots(user_id,date,nav_cents,detail)
            SELECT ?,json_extract(value,'$.date'),json_extract(value,'$.nav_cents'),value
            FROM json_each(?) WHERE EXISTS (${guard})
            ON CONFLICT(user_id,date) DO UPDATE SET nav_cents=excluded.nav_cents,
                detail=json_patch(ibkr_snapshots.detail,excluded.detail)
            WHERE ibkr_snapshots.detail<>json_patch(ibkr_snapshots.detail,excluded.detail)
        `).bind(job.user_id, snapshots, ...args),
        db.prepare(`
            INSERT INTO ibkr_coverage(user_id,from_date,to_date,warnings)
            SELECT ?,?,?,? WHERE EXISTS (${guard})
            ON CONFLICT(user_id,from_date,to_date) DO UPDATE SET warnings=excluded.warnings
        `)
            .bind(job.user_id, report.from, report.to, report.warnings, ...args),
        db.prepare(`
            INSERT INTO ibkr_fx(currency,requested_date,rate_date,rate)
            SELECT json_extract(value,'$.currency'),json_extract(value,'$.requested_date'),
                json_extract(value,'$.rate_date'),json_extract(value,'$.rate')
            FROM json_each(?) WHERE EXISTS (${guard}) ON CONFLICT DO NOTHING
        `).bind(bindJson(fxRows), ...args)
    ];
    if (activate && job.provider === "github") {
        statements.push(db.prepare(`
            INSERT INTO ibkr_connections(user_id,account_id,query_id,tracking_start,auto_sync,sync_hour,
                sync_zone,token_expires,next_sync,last_success,provider,github_connected)
            SELECT ?,?,'',?,?,?,?,?,?,?,'github',1 WHERE EXISTS (${guard})
            ON CONFLICT(user_id) DO UPDATE SET tracking_start=excluded.tracking_start,
                auto_sync=excluded.auto_sync,sync_hour=excluded.sync_hour,sync_zone=excluded.sync_zone,
                token_expires=excluded.token_expires,next_sync=excluded.next_sync,last_success=excluded.last_success,
                provider='github',github_connected=1
        `).bind(job.user_id, report.account, config.tracking_start, config.auto_sync, config.sync_hour,
            config.sync_zone, config.token_expires, config.auto_sync ? nextSync(config.sync_hour, config.sync_zone) : null,
            now, ...args));
    } else if (activate) {
        statements.push(db.prepare(`
            INSERT INTO ibkr_connections(user_id,account_id,token_cipher,query_id,history_query_id,
                tracking_start,auto_sync,sync_hour,sync_zone,token_expires,next_sync,last_success)
            SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (${guard})
            ON CONFLICT(user_id) DO UPDATE SET token_cipher=excluded.token_cipher,query_id=excluded.query_id,
                history_query_id=excluded.history_query_id,tracking_start=excluded.tracking_start,
                auto_sync=excluded.auto_sync,sync_hour=excluded.sync_hour,sync_zone=excluded.sync_zone,
                token_expires=excluded.token_expires,next_sync=excluded.next_sync,last_success=excluded.last_success
        `).bind(job.user_id, report.account, job.token_cipher, config.query_id, config.history_query_id,
            config.tracking_start, config.auto_sync, config.sync_hour, config.sync_zone, config.token_expires,
            config.auto_sync ? nextSync(config.sync_hour, config.sync_zone) : null, now, ...args));
    } else {
        statements.push(db.prepare(`
            UPDATE ibkr_connections SET last_success=? WHERE user_id=? AND EXISTS (${guard})
        `).bind(now, job.user_id, ...args));
    }
    if (job.provider === "github" && job.kind === "history" && job.requested_from) {
        statements.push(db.prepare(`
            UPDATE ibkr_jobs SET imported_from=?,imported_to=?
            WHERE id=? AND user_id=? AND lease_id=? AND ${active}
        `).bind(report.from, report.to, ...args));
    }
    statements.push(db.prepare(`
        UPDATE ibkr_jobs SET status='success',completed_at=?,report_date=?,lease_id=NULL,reference_code=NULL,
            token_cipher=NULL,settings=NULL,error=NULL,phase=NULL
        WHERE id=? AND user_id=? AND lease_id=? AND ${active}
    `).bind(now, latest ?? report.to, ...args));
    if (activate && job.provider !== "github" && !previous && (config.history_query_id ||
        Date.parse(report.to) - Date.parse(report.from) < 364 * 86_400_000)) {
        const override = config.history_query_id ? null : JSON.stringify({
            from: new Date(Date.parse(report.to) - 364 * 86_400_000).toISOString().slice(0, 10),
            to: report.to
        });
        statements.push(db.prepare(`
            INSERT INTO ibkr_jobs(user_id,kind,due,settings)
            SELECT ?,'history',?,? WHERE changes()=1 ON CONFLICT DO NOTHING
        `).bind(job.user_id, Date.now() + 6500, override));
    }
    await db.batch(statements);
}

export async function advanceJob(env, id, userId, request = fetch, source = "manual") {
    const db = env.DB;
    const now = Date.now();
    const lease = crypto.randomUUID();
    const job = await db.prepare(`
        UPDATE ibkr_jobs SET lease_id=?,lease_until=?,last_request=?,attempts=attempts+1
        WHERE id=? AND user_id=? AND ${active} AND due<=? AND lease_until<=? RETURNING *
    `).bind(lease, now + 90_000, now, id, userId, now, now).first();
    if (!job) return;
    const args = [id, userId, lease];
    const log = event => {
        if (env.APP_ENV !== "production") return;
        console.info("ibkr_flex", {
            versionId: env.CF_VERSION_METADATA?.id, source, jobId: job.id, attempt: job.attempts, ...event
        });
    };
    try {
        const previous = await db.prepare("SELECT * FROM ibkr_connections WHERE user_id=?").bind(userId).first();
        const config = job.settings ? { ...previous, ...JSON.parse(job.settings) } : previous;
        const cipher = job.token_cipher ?? previous?.token_cipher;
        if (!cipher || !config) throw new FlexError("Connect an IBKR account first.");
        if (job.attempts > 10 || now - Date.parse(job.started_at.replace(" ", "T") + "Z") > 7_200_000) {
            throw new FlexError("The Flex report timed out. Start a new synchronization.");
        }
        let token;
        try { token = await decryptToken(env.IBKR_TOKEN_KEY, userId, cipher); }
        catch { throw new FlexError("Worker token key is unavailable or changed. Replace the Flex token after configuring the key."); }
        const history = job.kind === "history";
        const query = history ? (config.history_query_id ?? config.query_id) : config.query_id;
        const result = await fetchFlex({ token, query, reference: job.reference_code, from: config.from, to: config.to }, request, log);
        if (result.reference) {
            await db.prepare(`
                UPDATE ibkr_jobs SET reference_code=?,status='waiting',due=?,lease_id=NULL,lease_until=0,error=NULL
                WHERE id=? AND user_id=? AND lease_id=? AND ${active}
            `).bind(result.reference, Date.now() + 6500, ...args).run();
            return;
        }
        let report;
        try { report = parseFlexReport(result.xml, { history }); }
        catch (error) {
            log({ category: "invalid_report", elapsedMs: Date.now() - now });
            if (error instanceof FlexError) throw error;
            throw new FlexError("IBKR returned malformed or unsupported Activity Flex XML.");
        }
        if (previous && previous.account_id !== report.account) {
            throw new FlexError("This report belongs to a different IBKR account. Use queries for the original account.");
        }
        if (job.kind === "test") {
            await db.prepare(`
                UPDATE ibkr_jobs SET status='success',completed_at=CURRENT_TIMESTAMP,report_date=?,
                    lease_id=NULL,reference_code=NULL,token_cipher=NULL,settings=NULL,error=NULL
                WHERE id=? AND user_id=? AND lease_id=? AND ${active}
            `).bind(report.to, ...args).run();
            return;
        }
        const fx = await fillHistoricalRates(db, report, request);
        await saveImport(db, job, report, fx, config, previous);
    } catch (error) {
        if (!(error instanceof FlexError)) log({ category: "unexpected_runtime_error", elapsedMs: Date.now() - now });
        const message = error instanceof FlexError ? error.message : "The report could not be saved. Existing data was kept; try again.";
        if (error instanceof FlexError && error.retry && job.attempts < 9) {
            await db.prepare(`
                UPDATE ibkr_jobs SET due=?,lease_id=NULL,lease_until=0,error=?
                WHERE id=? AND user_id=? AND lease_id=? AND ${active}
            `).bind(Date.now() + Math.min(120_000, 6500 * 2 ** (job.attempts - 1)), message, ...args).run();
        } else {
            await db.prepare(`
                UPDATE ibkr_jobs SET status='failed',completed_at=CURRENT_TIMESTAMP,lease_id=NULL,
                    token_cipher=NULL,settings=NULL,reference_code=NULL,error=?
                WHERE id=? AND user_id=? AND lease_id=? AND ${active}
            `).bind(message, ...args).run();
        }
    }
}

export async function runScheduledInvestments(env, request = fetch) {
    const db = env.DB;
    const now = Date.now();
    const pending = await db.prepare(`
        SELECT id,user_id FROM ibkr_jobs WHERE ${active} AND due<=? AND lease_until<=? ORDER BY due LIMIT 1
    `).bind(now, now).first();
    if (pending) {
        await advanceJob(env, pending.id, pending.user_id, request, "cron");
        return;
    }
    const due = await db.prepare(`
        SELECT user_id,sync_hour,sync_zone FROM ibkr_connections c
        WHERE auto_sync=1 AND token_cipher IS NOT NULL AND next_sync<=?
            AND NOT EXISTS (SELECT 1 FROM ibkr_jobs WHERE user_id=c.user_id AND ${active})
        ORDER BY next_sync LIMIT 1
    `).bind(now).first();
    if (!due) return;
    const job = await enqueue(db, due.user_id, "sync");
    if (!job) return;
    await db.prepare("UPDATE ibkr_connections SET next_sync=? WHERE user_id=? AND auto_sync=1")
        .bind(nextSync(due.sync_hour, due.sync_zone, now + 3_600_000), due.user_id).run();
    await advanceJob(env, job.id, due.user_id, request, "cron");
}
