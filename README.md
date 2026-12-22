# budget-app
Personal finance tracker

For brokerage setup, see [Investments and IBKR Flex](IBKR.md).
For online hosting, owner setup, and main-branch deploys, see the [production deployment guide](DEPLOYMENT.md).

## Run locally

From the repository root, open a terminal in `backend`. Keep Better Auth
secrets in your ignored `.dev.vars`, then run:

```powershell
npm ci
npx wrangler d1 migrations apply budget-app-db --local
npm run dev
```

The migration chain initializes empty databases and safely upgrades existing
ones. The Worker serves the entire app at `http://127.0.0.1:8787`; no Live
Server is needed. Remove any outdated `BETTER_AUTH_URL` override or set it to
that exact origin.

The [income migration](backend/migrations/0001_income_confirmation.sql) retains
existing sources and received transactions. It initializes historical schedules
from each source's stored next-payment date, or its creation date if no date was
stored. Older linked transactions have no recorded scheduled date; they remain
received income but are not automatically matched to an occurrence.

### Income smoke test

1. Sign in, open **Income**, and create a €2,400 monthly salary. Expected income
   should increase without changing received income or the Dashboard budget.
2. Confirm one occurrence at €2,450. Check the pending list, transaction history,
   chart and Dashboard. For the next occurrence, choose **Update expected amount
   for future payments** and compare past and future months.
3. Add a one-time transaction, change its payment month, and delete it. Check the
   corresponding month totals and chart after each change.
4. Delete a confirmed transaction to reopen its scheduled occurrence, then
   archive the source and verify that other received payments remain in history.

## Expenses

Apply [the Expenses migration](backend/migrations/0002_expenses.sql) with
`npx wrangler d1 migrations apply budget-app-db --local` from `backend`. Do not
re-run the base schema or reset an existing database. Both Expenses and Dashboard
need this migration. Start the Worker and frontend as described above.

- A fixed occurrence is keyed by its source and scheduled date. The scheduled
  month reserves its expected amount until it is paid; confirmation replaces that
  deduction with the actual amount. History uses actual payment dates. Undo
  restores the original reservation without reverting any explicit future amount
  update. Everyday expenses use their transaction dates for both views.
- Source edits, deactivation, and archival take effect on the Worker’s current
  UTC date. Earlier schedule revisions are retained. Previously confirmed
  occurrences retain their snapshot even after a source edit or archival.
  Future amount updates start on the later of today and the day after the
  scheduled occurrence. An unconfirmed future occurrence is recalculated from
  the applicable source revision.
- The initial migration uses the stored next due date as the legacy recurrence
  anchor, or the creation date when absent. It preserves legacy expense values and
  does not invent confirmations. New expense inputs are EUR-only.
- Default categories are seeded once per user. Legacy labels keep their
  associations; archiving hides a category from new records but keeps it visible
  in history. Deleting a referenced category is prohibited.
- Available budget uses received income minus scheduled fixed and dated everyday
  expenses. The existing Savings and investment behavior is unchanged.

### Expense API

Paths are relative to `/api/finance`. All require an authenticated account.

| Path | Operations |
| --- | --- |
| `/expenses?month=YYYY-MM` | GET budget totals, scheduled occurrences, everyday entries and fixed payments made during the month |
| `/expenses/setup` | GET categories, source settings, and supported category icon/color choices |
| `/expenses/development` | GET historical fixed/everyday allocations through the current month |
| `/expenses/categories[/:id]` | POST new category, PATCH settings or archival, DELETE unused category |
| `/fixed-expenses[/:id]` | GET sources, POST source, PATCH effective-dated settings, DELETE to archive |
| `/fixed-expenses/:id/payments` | GET the source’s confirmed payment history |
| `/fixed-expenses/payments[/:id]` | POST confirmation, PATCH actual details, DELETE to undo |
| `/everyday-expenses[/:id]` | GET list (optional `month`), POST, PATCH and DELETE everyday transactions |

Use `categoryId` when creating or editing expense records. Legacy `category`
strings resolve to existing category names; they no longer create categories
implicitly. Expense amounts are in cents.

### Tests

Run `npm test` from `backend` with Node.js 22.13 or later for recurrence,
allocation, and in-memory migration tests. For authenticated integration tests,
initialize a disposable local D1 database by applying the migrations with
`--local --persist-to .wrangler/expenses-test`,
then start the Worker from the same directory:

```powershell
npx wrangler dev --local --persist-to .wrangler/expenses-test --port 8794 --var BETTER_AUTH_URL:http://127.0.0.1:8794
```

In another backend terminal set `$env:EXPENSES_TEST_URL='http://127.0.0.1:8794'`
and run `node test/expenses-worker.mjs`. It creates disposable test accounts:
do not point the command at your normal database.

## Application settings and export

Settings stores the theme, date display format and default chart period in the
owner's D1 preferences. System theme follows the browser. The reporting currency
is EUR; changing financial timezones is not supported. Existing accounting dates
and the Investments sync timezone are unchanged.

JSON exports include a schema version, export time, reporting currency and named
tables. For CSV, choose and download each table separately. Monetary fields ending
in `_cents` are integer minor units; investment amounts retain their original
currency and any stored EUR conversion. Unavailable values are JSON null or an empty
CSV field. CSV text is escaped and spreadsheet formulas are neutralized.

Date ranges are inclusive. Received income, confirmed fixed payments, everyday
expenses and savings/investment transactions use their recorded transaction or
payment dates. Fixed allocations use the scheduled date; all-time allocations run
through today. Investment snapshots use their observation date, and coverage
records are included if the statement range overlaps. Recurring income schedules
include their effective versions and expected amounts; confirmation records
include the original expectation when available. Categories, schedule histories,
and savings goals and their current balances are unfiltered reference tables.

Exports use the records already stored by the app. A historical valuation does not
imply that an associated holdings or cash snapshot was imported. Exports are limited
to 1,000 records per table and 2 MiB per download, with an additional workload limit
on fixed allocations. An oversized export is rejected rather than truncated.
Select a smaller range or download record types separately. Exports are for analysis
and portability; they are not restorable database backups.
