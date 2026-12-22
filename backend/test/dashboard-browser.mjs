import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const target = new URL(process.env.DASHBOARD_TEST_URL ?? "http://127.0.0.1:8787");
assert.ok(target.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname),
    "Dashboard fixtures can only be written to a local test Worker.");
const origin = target.origin;
const profile = resolve("backend/.wrangler/dashboard-edge-" + Date.now());
const browser = spawn(process.env.CHROMIUM_PATH ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", [
    "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--disable-background-networking",
    "--user-data-dir=" + profile, "about:blank"
], { windowsHide: true, stdio: "ignore" });
async function until(get, name) {
    for (let attempt=0;attempt<80;attempt++) {
        const value=await get();
        if (value) return value;
        await sleep(175);
    }
    throw Error("Timed out: " + name);
}
let socket;
try {
    const port=(await until(async()=>readFile(resolve(profile,"DevToolsActivePort"),"utf8").catch(()=>null),"browser port")).split("\n")[0];
    const tabs=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
    socket=new WebSocket(tabs.find(tab=>tab.type==="page").webSocketDebuggerUrl);
    await new Promise((ok,bad)=>{socket.onopen=ok;socket.onerror=bad;});
    let id=0;
    const commands=new Map();
    const seen=new Set();
    socket.onmessage=event=>{
        const msg=JSON.parse(event.data);
        if(msg.method==="Network.requestWillBeSent"&&msg.params.request.url.includes("/api/"))
            seen.add(new URL(msg.params.request.url).origin);
        if(!commands.has(msg.id))return;
        const {ok,bad}=commands.get(msg.id);
        commands.delete(msg.id);
        if(msg.error) bad(Error(msg.error.message)); else ok(msg.result);
    };
    const cmd=(method,params={})=>new Promise((ok,bad)=>{
        const request=++id;
        commands.set(request,{ok,bad});
        socket.send(JSON.stringify({id:request,method,params}));
    });
    const evaluate=async expression=>{
        const result=await cmd("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
        if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description??expression);
        return result.result.value;
    };
    const show=id=>evaluate(`Boolean(document.querySelector(${JSON.stringify(id)})?.getClientRects().length)`);
    const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const fill=(selector,value)=>evaluate(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);
    await cmd("Network.enable");
    await cmd("Page.navigate",{url:origin+"/#dashboard"});
    await until(()=>show("#show-register"),"local registration");
    await click("#show-register");
    await fill("#register-name","Dashboard browser fixture");
    await fill("#register-email","dashboard-edge-"+Date.now()+"@example.test");
    await fill("#register-password","fixture-password-7712");
    await evaluate("document.querySelector('#register-form').requestSubmit()");
    await until(()=>show("#available-money"),"signed-in dashboard");
    await until(()=>evaluate('document.querySelector("#available-money")?.textContent.includes("€")'), "empty dashboard");
    assert.equal(await evaluate('document.querySelector("[data-payments]").textContent.includes("No pending payments")'), true);
    await until(()=>evaluate('document.querySelector("[data-development-chart] [role=status]").textContent.includes("No monthly financial activity")'), "empty chart");

    await evaluate(`(async () => {
        const original = window.fetch;
        const root = "/api/finance/";
        const request = async (path, body) => {
            const response = await original(root + path, body && {
                method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
            });
            if (!response.ok) throw Error(path + ": " + response.status);
            return response.json();
        };
        const iso = date => date.toISOString().slice(0, 10);
        const offset = (days, date = new Date()) => iso(new Date(Date.parse(iso(date)) + 86400000 * days));
        const first = iso(new Date()).slice(0, 7) + "-01";
        const goal = (await request("savings/goals", { name: "Holiday fund", targetAmountCents: 50000 })).goal;
        await request("savings/goals/" + goal.id + "/transactions", {
            transactionType: "deposit", amountCents: 8000, transactionDate: offset(-200)
        });
        await request("savings/goals/" + goal.id + "/transactions", {
            transactionType: "withdrawal", amountCents: 1000, transactionDate: first
        });
        await request("income-transactions", { description: "Received pay", amountCents: 22000, incomeDate: first });
        const starts = offset(-2);
        await request("income-sources", { name: "Recurring pay", startDate: starts, frequency: "weekly", amountCents: 18000 });
        const setup = await request("expenses/setup");
        await request("everyday-expenses", {
            description: "Groceries", categoryId: setup.categories[0].id, amountCents: 5000, expenseDate: first
        });
        await request("fixed-expenses", {
            name: "Recurring bill", categoryId: setup.categories[0].id, amountCents: 1000, startDate: offset(1), frequency: "weekly"
        });
        const past = offset(-40);
        await request("everyday-expenses", {
            description: "Historical bill", categoryId: setup.categories[0].id, amountCents: 5000, expenseDate: past
        });
        const expected = await request("expenses?month=" + first.slice(0, 7));
        const normal = await request("dashboard?month=" + first.slice(0, 7));
        if (normal.available_money_cents !== expected.available_cents || normal.savings_transfer_cents !== -1000) {
            throw Error("Dashboard and Expenses budget diverged");
        }
        let failure = false;
        let calls = 0;
        window.dashboardFixture = { fail: value => failure = value, calls: () => calls };
        window.fetch = async (input, config) => {
            const path = new URL(input, location.origin).pathname;
            if (!path.startsWith(root + "dashboard")) return original(input, config);
            calls++;
            await new Promise(resolve => setTimeout(resolve, 200));
            if (failure) return Response.json({ error: "Fixture failure" }, { status: 503 });
            const response = await original(input, config);
            if (path !== root + "dashboard" || !response.ok) return response;
            const data = await response.json();
            const portfolio = [-205, -31, -8, -5, -2, -1].map((days, index) =>
                ({ date: offset(days), nav_cents: 190000 + index * 2000 }));
            data.assets = {
                ...data.assets, total_cents: 207000, valuation_date: offset(-1), tracks_brokerage: true,

                portfolio_history: portfolio
            };
            data.investments = { portfolio_cents: 200000, valuation_date: offset(-1),
                ytd: { return_pct: null, profit_cents: -1234 } };
            return Response.json(data);
        };
    })()`);
    await evaluate('location.hash="income"');
    await until(()=>show(".income-page"),"Income page");
    await evaluate('location.hash="dashboard"');
    await until(()=>evaluate('document.querySelector(".dash-load")?.textContent.includes("Loading")'), "loading state");
    const graph = 'Chart.getChart(document.querySelector("[data-development-chart] canvas"))';
    await until(()=>evaluate(`Boolean(window.Chart && ${graph})`), "monthly financial development chart");
    assert.equal(await evaluate('Object.keys(Chart.instances).length'), 2);
    assert.equal(await evaluate('document.querySelector("[data-savings-overview] [role=progressbar]").getAttribute("aria-valuenow")'), "14.0");
    assert.equal(await evaluate('document.querySelector("[data-investment-overview]").textContent.includes("Modified Dietz")'), true);
    assert.equal(await evaluate('document.querySelector("[data-investment-overview] dd").textContent'), "—");
    assert.equal(await evaluate('document.querySelector("[data-payments]").textContent.includes("Recurring bill")'), true);
    assert.equal(await evaluate('document.querySelector(".dash-overdue").textContent.includes("Overdue")'), true);
    assert.equal(await evaluate('document.querySelector(".dash-flow .dash-left").style.getPropertyValue("--width") !== ""'), true);

    const changePeriod = value => evaluate(`(() => {
        const select = document.querySelector("[data-development-chart] select");
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event("change"));
    })()`);
    for (const width of [1440,390]) {
        await cmd("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width===390 });
        for (const theme of ["light", "dark"]) {
            if (await evaluate("document.documentElement.dataset.theme") !== theme) await click("#theme-toggle");
                        for (const [value, count] of [["3",3],["6",6],["12",12],["all",null]]) {
                await changePeriod(value);
                if (count) assert.equal(await evaluate(`${graph}.data.labels.length`), count);
            }
            assert.equal(await evaluate('Object.keys(Chart.instances).length'), 2);
            assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
            assert.equal(await evaluate(`(() => {
                const cards = [...document.querySelectorAll(".dash-summary article")];
                return cards.every(card => {
                    const col = cards.filter(item => item.offsetTop === card.offsetTop);
                    const icon = card.querySelector(".summary-card-icon");
                    const svg = icon.querySelector("svg");
                    if (!svg) return false;
                    const a = icon.getBoundingClientRect(), b = svg.getBoundingClientRect();
                    return col.every(item => item.offsetHeight === card.offsetHeight) &&
                        Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < 1 &&
                        Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 1;
                });
            })()`), true, "aligned cards and centered icons");
            assert.equal(await evaluate(`(() => {
                const chart = ${graph};
                const last = chart.getDatasetMeta(0).data.length - 1;
                chart.tooltip.setActiveElements([{datasetIndex: 0, index: last}], {x: 100, y: 100});
                chart.update();
                return chart.tooltip.body[0].lines[0].includes("€") && chart.data.datasets[2].data.some(value => value < 0) && chart.scales.y.min < 0;
            })()`), true, "EUR tooltip and negative budget axis");
        }
    }

    const requests = await evaluate("dashboardFixture.calls()");
    const datasetBefore = await evaluate(`JSON.stringify(${graph}.data)`);
    await click('[data-month=previous]');
    await until(()=>evaluate('document.querySelector(".dash-load")?.textContent === ""'), "previous month");
    await click('[data-month=next]');
    await until(()=>evaluate('document.querySelector(".dash-load")?.textContent === ""'), "next month");
    await click('[data-month=next]');
    await until(()=>evaluate('document.querySelector(".dash-load")?.textContent === ""'), "future month");
    await click('[data-month=today]');
    await until(()=>evaluate('document.querySelector(".dash-load")?.textContent === ""'), "today");
    assert.equal(await evaluate("dashboardFixture.calls()"), requests + 4);
    assert.equal(await evaluate(`JSON.stringify(${graph}.data)`), datasetBefore);
    assert.equal(await evaluate('document.querySelector("[data-development-chart] select").value'), "all");
    for (const [selector, hash, page] of [
        ['[data-payments] a[href="#income"]', "#income", ".income-page"],
        ['[data-payments] a[href="#expenses"]', "#expenses", ".expenses-page"],
        ['.dash-link[href="#savings"]', "#savings", ".savings-page"],
        ['.dash-link[href="#investments"]', "#investments", ".investments-page"]
    ]) {
        await evaluate(`window.dashboardCanvases = [...document.querySelectorAll(".dashboard-v2 canvas")]`);
        await click(selector);
        await until(()=>show(page), hash);
        assert.equal(await evaluate("dashboardCanvases.every(canvas => !Chart.getChart(canvas))"), true);
        await evaluate('location.hash="dashboard"');
        await until(()=>evaluate(`Boolean(${graph})`), "dashboard return");
    }
    await evaluate("dashboardFixture.fail(true)");
    await click("[data-month=previous]");
    await until(()=>show(".dash-retry"),"month error");
    await evaluate("dashboardFixture.fail(false)");
    await click(".dash-retry");
    await until(()=>evaluate('document.querySelector(".dash-load")?.textContent === ""'), "retry success");
    await evaluate('location.hash="income"');
    await until(()=>show(".income-page"), "leave chart");
    await evaluate('dashboardFixture.fail(true); location.hash="dashboard"');
    await until(()=>show("[data-development-retry]"), "independent chart error");
    await evaluate("dashboardFixture.fail(false)");
    await click("[data-development-retry]");
    await until(()=>evaluate(`Boolean(${graph})`), "chart retry success");
    assert.deepEqual([...seen], [origin]);
    console.log("Passed: local Chromium Dashboard, 1440px and 390px, light/dark, real budgeting and recurrence endpoints, synthetic NAV, periods, tooltips, navigation, cleanup, loading, empty and retry.");
} finally {
    socket?.close();
    browser.kill();
}
