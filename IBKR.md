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
