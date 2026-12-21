import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { expenseTotals, fixedOccurrences } from "../src/lib/expense-allocation.mjs";
import { scheduledOn } from "../src/lib/recurrence.mjs";

const version = {
    source_id: 1, effective_date: "2026-01-01", start_date: "2026-01-01",
    category_id: 1, name: "Electricity", amount_cents: 8000, is_active: 1,
    frequency: "monthly", monthly_day: 31, end_date: null
};

test("reserves unpaid amounts, replaces with actual, and allocates early/late payments once", () => {
    const daily = [{ amount_cents: 42500 }];
    const income = 245000;
    const additionalFixed = [60000, 4000, 8000].map((amount, index) => ({
        ...version, source_id: index + 2, amount_cents: amount
    }));
    const versions = [version, ...additionalFixed];
    const allocated = payment => expenseTotals(fixedOccurrences(versions, payment ? [payment] : [], "2026-01"), daily, income);
    const receipt = {
        id: 1, source_id: 1, scheduled_date: "2026-01-31", expected_amount_cents: 8000,
        payment_date: "2026-02-01"
    };
    assert.deepEqual(allocated(), { fixed_cents: 80000, everyday_cents: 42500, total_cents: 122500, available_cents: 122500 });
    assert.equal(allocated({ ...receipt, actual_amount_cents: 8000 }).available_cents, 122500);
    assert.equal(allocated({ ...receipt, actual_amount_cents: 9500 }).available_cents, 121000);
    assert.equal(allocated({ ...receipt, actual_amount_cents: 6500 }).available_cents, 124000);
    assert.equal(allocated({ ...receipt, actual_amount_cents: null, payment_date: null }).available_cents, 122500);
    assert.equal(fixedOccurrences([], [receipt], "2026-02").length, 0);
    assert.equal(fixedOccurrences([], [{ ...receipt, scheduled_date: "2026-03-31", payment_date: "2026-02-01" }], "2026-02").length, 0);
});

test("recurrence clamps dates and does not drift across month or year boundaries", () => {
    const cases = [
        ["monthly", "2024-01-31", 31, ["2024-02-29", "2024-03-31"], ["2024-02-28", "2024-03-29"]],
        ["monthly", "2025-01-01", 0, ["2025-02-28", "2025-12-31", "2026-01-31"], ["2026-01-30"]],
        ["weekly", "2026-01-01", null, ["2026-01-08", "2026-01-15"], ["2026-01-09"]],
        ["biweekly", "2026-01-01", null, ["2026-01-15", "2026-01-29"], ["2026-01-08"]],
        ["quarterly", "2026-01-31", null, ["2026-04-30", "2026-07-31"], ["2026-03-31"]],
        ["yearly", "2024-02-29", null, ["2025-02-28", "2028-02-29"], ["2028-02-28"]]
    ];
    for (const [frequency, start_date, monthly_day, yes, no] of cases) {
        const source = { ...version, frequency, start_date, monthly_day };
        for (const date of yes) assert.ok(scheduledOn(source, date), `${frequency}: ${date}`);
        for (const date of no) assert.ok(!scheduledOn(source, date), `${frequency}: ${date}`);
        assert.ok(!scheduledOn({ ...source, end_date: start_date }, yes.at(-1)));
        assert.ok(!scheduledOn({ ...source, is_active: 0 }, yes.at(-1)));
        assert.ok(!scheduledOn(source, "2023-12-31"));
    }
    const weekly = { ...version, frequency: "weekly" };
    assert.deepEqual(fixedOccurrences([weekly], [], "2026-01").map(row => row.scheduled_date),
        ["2026-01-01", "2026-01-08", "2026-01-15", "2026-01-22", "2026-01-29"]);
});

test("effective dates preserve past expectations and reserved payment snapshots", () => {
    const revised = { ...version, effective_date: "2026-02-05", amount_cents: 9500, monthly_day: 5 };
    const archived = { ...revised, effective_date: "2026-03-01", is_active: 0 };
    const versions = [revised, archived, version];
    assert.equal(fixedOccurrences(versions, [], "2026-01")[0].expected_amount_cents, 8000);
    assert.deepEqual(fixedOccurrences(versions, [], "2026-02").map(row => [row.scheduled_date, row.expected_amount_cents]),
        [["2026-02-05", 9500]]);
    assert.deepEqual(fixedOccurrences(versions, [], "2026-03"), []);
    const snapshot = { source_id: 1, scheduled_date: "2026-03-05", expected_amount_cents: 9100, actual_amount_cents: null };
    assert.deepEqual(fixedOccurrences(versions, [snapshot], "2026-03"), [snapshot]);
});

function database() {
    const db = new DatabaseSync(":memory:");
    db.exec('CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES (\'u\');');
    db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
    return db;
}

const migration = readFileSync(new URL("../migrations/0002_expenses.sql", import.meta.url), "utf8");

test("fresh and populated migrations preserve data, category references and stable uniqueness", () => {
    const fresh = database();
    fresh.exec(migration);
    assert.equal(fresh.prepare("SELECT COUNT(*) AS n FROM expense_category_defaults").get().n, 13);
    fresh.close();

    const db = database();
    db.exec(`
        INSERT INTO fixed_expenses(user_id,name,category,amount_cents,frequency,next_due_date)
        VALUES ('u','Lease',' housing ',60000,'monthly','2025-01-31');
        INSERT INTO everyday_expenses(user_id,description,category,amount_cents,expense_date,notes)
        VALUES ('u','Repair','Workshop',3000,'2026-01-05','Original note');
    `);
    db.exec(migration);
    const source = db.prepare("SELECT * FROM fixed_expense_versions").get();
    const everyday = db.prepare("SELECT * FROM everyday_expenses").get();
    assert.equal(source.monthly_day, 31);
    assert.equal(source.amount_cents, 60000);
    assert.equal(everyday.notes, "Original note");
    assert.equal(db.prepare("SELECT name FROM expense_categories WHERE id=?").get(everyday.category_id).name, "Workshop");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixed_expense_payments").get().n, 0);
    assert.throws(() => db.prepare("DELETE FROM expense_categories WHERE id=?").run(everyday.category_id), /FOREIGN KEY/);
    const insert = db.prepare(`
        INSERT INTO fixed_expense_payments(user_id,source_id,scheduled_date,name,category_id,expected_amount_cents)
        VALUES ('u',1,'2026-01-31','Lease',?,60000)
    `);
    insert.run(source.category_id);
    assert.throws(() => insert.run(source.category_id), /UNIQUE/);
    db.exec(`
        UPDATE fixed_expense_payments SET actual_amount_cents=62000,payment_date='2026-02-02',
            future_amount_from='2026-02-01';
    `);
    const versions = db.prepare("SELECT * FROM fixed_expense_versions ORDER BY effective_date").all();
    assert.deepEqual(versions.map(row => row.amount_cents), [60000, 62000]);
    assert.equal(db.prepare("SELECT expected_amount_cents FROM fixed_expense_payments").get().expected_amount_cents, 60000);
    assert.equal(db.prepare("SELECT revision FROM fixed_expenses").get().revision, 1);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
});
