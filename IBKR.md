# Investments: Interactive Brokers Flex

The app reads statements from one IBKR account. It cannot place orders or modify
brokerage records. It never needs a brokerage username or password.

## Client Portal setup

1. In **Performance & Reports → Flex Queries → Flex Web Service Configuration**,
   enable the service and generate a token. Choose its lifetime and optionally
   note the expiry date for the app. Generating a new token invalidates the old
   one. The app does not discover the expiry time or assume a lifetime. If you
   restrict the token by IP, verify that the restriction fits your Worker egress;
   this app does not provide a static IP.
2. Create an **Activity Flex Query** for **one account** (not a consolidated or
   model report). Set **Format: XML**. For the valuation query, start with **Last
   Business Day**; a longer rolling period is useful if it ends on a date with a
   closing valuation and remains within the report-size limit. Use a short
   rolling query for daily updates and a separate query for archival history.
3. Include the following sections; select **all fields** unless noted:

   | Section | Detail and required fields |
   | --- | --- |
   | Account Information | Select Account ID and Currency only. EUR base is recommended. Do not select personal contact or address fields. |
   | Net Asset Value (NAV) in Base | By report date, Report Date and Total |
   | Open Positions | **Summary** only; Report Date, Conid, Symbol, Description, asset class, listing exchange, currency, FX Rate to Base, position quantity, cost basis price and money, mark price, position value, FIFO unrealized P/L |
   | Cash Report | Closing cash totals (not securities/futures segment subdivisions), currency and ending cash; include individual currencies and Base Currency Summary if offered |
   | Trades | **Executions** only; Trade ID, Transaction ID, Original Trade ID, trade date/time, Conid, asset class, currency, buy/sell, quantity, trade price, proceeds, FX Rate to Base, IB Commission and currency, FIFO realized P/L, codes/notes |
   | Cash Transactions | All types, transaction ID, date/time, type, description, conid, currency, amount and FX Rate to Base; no summary/detail duplicates |
   | Change in NAV | Optional, **Realized & Unrealized** mode; opening and closing values, deposits/withdrawals, internal cash transfers, asset transfers, linking adjustments, realized P/L, FX translation |
   | Corporate Actions, Transfers, Transaction Fees | Optional, detail rows with IDs, dates, conid, amounts and currency where present |

4. For historical import, clone the query, set **Last 365 Calendar Days** (or a
   smaller range), and enter that second query ID. The first successful connection
   queues it. If no history query is supplied, the app requests up to 365 days
   with the valuation query after the first short valuation report. If the archive is large, use **Connection settings → Backfill
   history** for smaller date ranges. With no history query ID, date overrides
   use the valuation query. IBKR accepts at most 365 days per request, and the
   actual available archive depends on the account and report. Start with shorter
   ranges if IBKR rejects an archive or a Free Worker exceeds CPU limits.
5. In **Investments**, enter the token, query IDs, budget tracking start date,
   and optional daily hour and IANA time zone (e.g. `Europe/Berlin`). **Test
   connection** validates credentials and the valuation report without importing.
   **Connect account** validates and imports before marking the account connected.
   Test the history query via Backfill; it does not have to include valuation
   sections if only transactions are needed.

Official references: [Activity Flex setup](https://www.ibkrguides.com/clientportal/performanceandstatements/activityflex.htm),
[token setup](https://www.interactivebrokers.com/docs/web-api/flex-web-service/client-portal-configuration/enable-and-create-access-token),
[generation](https://www.interactivebrokers.com/docs/web-api/flex-web-service/using-flex-web-service/generate-the-report),
[retrieval](https://www.interactivebrokers.com/docs/web-api/api-reference/get-statement),
[request limits and error codes](https://ibkrguides.com/adminportal/performanceandstatements/flex3error.htm),
and [activity codes for cancellations, corrections, and reinvestment](https://www.ibkrguides.com/reportingreference/reportguide/codes_quarterly.htm).

## Local and production setup

From `backend`, with the existing Better Auth configuration in place:

```powershell
npm ci
npx wrangler d1 migrations apply budget-app-db --local
npm run dev
```

For local development set `IBKR_TOKEN_KEY` in the ignored `.dev.vars`, without
replacing the existing Better Auth variables. Generate a private random
32-byte base64 key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.
For production, follow the [deployment guide](DEPLOYMENT.md) and set
`npx wrangler secret put IBKR_TOKEN_KEY --env production`. Retain the
encryption key securely; replacing it requires re-entering the Flex token.
The frontend and API share the Worker origin locally and in production.

Do not put the key or Flex token in committed files, chat, logs, or diagnostics.
Tests use synthetic tokens with mocked IBKR responses. Production Worker
observability is disabled in this configuration because Flex requires tokens in
upstream request URLs. Do not collect credential-bearing outbound URLs with
external tracing proxies.

### Production connectivity diagnostics

The Worker sends HTTPS GET requests to IBKR's fixed Flex v3
[SendRequest](https://ibkrcampus.com/docs/web-api/api-reference/send-request)
and [GetStatement](https://ibkrcampus.com/docs/web-api/api-reference/get-statement)
endpoints with a User-Agent. It rejects HTTP redirects and does not use a
download URL returned in XML.

Deploy the reviewed change through the usual main-branch Workers Builds workflow
or run `npm run deploy:production` from a clean main checkout in the backend
directory. This change requires no migration or secret rotation. From that
directory, confirm the active version and start a live tail:

```sh
npx wrangler deployments status --env production
npx wrangler tail --env production --search ibkr_flex
```

In the Cloudflare dashboard, check that the production Worker's Cron Trigger
is `*/5 * * * *`. Compare the diagnostic `versionId` to the active deployment.
Persistent observability and outbound tracing stay disabled. Look only at the
custom `ibkr_flex` messages; do not share raw tail events.

Keep the tail open and run **Test connection** in Investments. The safe log
fields identify the job, attempt, source (`manual` or `cron`), operation,
elapsed milliseconds, and HTTP status when available. `http_redirect` is never
followed; `http_error` reports a non-success status. `ibkr_xml_error` reports
only a [documented IBKR error code](https://www.ibkrguides.com/complianceportal/complianceportal/version3errorcodes.htm)
or `unknown`. DNS and TLS are distinguished when recognizable details are
available; an opaque fetch failure may be `network_failure` or
`unexpected_runtime_error`. An HTTP success is not proof of a successful
connection: wait for the test job to reach **Success**.

Cron advances one due queued or waiting job per tick, including connection tests
without an established connection. Existing active jobs retain their persisted
state between deploys and resume when due and not leased, within their original
retry and age limits. Failed jobs do not restart: create a fresh test if the
previous one exhausted its retries. A successful test intentionally imports
zero records and creates no connection; use **Connect account** afterward.

## Production synchronization via GitHub Actions

The public `Lucifer21sk/budget-app` repository uses a dedicated `ibkr-sync.yml`
workflow on `main`. GitHub obtains Flex XML from the documented [v3 generation](https://www.interactivebrokers.com/docs/web-api/flex-web-service/using-flex-web-service/generate-the-report)
and [retrieval](https://www.interactivebrokers.com/docs/web-api/api-reference/get-statement)
endpoints, keeps it in memory, and sends it to the Budget App over HTTPS. It does
not receive a D1 credential. The Worker authenticates the callback, claims the job
for one configured owner, checks the expected IBKR account and requested dates,
then reuses the existing XML parser, FX calculations and atomic D1 import.
Cloudflare Cron reconciles known GitHub runs, expires stale jobs and removes expired nonces in this mode.
The direct-Worker instructions above are for legacy/local diagnosis, not production
credential setup. GitHub connectivity was independently tested for this repository;
IBKR's public Flex documentation does not guarantee access from specific hosting
providers. If IBKR refuses an origin or restricts a token, contact IBKR rather than
retrying through another hostname or proxy. Keep the token read-only for reporting.

### Configure before merging to main

1. In GitHub **Settings → Environments**, create **ibkr-production**, select
   **Selected branches and tags**, and allow only the `main` branch, with no tag
   rules. Do not require manual approvals for daily jobs. Keep write access
   limited to trusted collaborators; require review of workflow changes where
   available. Restrict allowed Actions to trusted actions; the production
   runner only uses a commit-pinned checkout and Python's standard library.
   Do not change repository visibility. See [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
2. Set **environment secrets** `IBKR_FLEX_TOKEN`, `IBKR_VALUATION_QUERY_ID`,
   `IBKR_HISTORICAL_QUERY_ID`, and `IBKR_SYNC_SECRET`. The first two reuse the
   names and values from the diagnostic. Move the reusable values into the
   protected environment and remove their repository-level copies when the
   diagnostic is no longer needed; the standalone diagnostic will then no
   longer have access to those credentials. Generate an independent 32-byte
   random secret as **64 lowercase hex characters** in a private local terminal:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   Store that same value in the Worker secret below. Never paste it into chat,
   source files, command arguments, or workflow inputs.
3. Create a short-lived fine-grained GitHub token for **only**
   `Lucifer21sk/budget-app` with repository permission **Actions: Read and write**
   (plus GitHub's automatic Metadata read). This is the minimum [workflow
   dispatch permission](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).
   Do not grant Contents write, D1 access, or organization permissions. The
   workflow's built-in token has only Contents read for checkout, and checkout
   does not persist it.
4. While signed in as the intended production owner, open
   `/api/finance/me` in the same browser and privately copy its `user.id`.
   Get the expected account ID directly from IBKR Client Portal; it must
   match the one-account Flex template and any already imported account.
   Run from the repository root, entering values only at the prompts:

   ```sh
   cd backend
   npx wrangler secret put IBKR_SYNC_OWNER_ID --env production
   npx wrangler secret put IBKR_SYNC_ACCOUNT_ID --env production
   npx wrangler secret put IBKR_SYNC_SECRET --env production
   npx wrangler secret put IBKR_GITHUB_DISPATCH_TOKEN --env production
   ```

   Do not rotate `BETTER_AUTH_SECRET` or `IBKR_TOKEN_KEY`. Existing direct
   connection ciphertext remains stored and is not used by the GitHub runner.
5. Apply the additive migration **before** merging or pushing to `main` if
   Workers Builds deploys automatically. Review the list first; the apply
   command applies all pending migrations for the named production database:

   ```sh
   npx wrangler d1 migrations list budget-app-production --env production --remote
   npx wrangler d1 migrations apply budget-app-production --env production --remote
   npm run check:production
   ```

   Then let the configured Workers Builds workflow deploy `main`, or run
   `npm run deploy:production` from a clean `main` checkout. Migration
   `0005_ibkr_github_sync.sql` only adds columns, indexes and a nonce table.
   For local migration testing, use `npx wrangler d1 migrations apply budget-app-db --local --persist-to .wrangler/ibkr-github-isolated`.

### Connect, synchronize, and recover

- **First import:** On Investments select **Connect and import**. Review the
  budget tracking start date, automatic toggle and time zone. The app considers
  the account connected only after a validated import. The form checks Worker
  configuration, not the validity of GitHub or IBKR credentials; any failure
  appears on the job. A rejected or ambiguous dispatch is never shown as an
  import.
- **Manual:** Select **Sync now** for the valuation query. Alternatively run
  **IBKR production sync** on GitHub Actions from `main` with the job ID blank
  after connecting. The app supplies a private job ID when it dispatches.
- **History:** Open **Settings → Backfill history** after connecting. Leave both
  dates blank to use the historical query's period, or enter a range up to 365
  days. Start with small ranges if a report is large. Historical backfill is
  explicit and never runs daily. Missing coverage remains visible; it is not
  interpolated. The configured budget date is unchanged by backfill.
- **Daily:** GitHub checks once per hour at minute 07 UTC. The Worker compares
  the persisted due time computed in the configured time zone (default
  08:00 Europe/Berlin), and skips if disabled, not due, or already processing.
  Claim and next-occurrence advancement are atomic; late checks do not enqueue
  multiple missed reports. Expect roughly 08:07 for the defaults when runners
  start promptly; scheduling is not exact. GitHub can delay, drop, or disable
  scheduled runs on [inactive public repositories](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
- **Failures:** Check the Investments job state and sanitized GitHub job logs.
  A timeout during dispatch leaves the same job queued to allow a late claim.
  Cron checks known GitHub run IDs and marks completed runs with no import as
  failed. Interrupted or unclaimed jobs without a conclusive result expire
  after 45 minutes (plus the next Worker Cron tick). Then initiate a new job instead of rerunning the same GitHub run
  ID. Upload retry uses a fresh nonce and returns success without rewriting an
  already completed job. A failed daily run does not retry the same daily
  occurrence; use **Sync now** or wait for the next daily window.
- **Renewal:** Replace the Flex token in the protected GitHub environment,
  update the optional expiry reminder in Investments, and use **Sync now**.
  Replace an expiring dispatch token with the same repository scope, using
  `wrangler secret put IBKR_GITHUB_DISPATCH_TOKEN --env production`. Rotate the
  HMAC secret on both sides during an idle window; mismatched versions fail
  closed. No financial records or encryption keys need to be removed.

### Free-tier estimate

Standard Linux GitHub-hosted runners are [free for public repositories](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
For comparison, GitHub Free includes 2,000 monthly minutes for private repos.
At one minute per check, 31 days are about 744 runner minutes, plus additional
minutes for the one daily import and manual/backfill runs. Even budgeting five
minutes for each daily import instead of one adds about 124 minutes; ten extra
manual jobs at five minutes each add 50. No artifacts or caches are uploaded.
GitHub minutes are shared with other workflows; check usage before changing
visibility or frequency. The app uses about 24 scheduled claim requests per day,
one normal upload, and up to 30 status checks per open page/job; the existing
Worker Cron runs 288 times daily. Report uploads are capped at 650,000 bytes.
An import uses a small number of indexed metadata queries, up to six FX lookups
and one atomic D1 batch, with row usage proportional to report size and related
index writes. [Workers Free](https://developers.cloudflare.com/workers/platform/limits/)
allows 100,000 requests/day and has a 10 ms CPU budget per invocation;
[D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) includes
5 million reads/day, 100,000 writes/day and 5 GB total storage, with
[500 MB per database](https://developers.cloudflare.com/d1/platform/limits/).
The byte cap does not guarantee that large or complex reports fit the CPU
limit. Use shorter ranges if an import exhausts resources and monitor other
application usage. No paid services are required or enabled.

### Oversized reports and failure callbacks

- The connectivity diagnostic allows **5 MiB (5,242,880 bytes)** because
  it only tests retrieval. The production runner and the Worker upload
  each cap XML at **650,000 bytes**. The parser also caps XML at 650,000
  JavaScript string units and 8,000 nodes, and rejects deeply nested XML.
  The importer caps each normalized JSON batch at **700,000 UTF-8 bytes**.
  These limits remain unchanged: the Worker still has to buffer, authenticate,
  parse, and normalize the report under its Free CPU and memory budgets.
- `report_retrieved` includes the response byte count. `response_too_large`
  logs the limit and the number of bytes read as a lower bound, usually
  650,001, not the full report size. No XML is uploaded when this happens.
- For routine sync, edit the existing valuation Flex template in IBKR Client
  Portal (no secret change if the query ID stays the same). Start with **Last
  7 Calendar Days** instead of 30, or shorten further if needed while retaining
  the required valuation, cash, positions, and transaction sections. Keep
  enough overlap for expected delays and corrections. Check **Imported
  periods and coverage** after the change; use historical backfill for any
  days missed during an outage or before the shorter window.
- For history, use explicit consecutive ranges (for example 1–7 and 8–14),
  and reduce only the windows that fail, down to one day if needed. The
  existing importer deduplicates overlapping records and records real coverage
  and valuation dates. IBKR supports paired [date overrides](https://www.interactivebrokers.com/docs/web-api/flex-web-service/using-flex-web-service/generate-the-report).
  Automatic historical splitting is not enabled: it would require persisted
  progress for each range, independent child-job retries, and a way to show
  partial completion without claiming the entire range succeeded. Putting
  recursive splitting inside a single five-minute workflow would not provide
  those guarantees.
- A retrieval error calls **POST `/api/service/ibkr/fail`**, not
  `/api/service/ibkr/report`. Look for **FailureCallback** in the run log.
  **204** confirms the failure was recorded; **401** indicates that signing
  was rejected; **409** means the callback did not match a running job or
  an already-recorded identical failure. A **404** means the route or its
  callback configuration is unavailable; verify the Worker host and deployment,
  the selected provider, and the callback owner/account/signing configuration.
  The runner retries 404, 429, network errors, and server errors with fresh
  signatures and nonces. Cron reconciliation still covers undelivered
  failures. Rotating the GitHub dispatch token does not affect incoming
  callback authentication.

### Historical dates, weekends, and IBKR 1003

The GitHub backfill form accepts calendar dates. For an explicit range, the
Worker keeps the selected dates and expands a Saturday/Sunday start back to
Friday and a Saturday/Sunday end forward to Monday. A single weekend day
therefore requests Friday–Monday, not an empty range. This preserves the
opportunity to import weekend cash transactions, deposits, dividends and
other activity. The job shows the selected dates and the planned or last
attempted IBKR range. If Monday is still in the future, wait for that weekday
and its statement; the app does not silently drop the weekend. Split long
ranges if the outward adjustment would exceed 365 calendar days.

IBKR documents [1003 as “Statement is not available”](https://ibkrguides.com/adminportal/performanceandstatements/flex3error.htm),
not as a holiday indicator. The app does not guess the account's statement
calendar from an exchange holiday calendar. For an explicit range, the
runner handles 1003 from either Flex operation by trying up to two
outward alternatives: first move the end one weekday later, then broaden
the start and try a later eligible end. All alternatives stay within the
365-day limit and never include future dates. The signed runner records the
effective dates before each request. When attempts are exhausted, the job
reports IBKR 1003 and recommends checking statement availability in Client
Portal. A range left blank uses the saved historical template; there are
no date overrides or automatic fallback ranges in that case. Daily
valuation sync does not use this logic.

Coverage and the job's **Returned** range record only the dates that IBKR
actually returned and the Worker imported. The UI flags a returned range
that does not contain the full selection. Wider attempted dates are not covered.
If returned dates do not include the full selected window, inspect the
coverage list and retry the missing dates when available. Neighboring
backfills may overlap; duplicate detection and corrections still use
the existing broker transaction IDs.

This feature adds nullable columns in `0006_ibkr_effective_range.sql`.
Existing jobs keep their selected dates and show no effective range if none
was stored. Before rollout, let any running historical jobs finish. From
the backend directory, review pending migrations and apply them before the
Worker build that reads the new columns:

```sh
npx wrangler d1 migrations list budget-app-production --env production --remote
npx wrangler d1 migrations apply budget-app-production --env production --remote
```

Deploy the Worker and workflow from the same revision before starting new
historical jobs. No credential changes are needed.

### Report rejected with HTTP 422

The Investments job shows a fixed code and an instruction, and the Worker
logs `ibkr_report_rejected` with the code and category only. A 422 is a
definitive rejection: the runner does not re-upload the report or file a
second failure callback. No raw fields or report contents are recorded.

In IBKR Client Portal, edit **Performance & Reports → Flex Queries → Activity
Flex Query**. Select **XML**, one account, the **actual Account ID** (not
Account Alias in place of Account ID), and no model subdivisions. Use
`yyyyMMdd` or `yyyy-MM-dd` for Date Format and a semicolon (or space) for the
Date/Time Separator. Keep the report period small; the statement needs
an available valuation on its end date (try **Last Business Day** to
diagnose a period that ends on a non-valuation date; use backfill to cover
any missed activity).

| Section in Client Portal | Fields and levels to include |
| --- | --- |
| Account Information | Account ID and **Currency** (account base currency). |
| Net Asset Value (NAV) in Base | **Report Date** and **Total** at account level, not NAV Change, percent change, or a model subtotal. |
| Open Positions | **Summary**. Include Report Date, Conid, Currency, Quantity, Level of Detail, Position Value, Close Price, Cost Price, Cost Basis, FX Rate to Base, and Unrealized P/L for holdings and analytics. |
| Cash Report | **Currency**, **Ending Cash**, and **Report Date**. Include the aggregate and per-currency totals; segment-only rows or **Ending Settled Cash** are not substitutes. |
| Trades | **Executions**; include Trade ID, Transaction ID, Original Trade ID (corrections), Trade Date or Date/Time, Currency, Buy/Sell, Proceeds or Trade Money, Conid, FX Rate to Base, and commission fields. Avoid using Orders or Closed Lots as execution rows. |
| Cash Transactions | All needed transaction types, with Transaction ID, Date/Time, Currency, Amount, Type, Description, and FX Rate to Base. Use detailed transactions, not summary rows. |

`*_MISSING` identifies an omitted section or required value; `*_FIELDS`
identifies an absent or invalid attribute. `*_SCHEMA` identifies an
unexpected report structure or row level. `VALUATION_DATE_MISMATCH` means
the closing NAV or a supplied cash/positions Report Date disagrees with
the statement end date. `XML_LIMIT` is separate from malformed XML and
can occur below the upload byte limit. Do not edit the report dates or fabricate a missing
valuation. Transactions-only history still does not require valuation
sections. If the template already matches this checklist, use the code on
the job to narrow the issue before changing any settings. Altering fields on
the same saved query does not require rotating the token or changing its ID.

## Investments dashboard calculations

The Investments header shows connection status and the last successful import.
Use the gear for synchronization, failure messages and backfills; use **View
transactions** beside Current holdings for the read-only transaction modal.

The portfolio chart uses the actual imported NAV observation dates on a
calendar axis. Transaction-coverage warnings do not hide NAV observations.
An explicit unavailable NAV or more than one week between observations
breaks the line; shorter closures remain connected without adding values.
Financial totals still require the appropriate statement coverage. The
Performance details modal lists the separate validation blockers for each
unavailable YTD metric.

- **YTD:** January 1 in the configured synchronization time zone through the
  latest imported valuation date. Activity is grouped by the dates in the
  statement, not by the personal budget tracking start. Continuous coverage
  without recorded import warnings is required for complete YTD activity.
- **Cash flows:** Gross deposits and gross withdrawals use only classified
  external cash movement. Net invested subtracts gross withdrawals. Missing
  EUR conversions or ambiguous transfers block the affected total.
- **Profit and return:** Use the latest reliable opening valuation in the
  seven days before January 1. When it predates December 31, require imported
  coverage through the intervening dates and no intervening external flows or
  identified capital adjustments. Profit is closing NAV less opening NAV
  and net external contributions. Modified Dietz divides that profit by
  opening NAV plus end-of-day, day-weighted external cash flows.
  The opening date is shown in Performance details; this is an estimate,
  not an exact time-weighted or IBKR-reported return. Detected asset transfers
  and corporate/capital adjustments block the cash-only profit and return
  rather than being ignored.
- **Realized P&L:** Sum IBKR FIFO realized amounts on imported closing
  executions, including partial closes and excluding canceled/corrected-out
  rows, FX executions and explicitly opening trades. Use the reported EUR
  conversion or historical FX when available. Do not subtract execution
  commissions again: IBKR nets them in FIFO realized P&L. Corporate adjustments
  that cannot be attributed conservatively block the account total.
- **Unrealized P&L:** Sum reported EUR unrealized P&L on currently open
  positions. Holding return divides it by absolute EUR cost basis when
  nonzero. Allocation divides market value by total holdings market value
  (excludes cash).
- **Dividends:** Net here means gross dividends plus imported signed withholding
  (including refunds), not withholding attributable to individual dividends.
  The monthly average uses every elapsed calendar month through the valuation
  date. The chart distinguishes a covered month with no activity from unknown
  activity. Reinvestment is separate and not counted as new contributed cash.

The production aggregate inspected during this change had no classified
external cash deposits or withdrawals, but did have unclassified transfers
with EUR amounts and bank-related wording. The stored entries do not prove
the original broker type or whether the transfers were external. Do not
reclassify by wording alone. Confirm **Cash Transactions** includes all
cash movement types, with Type, Description, Transaction ID, Date/Time,
Currency, Amount and FX Rate to Base. To validate realized P&L, include
**Trades → Executions**, Trade ID, Original Trade ID, Open/Close Indicator,
FIFO Realized P&L, Currency, FX Rate to Base, and commission fields. Use NAV
in Base for the December opening and current valuation, Open Positions at
Summary level, and include **Transfers**, **Corporate Actions**, and
**Change in NAV** (Asset Transfers and Linking Adjustments) to identify
possible non-cash capital adjustments. Missing optional sections cannot
prove that no adjustments occurred.

For incomplete records or missing fields, correct the Flex template and
reimport the affected dates using **Backfill history**, including the prior
December where needed. Imports reuse broker transaction IDs and the existing
correction rules; there is no destructive reconciliation or database migration.
Reimport also populates the newly retained execution fields. Transfers still
ambiguous after reimport should remain excluded from both contribution totals
and personal budget adjustments until verified against the source.

## Historical coverage and manual transfer reviews

The IBKR settings modal shows imported statements, observed valuations, and
trade and cash evidence separately. Expand a month to inspect actual report
dates, warning categories, missing or unverified dates, and related jobs.
Reimport the affected range with the existing historical query; weekend
expansion and duplicate protection still apply. Legacy imports retain their
original warning counts and dates, but did not store their warning categories
or section-level evidence. A zero legacy warning count does not prove that
the configured trade and cash sections were complete.

New imports distinguish omitted records (missing identity, date or amount,
or unsupported rows) from imported records with missing conversion, missing
realized P&L, or unresolved cash classification. Trade coverage plus reliable
execution P&L is required for realized P&L; a cash classification warning by
itself does not block it. Contributions and dividends require verified cash
coverage and the relevant converted amounts. Only contributions, total P&L,
and return depend on resolving the relevant ambiguous transfers. Total P&L
and return also require closing and opening valuations and verified capital
adjustments; reimport with **Change in NAV**, **Asset Transfers** and **Linking
Adjustments** to capture that evidence. Unrealized P&L uses the latest
complete holdings snapshot and its conversions.

Review Transfers exposes the original imported fields and the current
classification. An explicit confirmation shows the change to available money
and the affected month if the transaction is on or after the budget tracking
start date. A missing EUR conversion remains missing. A decision is tied to
one source record; changes to its financial identity or cancellation
invalidate it permanently until reviewed again, even if a later report
reverts the change. Removing a decision restores the source classification.
“Leave unclassified” records a review but does not make the transfer usable
as an external flow.

Before deploying the Worker, ensure no historical import is running and
review and apply the additive migration from the backend directory:

```sh
npx wrangler d1 migrations list budget-app-production --env production --remote
npx wrangler d1 migrations apply budget-app-production --env production --remote
```

Migration `0007_ibkr_reconciliation.sql` adds evidence storage, a review
table, an effective-transaction view and an invalidation trigger. It does
not classify any existing transfers or rewrite imported transactions.
Start with the unverified ranges shown in Historical coverage, not an
automatic full-year reimport. Review each ambiguous transfer against the
original IBKR statement before changing its classification.

### Checking remaining YTD blockers

Cash, execution and capital evidence are evaluated only through the latest
valuation, not through the end of the current month. An original ambiguous
transfer warning stays in the import record for audit; the coverage display
uses the current unresolved transactions to decide whether it still needs
attention. Verified overlapping statements can fill gaps left by legacy ones.

If capital coverage is still unavailable, first inspect a short Activity Flex
report privately in Client Portal. Confirm the account-level **Change in NAV**
row contains numeric **Asset Transfers** and **Linking Adjustments**, including
explicit zeros where there was no adjustment. The sync does not assume that
omitted fields mean zero. Run one targeted import and check the recorded
capital diagnostics before queuing any additional capital backfill. Legacy
records did not retain enough information to tell whether a section or a
specific field was missing.

## Accounting and data coverage

- D1 retains legacy manual investment records behind read-only APIs. They never
  contribute to IBKR totals or budget entries. No data migration invents a broker
  identity or deletes legacy records. A connection is bound to the first validated
  IBKR account; replacing credentials cannot silently switch it to another account.
- A report import updates overlapping IDs and date snapshots atomically. Explicit
  trade cancellations/amendments use the original trade ID. Missing rows in a later
  report are not presumed cancelled. Rows without reliable IDs or valid fields are
  skipped and counted as incomplete. Unsupported source labels are not treated as cash.
- Daily jobs store the reference and resume retrieval under a D1 lease. The
  schedule is one five-minute Cron Trigger and daily synchronization is opt-in.
  The local browser can advance a job without cron. Job history retains sanitized
  errors and reports the last imported valuation separately from sync completion.
- Household budget impact uses only recognizable external bank cash transfers in
  Cash Transactions on or after the configured start date. Deposits subtract;
  withdrawals add. Transfers with ambiguous labels remain visible but have no
  budget impact. Trades, dividends, DRIP, taxes, fees, FX, internal and noncash
  transfers never enter the budget. This rule is shared by Dashboard and Expenses.
  Missing EUR rates are flagged and not guessed. Disconnecting stops sync and
  removes credentials but does not rewrite prior budgets.
- Original decimals and currencies are preserved. EUR-base report conversions
  take priority; [Frankfurter](https://frankfurter.dev/) supplies and caches
  supported historical fallback rates, including a prior close within seven
  days for weekends/holidays. The UI shows date limitations. Closing brokerage cash
  is not an estimate of cash available for withdrawal.
- Imported contributions and dividend statistics are not lifetime totals. The
  simple report return is period-specific, not time-weighted, money-weighted or
  annualized. Profit/return are shown only when the necessary Change in NAV inputs
  and closing NAV agree. Trade commissions and cash charges are displayed
  separately, not added to realized profit. DRIP is identified only when the
  report explicitly labels a purchase; unmatched reinvestments, retained dividends,
  and reinvestment rates are not estimated. No valuation before the first
  imported snapshot is fabricated. Optional sections and unusual corporate actions
  may have incomplete reporting.
- Free-tier design: use one request per sync step, space requests by at least 6.5
  seconds per app user/token, limit retries, cap each XML response at 650 KB and
  each normalized batch at 700 KB, and batch D1 writes. These are app ceilings,
  not guarantees that large reports fit Free’s 10 ms CPU budget. Split large
  backfills into daily/weekly ranges before considering any infrastructure change.
  No paid API or subscription is required. See [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
  and [D1 limits and quotas](https://developers.cloudflare.com/d1/platform/pricing/).

## API

All paths start at `/api/finance/ibkr`, require authentication, and do not return
token plaintext, ciphertext, or Flex reference codes.

| Method and path | Purpose |
| --- | --- |
| GET `/` | Connection status, coverage, portfolio summary, current positions and cash, recent jobs |
| POST `/connection` | Queue validation/import, or validation only with `test: true` |
| DELETE `/connection` | Revoke local credentials and stop jobs without erasing imports |
| PATCH `/settings` | Tracking date, expiry reminder, historical query, and schedule |
| POST `/sync` | Queue latest import or a history query with optional `from`/`to` |
| POST `/sync/:id/advance` | Resume a due job when the page is open |
| GET `/history` | Observed valuations, imported contributions, monthly activity and instrument filter choices |
| GET `/transactions` | Read-only paginated history; `types`, `conid`, `from`, `to`, `page` |
| GET `/holdings/:conid` | Observed holding history and recent instrument transactions |

Run `npm test` with Node.js 22.13+ for synthetic XML, encryption, retry, lease,
migration and portfolio-budget tests. No live IBKR account was used to verify
these mappings; the first real validation is **Test connection** with your
locally configured token and query.
