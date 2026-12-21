import { fillHistoricalRates } from "./fx.mjs";
import { FlexReportError, flexReportDiagnostic, parseFlexReport } from "./report.mjs";
import { nextSync, saveImport } from "./sync.mjs";
import { historicalRanges } from "./history-range.mjs";

const active = "status IN ('queued','waiting')";
const maxAge = 45 * 60_000;
const uploadLimit = 650_000;
const signatureWindow = 5 * 60_000;
const encoder = new TextEncoder();
const githubActions = "https://api.github.com/repos/Lucifer21sk/budget-app/actions";
const failureMessages = {
    missing_secrets: "GitHub Actions is missing IBKR credentials.",
    token_expired: "The IBKR Flex token has expired. Update the GitHub secret.",
    credentials_rejected: "IBKR rejected the Flex credentials or query.",
    report_too_large: "The report exceeds 650,000 bytes. Shorten the valuation query in IBKR Client Portal, or choose a smaller historical range.",
    retrieval_failed: "GitHub Actions could not retrieve a valid IBKR report.",
    statement_unavailable_1003: "IBKR 1003: Statement is not available. Check the range in IBKR Client Portal; retry once closing statements are available or choose a smaller range with confirmed statement dates.",
    history_range_unavailable: "No eligible weekday range could be recorded for this backfill. Wait for the next statement or request a smaller range.",
    upload_failed: "GitHub Actions could not upload the report."
};

export const githubSelected = env => env.IBKR_SYNC_PROVIDER === "github";
export const githubOwner = (env, user) => githubSelected(env) && Boolean(user) && user === env.IBKR_SYNC_OWNER_ID;
const callbackReady = env => githubSelected(env) && /^[\w-]{1,128}$/.test(env.IBKR_SYNC_OWNER_ID ?? "") &&
    /^[A-Z0-9]{2,32}$/.test(env.IBKR_SYNC_ACCOUNT_ID ?? "") &&
    /^[0-9a-f]{64}$/.test(env.IBKR_SYNC_SECRET ?? "");
export const githubReady = env => callbackReady(env) && Boolean(env.IBKR_GITHUB_DISPATCH_TOKEN);

function githubHeaders(env) {
    return { Authorization: `Bearer ${env.IBKR_GITHUB_DISPATCH_TOKEN}`, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "BudgetApp-IBKR/1.0" };
}

export async function recoverGithubJobs(env, now = Date.now()) {
    await env.DB.batch([
        env.DB.prepare(`UPDATE ibkr_jobs SET status='failed', completed_at=CURRENT_TIMESTAMP,
            phase=NULL, lease_id=NULL, settings=NULL, error='Workflow did not complete in time. Start a new synchronization.'
            WHERE provider='github' AND ${active} AND due<=?`).bind(now),
        env.DB.prepare("DELETE FROM ibkr_sync_nonces WHERE expires<=?").bind(now)
    ]);
}

export async function reconcileGithubJobs(env, request = fetch, now = Date.now()) {
    await recoverGithubJobs(env, now);
    if (!githubReady(env)) return;
    const db = env.DB;
    const job = await db.prepare(`SELECT id,workflow_run FROM ibkr_jobs WHERE user_id=? AND provider='github'
        AND ${active} AND workflow_run IS NOT NULL AND COALESCE(phase,'')<>'importing' AND due<=?`)
        .bind(env.IBKR_SYNC_OWNER_ID, now + maxAge - 300_000).first();
    if (!job || !/^[1-9]\d{0,19}$/.test(job.workflow_run)) return;
    try {
        const response = await request(`${githubActions}/runs/${job.workflow_run}`, {
            headers: githubHeaders(env), redirect: "manual", signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            return;
        }
        const run = await response.json();
        if (run.status !== "completed") return;
        await db.prepare(`UPDATE ibkr_jobs SET status='failed',phase=NULL,completed_at=CURRENT_TIMESTAMP,
            settings=NULL,error='GitHub finished without a completed import. Review the workflow and start a new job.'
            WHERE id=? AND workflow_run=? AND ${active} AND COALESCE(phase,'')<>'importing'`)
            .bind(job.id, job.workflow_run).run();
    } catch {
        // A missing status response does not imply failure; the existing job can still complete.
    }
}

export async function dispatchGithubJob(env, user, kind, settings, request = fetch) {
    const db = env.DB;
    await recoverGithubJobs(env);
    // Retire direct work for the selected owner without deleting stored credentials.
    await db.prepare(`UPDATE ibkr_jobs SET status='cancelled', completed_at=CURRENT_TIMESTAMP, lease_id=NULL
        WHERE user_id=? AND provider='direct' AND ${active}`).bind(user).run();
    const effective = kind === "history" && settings?.from ? historicalRanges(settings.from, settings.to)[0] : null;
    const job = await db.prepare(`INSERT INTO ibkr_jobs(user_id,kind,due,settings,provider,requested_from,requested_to,effective_from,effective_to)
        VALUES(?,?,?,?,'github',?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`)
        .bind(user, kind, Date.now() + maxAge, settings ? JSON.stringify(settings) : null,
            settings?.from ?? null, settings?.to ?? null, effective?.from ?? null, effective?.to ?? null).first();
    if (!job) return null;
    try {
        const result = await request(`${githubActions}/workflows/ibkr-sync.yml/dispatches`, {
            method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
            headers: { ...githubHeaders(env), "Content-Type": "application/json" },
            body: JSON.stringify({ ref: "main", inputs: { job_id: String(job.id) }, return_run_details: true })
        });
        const refused = [400, 401, 403, 404, 422, 429].includes(result.status);
        if (result.status === 200) {
            const details = await result.json();
            if (Number.isSafeInteger(details.workflow_run_id) && details.workflow_run_id > 0) {
                await db.prepare("UPDATE ibkr_jobs SET workflow_run=? WHERE id=? AND status='queued' AND workflow_run IS NULL")
                    .bind(String(details.workflow_run_id), job.id).run();
            }
        } else await result.body?.cancel().catch(() => {});
        if (refused) await db.prepare(`UPDATE ibkr_jobs SET status='failed', completed_at=CURRENT_TIMESTAMP,
            settings=NULL,error='GitHub rejected the dispatch. Check workflow access and credentials.'
            WHERE id=? AND status='queued'`).bind(job.id).run();
    } catch {
        // A timeout or ambiguous result can still start a workflow. Never dispatch twice.
    }
    return job.id;
}

async function claim(env, run, body) {
    const { DB: db, IBKR_SYNC_OWNER_ID: user } = env;
    const now = Date.now();
    await recoverGithubJobs(env, now);
    if (body.jobId) {
        return db.prepare(`UPDATE ibkr_jobs SET status='waiting',phase='running',workflow_run=?,attempts=attempts+1
            WHERE id=? AND user_id=? AND provider='github' AND status='queued' AND due>?
            AND (workflow_run IS NULL OR workflow_run=?) AND NOT EXISTS
            (SELECT 1 FROM ibkr_jobs WHERE workflow_run=? AND id<>?)
            RETURNING id,kind,requested_from,requested_to`).bind(run, body.jobId, user, now, run, run, body.jobId).first();
    }
    const connection = await db.prepare(`SELECT next_sync,sync_hour,sync_zone FROM ibkr_connections
        WHERE user_id=? AND provider='github' AND github_connected=1 AND (?='manual' OR (auto_sync=1 AND next_sync<=?))`)
        .bind(user, body.source, now).first();
    if (!connection) return null;
    const insert = db.prepare(`INSERT INTO ibkr_jobs(user_id,kind,status,due,provider,trigger_source,phase,workflow_run,attempts)
        SELECT user_id,'sync','waiting',?,'github',?,'running',?,1 FROM ibkr_connections
        WHERE user_id=? AND provider='github' AND github_connected=1 AND (?='manual' OR (auto_sync=1 AND next_sync=?))
        ON CONFLICT DO NOTHING RETURNING id,kind,requested_from,requested_to`)
        .bind(now + maxAge, body.source, run, user, body.source, connection.next_sync);
    if (body.source === "manual") return insert.first();
    const [created] = await db.batch([insert, db.prepare(`UPDATE ibkr_connections SET next_sync=?
        WHERE user_id=? AND changes()=1`).bind(nextSync(connection.sync_hour, connection.sync_zone, now), user)]);
    return created.results[0] ?? null;
}

async function readBounded(request, limit) {
    if (Number(request.headers.get("content-length")) > limit) return null;
    const reader = request.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks = [];
    let length = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > limit) return null;
            chunks.push(value);
        }
    } finally { await reader.cancel().catch(() => {}); }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
}

const hexBytes = value => Uint8Array.from(value.match(/../g), pair => parseInt(pair, 16));
const hex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");

async function authenticate(env, request, action, bytes) {
    const timestamp = request.headers.get("x-sync-time") ?? "";
    const nonce = request.headers.get("x-sync-nonce") ?? "";
    const run = request.headers.get("x-sync-run") ?? "";
    const signature = request.headers.get("x-sync-signature") ?? "";
    const job = request.headers.get("x-sync-job") ?? "";
    const now = Date.now();
    if (!/^\d{13}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > signatureWindow ||
        !/^[0-9a-f]{32}$/.test(nonce) || !/^[1-9]\d{0,19}$/.test(run) ||
        !/^[0-9a-f]{64}$/.test(signature) || !/^(?:0|[1-9]\d{0,14})$/.test(job)) return null;
    const digest = hex(await crypto.subtle.digest("SHA-256", bytes));
    const key = await crypto.subtle.importKey("raw", hexBytes(env.IBKR_SYNC_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const message = encoder.encode(["ibkr-sync-v1", action, timestamp, nonce, run, job, digest].join("\n"));
    if (!await crypto.subtle.verify("HMAC", key, hexBytes(signature), message)) return null;
    const fresh = await env.DB.prepare("INSERT INTO ibkr_sync_nonces VALUES(?,?) ON CONFLICT DO NOTHING RETURNING nonce")
        .bind(nonce, Number(timestamp) + signatureWindow + 1).first();
    return fresh ? { run, job: Number(job) } : null;
}

async function failJob(db, job, message, phase) {
    return db.prepare(`UPDATE ibkr_jobs SET status='failed',completed_at=CURRENT_TIMESTAMP,
        phase=NULL,lease_id=NULL,settings=NULL,error=? WHERE id=? AND user_id=? AND workflow_run=?
        AND provider='github' AND phase=? AND status='waiting' RETURNING id`)
        .bind(message, job.id, job.user_id, job.workflow_run, phase).first();
}

export async function githubCallback(env, request, action, fxRequest = fetch) {
    if (!callbackReady(env) || new URL(request.url).protocol !== "https:" || !["claim", "report", "fail", "range"].includes(action)) {
        return new Response(null, { status: 404 });
    }
    if (!request.headers.has("x-sync-signature")) return new Response(null, { status: 401 });
    const db = env.DB;
    const bytes = await readBounded(request, action === "report" ? uploadLimit : 1024);
    if (!bytes) return new Response(null, { status: 413 });
    const auth = await authenticate(env, request, action, bytes);
    if (!auth) return new Response(null, { status: 401 });
    if (action !== "report") {
        let body;
        try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
        catch { return new Response(null, { status: 400 }); }
        if (action === "claim") {
            if (!["manual", "schedule"].includes(body?.source) || (auth.job && body.source !== "manual")) {
                return new Response(null, { status: 400 });
            }
            const job = await claim(env, auth.run, { jobId: auth.job, source: body.source });
            if (!job) return new Response(null, { status: 204 });
            if (job.kind === "history" && job.requested_from) {
                job.ranges = historicalRanges(job.requested_from, job.requested_to);
            }
            return Response.json({ job });
        }
        if (action === "range") {
            const job = await db.prepare(`SELECT requested_from,requested_to FROM ibkr_jobs
                WHERE id=? AND user_id=? AND workflow_run=? AND provider='github' AND kind='history'
                AND status='waiting' AND phase='running' AND due>?`)
                .bind(auth.job, env.IBKR_SYNC_OWNER_ID, auth.run, Date.now()).first();
            if (!job || !historicalRanges(job.requested_from, job.requested_to)
                .some(range => range.from === body?.from && range.to === body?.to)) return new Response(null, { status: 409 });
            const changed = await db.prepare(`UPDATE ibkr_jobs SET effective_from=?,effective_to=?
                WHERE id=? AND user_id=? AND workflow_run=? AND status='waiting' AND phase='running' AND due>? RETURNING id`)
                .bind(body.from, body.to, auth.job, env.IBKR_SYNC_OWNER_ID, auth.run, Date.now()).first();
            return new Response(null, { status: changed ? 204 : 409 });
        }
        if (!Object.hasOwn(failureMessages, body?.category)) return new Response(null, { status: 400 });
        const failed = await failJob(db, { id: auth.job, user_id: env.IBKR_SYNC_OWNER_ID, workflow_run: auth.run },
            failureMessages[body.category], "running");
        if (failed) return new Response(null, { status: 204 });
        // A retry after a lost response may confirm the already recorded failure.
        const recorded = await db.prepare(`SELECT id FROM ibkr_jobs WHERE id=? AND user_id=? AND workflow_run=?
            AND provider='github' AND status='failed' AND error=?`)
            .bind(auth.job, env.IBKR_SYNC_OWNER_ID, auth.run, failureMessages[body.category]).first();
        return new Response(null, { status: recorded ? 204 : 409 });
    }

    const lease = crypto.randomUUID();
    const job = await db.prepare(`UPDATE ibkr_jobs SET phase='importing',lease_id=?
        WHERE id=? AND user_id=? AND workflow_run=? AND provider='github' AND status='waiting' AND phase='running' AND due>?
        RETURNING *`).bind(lease, auth.job, env.IBKR_SYNC_OWNER_ID, auth.run, Date.now()).first();
    if (!job) {
        const complete = await db.prepare(`SELECT id FROM ibkr_jobs WHERE id=? AND user_id=? AND workflow_run=? AND status='success'`)
            .bind(auth.job, env.IBKR_SYNC_OWNER_ID, auth.run).first();
        return new Response(null, { status: complete ? 204 : 409 });
    }

    let report;
    try {
        let xml;
        try { xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { throw new FlexReportError("XML_INVALID"); }
        report = parseFlexReport(xml, { history: job.kind === "history" });
    } catch (error) {
        const { code, category, message } = flexReportDiagnostic(error);
        console.warn("ibkr_report_rejected", { code, category });
        await failJob(db, job, `[${code}] ${message}`, "importing");
        return Response.json({ code, category }, { status: 422 });
    }
    const previous = await db.prepare("SELECT * FROM ibkr_connections WHERE user_id=?").bind(job.user_id).first();
    if (report.account !== env.IBKR_SYNC_ACCOUNT_ID || (previous && previous.account_id !== report.account) ||
        (job.kind !== "connect" && !previous?.github_connected) ||
        (job.requested_from && (report.from < (job.effective_from ?? job.requested_from) ||
            report.to > (job.effective_to ?? job.requested_to)))) {
        await failJob(db, job, "The report account or date range did not match this job.", "importing");
        return new Response(null, { status: 422 });
    }
    try {
        const config = job.settings ? { ...previous, ...JSON.parse(job.settings) } : previous;
        const fx = await fillHistoricalRates(db, report, fxRequest);
        await saveImport(db, job, report, fx, config, previous);
    } catch {
        await failJob(db, job, "The report could not be imported. Try a smaller date range.", "importing");
        return new Response(null, { status: 422 });
    }
    const saved = await db.prepare("SELECT status FROM ibkr_jobs WHERE id=?").bind(job.id).first();
    return new Response(null, { status: saved?.status === "success" ? 204 : 409 });
}
