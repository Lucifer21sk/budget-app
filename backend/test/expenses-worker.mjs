import assert from "node:assert/strict";

// Use only a Worker explicitly started with a disposable --persist-to directory.
const worker = process.env.EXPENSES_TEST_URL;
assert.equal(worker, "http://127.0.0.1:8794", "Point EXPENSES_TEST_URL to the isolated Worker on port 8794.");
const origin = worker;
const prefix = "/api/finance";
const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);
const nextDate = new Date(`${month}-01T00:00:00Z`);
nextDate.setUTCMonth(nextDate.getUTCMonth() + 1);
const next = nextDate.toISOString().slice(0, 7);
const nextDay = `${next}-01`;

async function call(path, { method = "GET", data, cookie, status = 200 } = {}) {
    const response = await fetch(worker + path, {
        method, headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        body: data === undefined ? undefined : JSON.stringify(data)
    });
    const raw = await response.text();
    if (status !== null) assert.equal(response.status, status, `${method} ${path}: ${raw}`);
    const body = JSON.parse(raw);
    return { body, response };
}

async function account(label) {
    const email = `${label.toLowerCase().replaceAll(" ", "-")}-${Date.now()}@example.test`;
    const password = "Local-fixture-8392";
    await call("/api/auth/sign-up/email", { method: "POST", data: { name: label, email, password } });
    const { response } = await call("/api/auth/sign-in/email", { method: "POST", data: { email, password } });
    return response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
}

await call(`${prefix}/expenses`, { status: 401 });
const user = await account("Expenses regression");
const other = await account("Isolation regression");
const req = async (path, method, data, status = 200, cookie = user) =>
    (await call(prefix + path, { method, data, status, cookie })).body;
const setup = () => req("/expenses/setup");
const monthly = (when = month) => req(`/expenses?month=${when}`);
const dashboard = () => req("/dashboard");
const fixed = (data, status = 201, cookie = user) => req("/fixed-expenses", "POST", data, status, cookie);
const payment = (data, status = 201, cookie = user) => req("/fixed-expenses/payments", "POST", data, status, cookie);

const initial = await Promise.all([setup(), setup()]);
assert.deepEqual(initial[0].categories, initial[1].categories);
assert.equal(initial[0].categories.length, 13);
const housing = initial[0].categories.find(item => item.name === "Housing");
const spare = initial[0].categories.find(item => item.name === "Travel");
const { category } = await req("/expenses/categories", "POST", { name: "Repairs", color: "blue", icon: "house" }, 201);
await req("/expenses/categories", "POST", { name: " repairs ", color: "blue", icon: "house" }, 409);
await req(`/expenses/categories/${category.id}`, "PATCH", { name: "Maintenance", color: "cyan", icon: "car" });
await req(`/expenses/categories/${category.id}`, "PATCH", { icon: "unsupported" }, 400);
await req(`/expenses/categories/${category.id}`, "PATCH", { archived: true }, 404, other);
await req(`/expenses/categories/${spare.id}`, "DELETE");
assert.ok(!(await setup()).categories.some(item => item.name === "Travel"));

await req("/income-transactions", "POST", { description: "Salary", amountCents: 245000, incomeDate: today }, 201);
const { goal } = await req("/savings/goals", "POST", { name: "Emergency fund", targetAmountCents: 10000 }, 201);
await req(`/savings/goals/${goal.id}/transactions`, "POST",
    { transactionType: "deposit", amountCents: 500, transactionDate: today }, 201);
assert.equal((await dashboard()).available_money_cents, 245000);

const sourceInput = { name: "Electricity", categoryId: housing.id, amountCents: 8000, startDate: `${month}-01`,
    frequency: "monthly", monthlyDay: 0 };
const { fixedExpense: source } = await fixed(sourceInput);
assert.equal((await req("/fixed-expenses")).fixedExpenses[0].id, source.id);
assert.equal(source.amount_cents, 8000);
await fixed({ ...sourceInput, name: "Blocked" }, 400, other);
await req(`/fixed-expenses/${source.id}`, "PATCH", { amountCents: 1 }, 404, other);
await fixed({ ...sourceInput, frequency: "daily" }, 400);
const { expense: daily } = await req("/everyday-expenses", "POST",
    { description: "Repair", categoryId: category.id, expenseDate: today, amountCents: 42500 }, 201);
await req(`/expenses/categories/${category.id}`, "PATCH", { archived: true });
assert.equal((await monthly()).everyday[0].category_id, category.id);
await req(`/expenses/categories/${category.id}`, "DELETE", undefined, 409);
await req("/everyday-expenses", "POST",
    { description: "Archived choice", categoryId: category.id, expenseDate: today, amountCents: 1 }, 400);
await req(`/everyday-expenses/${daily.id}`, "PATCH", { notes: "Keep archived category" });
await req(`/expenses/categories/${category.id}`, "PATCH", { archived: false });
await req(`/everyday-expenses/${daily.id}`, "PATCH", { expenseDate: nextDay });
assert.equal((await monthly()).everyday_cents, 0);
await req(`/everyday-expenses/${daily.id}`, "PATCH", { expenseDate: today });

let data = await monthly();
assert.equal(data.fixed_cents, 8000);
assert.equal(data.everyday_cents, 42500);
assert.equal(data.available_cents, 194500);
assert.equal((await dashboard()).available_money_cents, data.available_cents);
const scheduled = data.occurrences[0].scheduled_date;
const actual = { sourceId: source.id, scheduledDate: scheduled, paymentDate: nextDay, amountCents: 9500 };
await payment(actual, 404, other);
const race = await Promise.all([actual, actual].map(value =>
    call(`${prefix}/fixed-expenses/payments`, { method: "POST", data: value, cookie: user, status: null })));
assert.deepEqual(race.map(item => item.response.status).sort(), [201, 409]);
const receipt = race.find(item => item.response.status === 201).body.payment;
assert.equal((await monthly()).fixed_cents, 9500);
assert.equal((await monthly()).paid.length, 0);
assert.equal((await monthly(next)).fixed_cents, 8000);
assert.equal((await monthly(next)).paid[0].scheduled_date, scheduled);
await req(`/fixed-expenses/payments/${receipt.id}`, "PATCH", { amountCents: 6500, paymentDate: today });
assert.equal((await monthly()).fixed_cents, 6500);
assert.equal((await monthly()).paid[0].id, receipt.id);
await req(`/fixed-expenses/payments/${receipt.id}`, "DELETE", undefined, 404, other);
await req(`/fixed-expenses/payments/${receipt.id}`, "DELETE");
assert.equal((await monthly()).fixed_cents, 8000);
assert.equal((await monthly()).paid.length, 0);
await payment({ ...actual, amountCents: 8000 });
assert.equal((await monthly()).fixed_cents, 8000);
await req(`/fixed-expenses/payments/${receipt.id}`, "DELETE");
await payment({ ...actual, updateFutureAmount: true });
assert.equal((await monthly()).occurrences[0].expected_amount_cents, 8000);
assert.equal((await monthly(next)).fixed_cents, 9500);
await req(`/fixed-expenses/${source.id}`, "PATCH", { isActive: false });
assert.equal((await monthly()).fixed_cents, 9500);
assert.equal((await monthly(next)).fixed_cents, 0);
await req(`/fixed-expenses/${source.id}`, "DELETE");
assert.ok(!(await setup()).sources.some(item => item.id === source.id));
assert.equal((await req(`/fixed-expenses/${source.id}/payments`)).payments[0].id, receipt.id);
assert.equal((await req("/expenses/development")).months.at(-1).fixed_cents, 9500);
assert.equal((await dashboard()).available_money_cents, (await monthly()).available_cents);
await req(`/everyday-expenses/${daily.id}`, "DELETE");
assert.equal((await monthly()).everyday_cents, 0);
await req(`/expenses/categories/${category.id}`, "DELETE");
assert.deepEqual((await req(`/expenses?month=${month}`, "GET", undefined, 200, other)).occurrences, []);
assert.equal((await req("/savings/goals")).goals[0].current_balance_cents, 500);
await req("/investment-accounts");
await call("/api/auth/sign-out", { method: "POST", cookie: user, data: {} });
await call(`${prefix}/expenses`, { cookie: user, status: 401 });
console.log("Passed: isolated Worker expenses, category lifecycle and ownership, concurrent confirmations, shared budget, and regressions.");
