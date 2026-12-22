import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
// Wrangler bundles the backend source as ES modules; use that same format in Node.
register(`data:text/javascript,${encodeURIComponent(`
    let source;
    export function initialize(root) { source = root; }
    export function load(url, context, next) {
        return next(url, url.startsWith(source) && url.endsWith(".js")
            ? { ...context, format: "module" } : context);
    }
`)}`, { data: new URL("../src/", import.meta.url).href });
const { dashboardAssets, upcomingPayments } = await import("../src/lib/dashboard.mjs");
const { monthlyExpenses, receivedIncome } = await import("../src/lib/expenses.js");

const { monthlyDevelopment } = await import("../src/lib/monthly-development.mjs");

function fixture(t) {
    const sqlite = new DatabaseSync(":memory:");
    t.after(() => sqlite.close());
    const migrations = new URL("../migrations/", import.meta.url);
    for (const migration of readdirSync(migrations).filter(file => file.endsWith(".sql")).sort()) {
        sqlite.exec(readFileSync(new URL(migration, migrations), "utf8"));
    }
    sqlite.exec(`
        INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt)
        VALUES ('a','Alice','alice@example.test',1,0,0), ('b','Bob','bob@example.test',1,0,0);
    `);
    const db = {
        prepare(sql) {
            return { bind: (...args) => ({
                all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
                first: async () => sqlite.prepare(sql).get(...args) ?? null
            }) };
        },
        batch: statements => Promise.all(statements.map(statement => statement.all()))
    };
    return { sqlite, db };
}

test("tracked assets count inactive savings and use total NAV without adding brokerage cash", async t => {
    const { sqlite, db } = fixture(t);
    sqlite.exec(`
        INSERT INTO savings_goals(id,user_id,name,target_amount_cents,is_active)
        VALUES (1,'a','Vacation',10000,1),(2,'a','Reserve',30000,0),(3,'b','Private goal',40000,1);
        INSERT INTO savings_transactions(user_id,goal_id,transaction_type,amount_cents,transaction_date)
        VALUES ('a',1,'deposit',5000,'2026-01-02'),('a',1,'withdrawal',2000,'2026-01-07'),
               ('a',2,'deposit',7000,'2026-01-05'),('b',3,'deposit',9000,'2026-01-02');
        INSERT INTO ibkr_snapshots(user_id,date,nav_cents,detail) VALUES
          ('a','2026-01-02',20000,'{"nav_cents":20000,"cash_report_cents":5000,"holdings":[]}'),
          ('a','2026-01-05',null,'{"nav_cents":null}'),
          ('a','2026-01-07',22000,'{"nav_cents":22000,"cash_report_cents":7000,"holdings":[]}'),
          ('b','2026-01-07',90000,'{"nav_cents":90000}');
    `);
    const a = await dashboardAssets(db, "a");
    assert.equal(a.assets.total_cents, 32000);
    assert.equal(a.savings.total_current_balance_cents, 10000);
    assert.equal(a.savings.active_count, 1);
    assert.deepEqual(a.savings.goals.map(goal => goal.name), ["Vacation"]);
    assert.deepEqual(a.assets.portfolio_history.map(point => point.nav_cents), [20000, null, 22000]);
    const b = await dashboardAssets(db, "b");
    assert.equal(b.assets.total_cents, 99000);
    sqlite.exec(`
        DELETE FROM ibkr_snapshots WHERE user_id='b';
        INSERT INTO ibkr_connections(user_id,account_id,query_id,tracking_start)
        VALUES ('b','FIXTURE','1','2026-01-01');
    `);
    const partial = await dashboardAssets(db, "b");
    assert.equal(partial.assets.total_cents, 9000);
    assert.equal(partial.assets.partial, true);
    assert.deepEqual(partial.assets.portfolio_history, []);
});

test("monthly budget and payments use confirmed amounts, shared recurrence and signed transfers across years", async t => {
    const { sqlite, db } = fixture(t);
    sqlite.exec(`
      INSERT INTO savings_goals(id,user_id,name,target_amount_cents) VALUES (1,'a','Reserve',10000);
      INSERT INTO savings_transactions(user_id,goal_id,transaction_type,amount_cents,transaction_date)
      VALUES ('a',1,'deposit',5000,'2025-12-31'),('a',1,'withdrawal',3000,'2026-01-03');
      INSERT INTO income_sources(id,user_id,name,amount_cents,frequency) VALUES
        (1,'a','Salary',10000,'monthly'),(2,'b','Private salary',30000,'monthly');
      INSERT INTO income_source_versions(source_id,effective_date,name,amount_cents,currency,category,frequency,start_date,monthly_day,is_active)
      VALUES (1,'2025-12-31','Salary',10000,'EUR','salary','monthly','2025-12-31',0,1),
             (2,'2025-12-31','Private salary',30000,'EUR','salary','monthly','2025-12-31',0,1);
      INSERT INTO income_transactions(user_id,income_source_id,description,amount_cents,income_date,scheduled_date,expected_amount_cents)
      VALUES ('a',1,'Confirmed December',9500,'2026-01-02','2025-12-31',10000),
             ('a',null,'One-off',500,'2026-01-03',null,null);
      INSERT INTO expense_categories(id,user_id,name,name_key,icon,color) VALUES (1,'a','Housing','housing','house','blue');
      INSERT INTO fixed_expenses(id,user_id,name,category,amount_cents,frequency)
      VALUES (1,'a','Rent','Housing',6500,'monthly'),(2,'a','Subscription','Housing',300,'monthly');
      INSERT INTO fixed_expense_versions(source_id,effective_date,name,category_id,amount_cents,frequency,start_date,monthly_day,is_active)
      VALUES (1,'2025-12-20','Rent',1,6500,'monthly','2025-12-20',1,1),
             (2,'2025-12-20','Subscription',1,300,'monthly','2025-12-20',20,1);
      INSERT INTO fixed_expense_payments(source_id,user_id,scheduled_date,name,category_id,expected_amount_cents,actual_amount_cents,payment_date)
      VALUES (1,'a','2026-01-01','Rent',1,6500,6000,'2025-12-30');
      INSERT INTO everyday_expenses(user_id,description,category,amount_cents,expense_date)
      VALUES ('a','Grocery','Housing',1400,'2026-01-02');
      INSERT INTO ibkr_connections(user_id,account_id,query_id,tracking_start) VALUES ('a','FIXTURE','1','2026-01-02');
      INSERT INTO ibkr_transactions(user_id,source_id,date,type,eur_cents,observed_to,detail) VALUES
        ('a','cash:early','2026-01-01','deposit',25000,'2026-01-01','{}'),
        ('a','cash:withdrawal','2026-01-02','withdrawal',-1000,'2026-01-02','{}');
    `);
    const income = await receivedIncome(db, "a", "2026-01");
    assert.equal(income, 10000);
    const budget = await monthlyExpenses(db, "a", "2026-01", income);
    assert.equal(budget.fixed_cents, 6300);
    assert.equal(budget.everyday_cents, 1400);
    assert.equal(budget.savings_cents, -3000);
    assert.equal(budget.brokerage_transfer_cents, -1000);
    assert.equal(budget.available_cents, 6300);
    const history = await monthlyDevelopment(db, "a", "2026-03");
    assert.deepEqual(history.map(row => ({ ...row })), [
        { month: "2025-12", income_cents: 0, expenses_cents: 300, available_cents: -5300 },
        { month: "2026-01", income_cents: income, expenses_cents: budget.total_cents, available_cents: budget.available_cents },
        { month: "2026-02", income_cents: 0, expenses_cents: 6800, available_cents: -6800 },
        { month: "2026-03", income_cents: 0, expenses_cents: 6800, available_cents: -6800 }
    ]);
    assert.deepEqual(await monthlyDevelopment(db, "b", "2026-03"), []);
    const { upcoming, overdue } = await upcomingPayments(db, "a", "2026-01-02");
    assert.deepEqual(upcoming.map(row => [row.date, row.name, row.icon]), [
        ["2026-01-20", "Subscription", "house"], ["2026-01-31", "Salary", undefined]
    ]);
    assert.deepEqual(overdue.map(row => [row.date, row.name]), [["2025-12-20", "Subscription"]]);
});

test("development includes inactive months and withholds missing conversions or unclassified transfers", async t => {
    const { sqlite, db } = fixture(t);
    sqlite.exec(`
        INSERT INTO ibkr_connections(user_id,account_id,query_id,tracking_start) VALUES ('a','FIXTURE','1','2025-12-01');
        INSERT INTO ibkr_transactions(user_id,source_id,date,type,eur_cents,observed_to,detail) VALUES
            ('a','cash:deposit','2025-12-01','deposit',2000,'2025-12-01','{}'),
            ('a','cash:unknown','2026-02-01','transfer_unclassified',500,'2026-02-01','{}'),
            ('a','cash:no-rate','2026-03-01','withdrawal',null,'2026-03-01','{}'),
            ('a','cash:future','2026-04-01','deposit',900,'2026-04-01','{}');
    `);
    assert.deepEqual((await monthlyDevelopment(db, "a", "2026-03")).map(row => [row.month, row.available_cents]), [
        ["2025-12", -2000], ["2026-01", 0], ["2026-02", null], ["2026-03", null]
    ]);
});