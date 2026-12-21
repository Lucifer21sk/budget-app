import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth.js";
import { readBody, validDate, validId } from "../lib/income.js";
import { encryptToken } from "../lib/ibkr/credentials.mjs";
import { advanceJob, enqueue, nextSync } from "../lib/ibkr/sync.mjs";
import { portfolioHistory, portfolioOverview } from "../lib/ibkr/portfolio.mjs";
import { dispatchGithubJob, githubOwner, githubReady, githubSelected } from "../lib/ibkr/github.mjs";
import { historicalRanges } from "../lib/ibkr/history-range.mjs";
import { historicalCoverage, listTransfers, reviewTransfer } from "../lib/ibkr/reconciliation.mjs";

const ibkr = new Hono();
ibkr.use("*", requireAuth);
ibkr.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
});

const jobFields = `id,kind,status,due,started_at,completed_at,report_date,imported,updated,duplicates,error,
    provider,trigger_source,phase,workflow_run,requested_from,requested_to,effective_from,effective_to,imported_from,imported_to`;
const active = "status IN ('queued','waiting')";
const types = ["deposit","withdrawal","buy","sell","dividend","tax","commission","fee","conversion",
    "reinvestment","corporate","other","internal","transfer_unclassified"];

ibkr.get("/coverage", async c => {
    const year = c.req.query("year");
    if (year && !/^20\d{2}$/.test(year)) return c.json({ error: "Invalid year." }, 400);
    const result = await historicalCoverage(c.env.DB, c.get("user").id, Number(year));
    return result ? c.json(result) : c.json({ error: "Invalid year." }, 400);
});

ibkr.get("/transfer-reviews", async c => {
    const filter = c.req.query("filter") ?? "unresolved";
    const page = Number(c.req.query("page") ?? 0);
    if (!["unresolved", "reviewed", "all"].includes(filter) || !Number.isInteger(page) || page < 0 || page > 10000) {
        return c.json({ error: "Invalid transfer filter." }, 400);
    }
    return c.json(await listTransfers(c.env.DB, c.get("user").id, filter, page));
});

ibkr.put("/transfer-reviews/:id", async c => {
    const body = await readBody(c);
    const id = c.req.param("id");
    if (!body || body.confirm !== true || !/^cash:[\w.:-]{1,80}$/.test(id)) {
        return c.json({ error: "Confirm the transfer classification before saving." }, 400);
    }
    const result = await reviewTransfer(c.env.DB, c.get("user").id, id, body.classification, body.revision);
    if (result === "ok") return c.json({ saved: true });
    return c.json({ error: result === "invalid" ? "Invalid classification." :
        "The transfer or budget settings changed, or the choice does not match the amount direction. Reload and review it again." },
    result === "invalid" ? 400 : 409);
});

function settings(body, github = false) {
    const query = github ? "" : body.queryId;
    const history = body.historyQueryId || null;
    const zone = body.timezone ?? (github ? "Europe/Berlin" : "UTC");
    const hour = body.hour ?? (github ? 8 : 12);
    const auto = body.autoSync ?? false;
    const expires = body.expires || null;
    if ((!github && (typeof query !== "string" || !/^\d{1,20}$/.test(query))) ||
        (history !== null && (typeof history !== "string" || !/^\d{1,20}$/.test(history))) ||
        !validDate(body.trackingStart) || (expires !== null && !validDate(expires)) ||
        typeof auto !== "boolean" || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
        typeof zone !== "string" || zone.length > 80) return null;
    try { new Intl.DateTimeFormat("en", { timeZone: zone }); }
    catch { return null; }
    return {
        query_id: query, history_query_id: history, tracking_start: body.trackingStart,
        auto_sync: +auto, sync_hour: hour, sync_zone: zone, token_expires: expires
    };
}

async function queueGithub(c, kind, config) {
    const user = c.get("user").id;
    if (!githubOwner(c.env, user) || !githubReady(c.env)) return c.json({ error: "GitHub synchronization is not configured for this user." }, 503);
    const id = await dispatchGithubJob(c.env, user, kind, config);
    if (!id) return c.json({ error: "A synchronization is already running." }, 409);
    return c.json({ job: await publicJob(c.env.DB, user, id) }, 202);
}

async function publicJob(db, user, id) {
    return db.prepare(`SELECT ${jobFields} FROM ibkr_jobs WHERE user_id=? AND id=?`).bind(user, id).first();
}

ibkr.get("/", async c => {
    const db = c.env.DB;
    const user = c.get("user").id;
    const [[connection, jobs, coverage], portfolio] = await Promise.all([
        db.batch([
            db.prepare(`
                SELECT CASE WHEN ? THEN github_connected ELSE token_cipher IS NOT NULL END AS connected,
                    CASE WHEN NOT ? THEN query_id END AS query_id,CASE WHEN NOT ? THEN history_query_id END AS history_query_id,tracking_start,
                    auto_sync,sync_hour,sync_zone,token_expires,next_sync,last_success
                FROM ibkr_connections WHERE user_id=?
            `).bind(githubSelected(c.env), githubSelected(c.env), githubSelected(c.env), user),
            db.prepare(`SELECT ${jobFields} FROM ibkr_jobs WHERE user_id=? ORDER BY id DESC LIMIT 20`).bind(user),
            db.prepare(`
                SELECT from_date,to_date,warnings FROM ibkr_coverage WHERE user_id=? ORDER BY from_date,to_date
            `).bind(user)
        ]),
        portfolioOverview(db, user)
    ]);
    const github = githubSelected(c.env);
    return c.json({ connection: connection.results[0] ?? null, jobs: jobs.results.filter(job =>
        !github || job.provider === "github" || !["queued", "waiting"].includes(job.status)),
        coverage: coverage.results, portfolio, provider: github ? "github" : "direct",
        syncReady: githubOwner(c.env, user) && githubReady(c.env) });
});

ibkr.get("/history", async c => c.json(await portfolioHistory(c.env.DB, c.get("user").id)));

ibkr.get("/transactions", async c => {
    const query = c.req.query();
    const page = Number(query.page ?? 1);
    const included = query.types ? query.types.split(",") : [];
    if (!validId(page) || page > 10000 || included.some(type => !types.includes(type)) ||
        (query.conid && !/^[\w.:-]{1,80}$/.test(query.conid)) ||
        (query.from && !validDate(query.from)) || (query.to && !validDate(query.to)) ||
        (query.from && query.to && query.from > query.to)) return c.json({ error: "Invalid transaction filter." }, 400);
    const predicates = ["user_id=?", "cancelled=0"];
    const args = [c.get("user").id];
    if (included.length) {
        predicates.push(`effective_type IN (${included.map(() => "?").join(",")})`);
        args.push(...included);
    }
    for (const [value, clause] of [[query.conid, "conid=?"], [query.from, "date>=?"], [query.to, "date<=?"]]) {
        if (value) { predicates.push(clause); args.push(value); }
    }
    const limit = 50;
    const { results } = await c.env.DB.prepare(`
        SELECT detail,effective_type FROM ibkr_effective_transactions WHERE ${predicates.join(" AND ")}
        ORDER BY date DESC,source_id DESC LIMIT ? OFFSET ?
    `).bind(...args, limit + 1, (page - 1) * limit).all();
    return c.json({ transactions: results.slice(0, limit).map(row => ({ ...JSON.parse(row.detail), type: row.effective_type })), more: results.length > limit });
});

ibkr.get("/holdings/:conid", async c => {
    const conid = c.req.param("conid");
    if (!/^[\w.:-]{1,80}$/.test(conid)) return c.json({ error: "Invalid contract ID." }, 400);
    const db = c.env.DB;
    const user = c.get("user").id;
    const [positions, activity] = await db.batch([
        db.prepare(`
            SELECT s.date,json_extract(h.value,'$.eur_cents') AS cents FROM ibkr_snapshots s,
            json_each(s.detail,'$.holdings') h WHERE s.user_id=? AND json_extract(h.value,'$.conid')=?
            ORDER BY s.date DESC LIMIT 366
        `).bind(user, conid),
        db.prepare(`
            SELECT detail FROM ibkr_transactions WHERE user_id=? AND conid=? AND cancelled=0
            ORDER BY date DESC,source_id DESC LIMIT 50
        `).bind(user, conid)
    ]);
    const totals = await db.prepare(`
        SELECT SUM(CASE WHEN type='dividend' THEN eur_cents END) AS dividends_cents,
            SUM(CASE WHEN type IN ('buy','sell') THEN json_extract(detail,'$.realized_cents') END) AS realized_cents
        FROM ibkr_transactions WHERE user_id=? AND conid=? AND cancelled=0
    `).bind(user, conid).first();
    return c.json({ ...totals, history: positions.results.reverse(), transactions: activity.results.map(row => JSON.parse(row.detail)) });
});

ibkr.post("/connection", async c => {
    const body = await readBody(c);
    if (!body) return c.json({ error: "Invalid connection settings." }, 400);
    if (githubSelected(c.env)) {
        const config = settings(body, true);
        if (!config || "token" in body || body.test) return c.json({ error: "Configure Flex credentials in GitHub and enter valid synchronization settings." }, 400);
        return queueGithub(c, "connect", config);
    }
    const config = settings(body);
    if (!config || typeof body.token !== "string" || !/^\d{8,48}$/.test(body.token.trim()) ||
        (body.test !== undefined && typeof body.test !== "boolean")) {
        return c.json({ error: "Enter a Flex token, numeric query IDs and valid dates and sync settings." }, 400);
    }
    const user = c.get("user").id;
    let cipher;
    try { cipher = await encryptToken(c.env.IBKR_TOKEN_KEY, user, body.token.trim()); }
    catch { return c.json({ error: "Set a valid IBKR_TOKEN_KEY Worker secret before connecting." }, 503); }
    const job = await enqueue(c.env.DB, user, body.test ? "test" : "connect", config, cipher);
    if (!job) return c.json({ error: "A synchronization is already running." }, 409);
    return c.json({ job: await publicJob(c.env.DB, user, job.id) }, 202);
});

ibkr.patch("/settings", async c => {
    const body = await readBody(c);
    const github = githubSelected(c.env);
    const config = body && settings(body, github);
    if (!config) return c.json({ error: "Invalid synchronization settings." }, 400);
    const user = c.get("user").id;
    if (github && !githubOwner(c.env, user)) return c.json({ error: "Synchronization is unavailable." }, 403);
    const result = await c.env.DB.prepare(`
        UPDATE ibkr_connections SET tracking_start=?,auto_sync=?,sync_hour=?,sync_zone=?,
            token_expires=?,next_sync=?,history_query_id=CASE WHEN ? THEN history_query_id ELSE ? END
        WHERE user_id=? AND ${github ? "github_connected=1" : "token_cipher IS NOT NULL"}
            AND NOT EXISTS (SELECT 1 FROM ibkr_jobs WHERE user_id=? AND ${active})
    `).bind(config.tracking_start, config.auto_sync, config.sync_hour, config.sync_zone, config.token_expires,
        config.auto_sync ? nextSync(config.sync_hour, config.sync_zone) : null, github, config.history_query_id, user, user).run();
    if (!result.meta.changes) return c.json({ error: "Connect an account or wait for the current synchronization to finish." }, 409);
    return c.json({ success: true });
});

ibkr.delete("/connection", async c => {
    const db = c.env.DB;
    const user = c.get("user").id;
    if (githubSelected(c.env)) {
        if (!githubOwner(c.env, user)) return c.json({ error: "Synchronization is unavailable." }, 403);
        if (await db.prepare(`SELECT id FROM ibkr_jobs WHERE user_id=? AND provider='github' AND ${active}`).bind(user).first()) {
            return c.json({ error: "Wait for the current synchronization to finish." }, 409);
        }
        await db.prepare(`UPDATE ibkr_connections SET github_connected=0,auto_sync=0,next_sync=NULL
            WHERE user_id=? AND NOT EXISTS (SELECT 1 FROM ibkr_jobs WHERE user_id=? AND provider='github' AND ${active})`)
            .bind(user, user).run();
        return c.json({ success: true });
    }
    await db.batch([
        db.prepare(`
            UPDATE ibkr_jobs SET status='cancelled',completed_at=CURRENT_TIMESTAMP,lease_id=NULL,
                token_cipher=NULL,settings=NULL,reference_code=NULL WHERE user_id=? AND ${active}
        `).bind(user),
        db.prepare("UPDATE ibkr_connections SET token_cipher=NULL,auto_sync=0,next_sync=NULL WHERE user_id=?").bind(user)
    ]);
    return c.json({ success: true });
});

ibkr.post("/sync", async c => {
    const body = await readBody(c);
    if (!body) return c.json({ error: "Invalid synchronization request." }, 400);
    const from = body.from || null;
    const to = body.to || null;
    if ((from || to) && (!validDate(from) || !validDate(to) || from > to ||
        Date.parse(to) - Date.parse(from) >= 365 * 86_400_000 || to > new Date().toISOString().slice(0, 10))) {
        return c.json({ error: "Choose an historical date range of at most 365 days." }, 400);
    }
    const user = c.get("user").id;
    const github = githubSelected(c.env);
    const connection = await c.env.DB.prepare(`SELECT ${github ? "github_connected" : "token_cipher IS NOT NULL"} AS connected FROM ibkr_connections WHERE user_id=?`)
        .bind(user).first();
    if (!connection?.connected) return c.json({ error: "Connect an IBKR account first." }, 409);
    const history = Boolean(from || body.history === true);
    if (github) {
        if (from && !historicalRanges(from, to).length) {
            return c.json({ error: "The weekday-adjusted range exceeds 365 days or ends in the future. Split long ranges or wait for the next weekday to include the weekend." }, 400);
        }
        return queueGithub(c, history ? "history" : "sync", from ? { from, to } : null);
    }
    const job = await enqueue(c.env.DB, user, history ? "history" : "sync", from ? { from, to } : null);
    if (!job) return c.json({ error: "A synchronization is already running." }, 409);
    return c.json({ job: await publicJob(c.env.DB, user, job.id) }, 202);
});

ibkr.get("/sync/:id", async c => {
    const id = Number(c.req.param("id"));
    if (!validId(id)) return c.json({ error: "Invalid synchronization ID." }, 400);
    const job = await publicJob(c.env.DB, c.get("user").id, id);
    return job ? c.json({ job }) : c.json({ error: "Synchronization not found." }, 404);
});

ibkr.post("/sync/:id/advance", async c => {
    const id = Number(c.req.param("id"));
    const user = c.get("user").id;
    if (!validId(id)) return c.json({ error: "Invalid synchronization ID." }, 400);
    if (!await publicJob(c.env.DB, user, id)) return c.json({ error: "Synchronization not found." }, 404);
    if (!githubSelected(c.env)) await advanceJob(c.env, id, user);
    return c.json({ job: await publicJob(c.env.DB, user, id) });
});

export default ibkr;
