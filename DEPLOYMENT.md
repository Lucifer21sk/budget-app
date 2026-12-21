# Deploy Budget App to Cloudflare Workers Free

One Worker serves the frontend and the API on the same origin. Static Assets
serve the JavaScript, CSS, and icons; the Worker handles the HTML entry point
and `/api` routes. No Live Server, custom domain, separate frontend host, or
always-on computer is required. Hash routes still work. No service worker
stores finance data for offline use.

## Local development

Use Node.js 22.13+ and run from `backend`. Keep your existing secrets in the
ignored `.dev.vars`; add `BETTER_AUTH_SECRET` if missing (at least 32 characters)
and `IBKR_TOKEN_KEY` for IBKR (32 bytes encoded as base64). Remove a stale
`BETTER_AUTH_URL` override or set it to `http://127.0.0.1:8787`. Do not change
an existing IBKR encryption key.

```powershell
npm ci
npx wrangler d1 migrations apply budget-app-db --local
npm run dev
```

Open `http://127.0.0.1:8787`. The local command only starts the app; migrate again
only when there are new migrations. The existing D1 binding and default local
storage are unchanged. The migration chain initializes both Better Auth and
the app on an empty database. Do not separately execute the old base schema.

## First production deployment

1. Use a Cloudflare account on **Workers Free** and enable its `workers.dev`
   subdomain in Workers & Pages. Run these commands from `backend` only when
   you are ready to create production resources:

   ```powershell
   npx wrangler login
   npx wrangler d1 create budget-app-production
   ```

2. In [Wrangler configuration](backend/wrangler.toml), paste the new database
   UUID into the production D1 binding, not the top-level binding. Set
   `env.production.vars.BETTER_AUTH_URL` to the actual HTTPS origin for
   `budget-app-api-production` on your assigned Workers subdomain, without a
   path. Both values are non-secret. Confirm the URL in **Domains & Routes**
   after deploy. Never substitute the development database.
3. Review, commit and merge to `main`. From a clean checkout of `main`:

   ```powershell
   npm run check:production
   npx wrangler d1 migrations list budget-app-production --env production --remote
   npx wrangler d1 migrations apply budget-app-production --env production --remote
   npm run deploy:production
   ```

   The deploy command runs the tests before uploading. The shell may return
   a generic 503 until the Worker has its runtime secret. No public sign-up
   is enabled in production, including during initial setup.
4. Generate separate random values in a private terminal. Do not reuse a local
   key, paste credentials into chat, or store secrets in the repo or GitHub.
   The first two secrets are permanent; only the setup token is temporary.

   ```powershell
   # Run twice: one unique value for each permanent secret.
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   # Generate the temporary owner setup token separately.
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"

   npx wrangler secret put BETTER_AUTH_SECRET --env production
   npx wrangler secret put IBKR_TOKEN_KEY --env production
   npx wrangler secret put ACCOUNT_SETUP_TOKEN --env production
   ```

5. Run the [owner setup script](backend/scripts/create-owner.ps1) with the actual
   origin shown in the dashboard. The password and token prompts are masked.

   ```powershell
   .\scripts\create-owner.ps1 -WorkerUrl 'https://<assigned-worker-origin>'
   npx wrangler secret delete ACCOUNT_SETUP_TOKEN --env production
   ```

   The endpoint claims a one-time D1 record and refuses to create any users
   once an account exists. If creation is interrupted, try signing in before
   retrying setup. A stuck claim is not automatically released; confirm that
   no user exists and that no request is in flight before reviewing the claim
   with the database administrator. Removing the temporary secret keeps the
   setup endpoint unavailable even with the original token.
6. On the assigned HTTPS URL, verify `/api/health`, that a signed-out request
   to `/api/finance/dashboard` returns 401, and that no sign-up control is present.
   Sign in and out on desktop and on an iPhone in Safari. Check navigation,
   charts, and modals; on iPhone, use **Share → Add to Home Screen** if desired.
   The installed app still needs an internet connection.

## Automatic deployments from GitHub

After the first manual deployment, connect **Lucifer21sk/budget-app** in the
production Worker's **Settings → Build** using [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).
Grant the Cloudflare GitHub app access to this repository only. Configure:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Non-production / preview builds | Disabled |
| Root directory | `backend` |
| Build command | `npm ci` |
| Deploy command | `npm run deploy:production` |
| Watch paths | Keep the default (all), covering both frontend and backend |

Use Workers Builds' managed deploy credential; this needs no GitHub Actions
secret. Runtime secrets stay on the Worker. Use reviewed pull requests to
`main`; run `npm test` before merging. The guarded deploy command verifies
`main`, the production config, and tests. Failed tests prevent publishing.

Migrations are **not** run by CI. Review each migration and test it against an
isolated D1 database. Apply a backward-compatible pending migration explicitly
before merging the code that needs it. Never re-run schema initialization or
restore a DB as part of routine deploys.

## IBKR and Free limits

Follow the [IBKR guide](IBKR.md), starting with **Test connection** using a
locally entered Flex token. The production Cron Trigger ticks every five
minutes, resumes bounded jobs, and queues daily refreshes only for accounts
that enable them, using each account's selected hour and time zone. A local
computer is not needed. The initial deploy does not move your local token or
financial data. Keep the existing key securely if you later restore an
encrypted production database.

At preparation time the [Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/)
include 100,000 Worker requests/day, 10 ms CPU per request and five Cron
Triggers per account; [Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
served without invoking the Worker are free. [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/)
includes 5 million rows read and 100,000 written daily, with a
[500 MB limit per database](https://developers.cloudflare.com/d1/platform/limits/).
Stay on Free, watch account usage, and split IBKR backfills into smaller ranges
if reports exceed CPU or size limits. No paid plan or add-on is required.

## Rollback, private backups, and optional data transfer

- For a code regression, select the last good version under **Deployments** or
  run `npx wrangler rollback <VERSION_ID> --env production`. This does not roll
  back SQL. Verify schema compatibility and fix/revert the change on `main`.
- Before a risky migration, record a
  [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
  bookmark (Free retains seven days). For an additional private backup, choose
  a path outside the repository and run
  `npx wrangler d1 export budget-app-production --env production --remote --output <private-path>`.
  Encrypt and restrict the backup; never put it in static assets or upload it
  to GitHub. Restore is a separate, destructive operation. Review the target and
  compare a recovered copy first.
- If you later decide to move local financial data, first initialize the
  **production** owner normally. Export only the intended financial rows to
  a private file, review their ownership and foreign-key dependencies, and
  map them to the new owner's ID. Rehearse on an isolated database, check counts
  and totals, back up production, and explicitly approve the import. Do not
  copy local passwords, sessions, auth tables, Flex tokens, key material, or
  synchronization jobs, and do not replay a full local dump against production.

## Verification commands

Run `npm test` from `backend`; deployment tests use isolated local Workers
and D1. For a bundle check without uploading anything, use
`npx wrangler deploy --env production --dry-run --outdir .wrangler/deploy-check`.
The guard intentionally fails until the real production binding and origin
are set. Verify real-device Safari and IBKR after the deployment you authorize.
