import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const target = new URL(process.env.SETTINGS_TEST_URL ?? "http://127.0.0.1:8787");
assert.ok(target.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname),
    "Settings fixtures can only be written to a local test Worker.");
const origin = target.origin;
const profile = resolve("backend/.wrangler/settings-edge-" + Date.now());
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
    const endpoint = "http://127.0.0.1:" + port;
    const tabs = await (await fetch(endpoint + "/json/list")).json();
    const version = await (await fetch(endpoint + "/json/version")).json();
    socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((ok,bad)=>{socket.onopen=ok;socket.onerror=bad;});
    let id=0;
    const commands=new Map();
    const seen=new Set();
    socket.onmessage=event=>{
        const msg=JSON.parse(event.data);
        if(msg.method==="Network.requestWillBeSent"&&msg.params.request.url.includes("/api/"))
            seen.add(new URL(msg.params.request.url).origin);
        if(!commands.has(msg.id))return;
        const {ok,bad,method}=commands.get(msg.id);
        commands.delete(msg.id);
        if(msg.error) bad(Error(`${method}: ${msg.error.message}`)); else ok(msg.result);
    };
    let mainSession;
    const cmd=(method,params={},sessionId)=>new Promise((ok,bad)=>{
        const request=++id;
        commands.set(request,{ok,bad,method});
        const targetSession = /^(Target|Browser)\./.test(method) ? undefined : sessionId ?? mainSession;
        socket.send(JSON.stringify({id:request,method,params,sessionId:targetSession}));
    });
    ({ sessionId: mainSession } = await cmd("Target.attachToTarget", {
        targetId: tabs.find(tab => tab.type === "page").id, flatten: true
    }));
    const evaluate=async (expression,sessionId)=>{
        const result=await cmd("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true},sessionId);
        if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description??expression);
        return result.result.value;
    };
    const show=id=>evaluate(`Boolean(document.querySelector(${JSON.stringify(id)})?.getClientRects().length)`);
    const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const fill=(selector,value)=>evaluate(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);
    const downloadPath = resolve(profile, "downloads");
    await mkdir(downloadPath, { recursive: true });
    await cmd("Browser.setDownloadBehavior", { behavior: "allow", downloadPath });
    const email = "settings-browser-" + Date.now() + "@example.test";
    const password = "Synthetic-browser-password-558";
    const changedPassword = "Synthetic-browser-password-559";
    const waitSettings = () => until(()=>evaluate('Boolean(document.querySelector("[data-edit]:not(:disabled)"))'), "loaded Settings")
        .catch(async error => {
            const state = await evaluate(`(async () => ({
                hash: location.hash, page: document.querySelector("#current-page-title").textContent,
                status: document.querySelector("[data-page-status]")?.textContent,
                heading: document.querySelector("#dashboard-content h1")?.textContent,
                apiStatus: (await fetch("/api/settings")).status
            }))()`);
            throw Error(error.message + ": " + JSON.stringify(state));
        });
    const go = async name => {
        await evaluate(`location.hash=${JSON.stringify(name)}`);
        await until(()=>evaluate(`location.hash === "#${name}" && document.querySelector(".nav-item.active").dataset.page === "${name}"`), name);
    };
    const choose = (selector, value) => evaluate(`(() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event("change", { bubbles:true }));
    })()`);
    const themeIs = value => until(()=>evaluate(`document.documentElement.dataset.theme === "${value}"`), value + " theme");
    await cmd("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await cmd("Page.navigate", { url: origin + "/#settings" });
    await until(()=>show("#show-register"), "local registration");
    await click("#show-register");
    await fill("#register-name", "Settings Browser");
    await fill("#register-email", email);
    await fill("#register-password", password);
    await evaluate("document.querySelector('#register-form').requestSubmit()");
    await until(()=>show('.nav-item[data-page="settings"]'), "Settings sidebar");
    await click('.nav-item[data-page="settings"]');
    await waitSettings();
    await until(()=>evaluate('document.querySelector("[data-version]").textContent === "1.0.0"'), "app version");
    assert.equal(await evaluate('document.querySelectorAll(".settings-grid > section").length'), 6);
    assert.equal(await evaluate('document.querySelector("[data-initials]").textContent'), "SB");
    await click("[data-edit]");
    await fill('dialog [name="name"]', "Renamed Browser");
    await evaluate('document.querySelector("dialog form").requestSubmit()');
    await until(()=>evaluate('document.querySelector("#user-name").textContent === "Renamed Browser"'), "profile updated");

    await click('input[name="theme"][value="dark"]');
    await themeIs("dark");
    await click('input[name="theme"][value="system"]');
    await themeIs("light");
    await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await themeIs("dark");
    await click("#theme-toggle");
    await themeIs("light");
    assert.equal(await evaluate('document.querySelector("input[name=theme]:checked").value'), "light");
    await choose("[name=date_format]", "YYYY-MM-DD");
    await until(()=>evaluate('document.querySelector("[data-created]").textContent.match(/[0-9]{4}-[0-9]{2}-[0-9]{2}$/) !== null'), "date format");
    await choose("[name=chart_period]", "3");
    await until(()=>evaluate('Boolean(document.querySelector("[name=chart_period]:enabled"))'), "chart default saved");
    await go("dashboard");
    await until(()=>evaluate('document.querySelector("[data-development-chart] select")?.value === "3"'), "dashboard uses default")
        .catch(async error => {
            const state = await evaluate(`(async () => ({
                selected: document.querySelector("[data-development-chart] select")?.value,
                saved: (await (await fetch("/api/settings")).json()).preferences?.chart_period
            }))()`);
            throw Error(error.message + ": " + JSON.stringify(state));
        });
    await choose("[data-development-chart] select", "12");
    await click("#theme-toggle");
    await themeIs("dark");
    assert.equal(await evaluate('document.querySelector("[data-development-chart] select").value'), "12");
    await go("settings");
    await waitSettings();

    await cmd("Page.reload");
    await waitSettings();
    await themeIs("dark");
    assert.equal(await evaluate('document.querySelector("[name=chart_period]").value'), "3");
    const { browserContextId } = await cmd("Target.createBrowserContext");
    const { targetId } = await cmd("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await cmd("Target.attachToTarget", { targetId, flatten: true });
    const other = expression => evaluate(expression, sessionId);
    await cmd("Page.navigate", { url: origin }, sessionId);
    await until(()=>other('Boolean(document.querySelector("#login-email")?.getClientRects().length)'), "independent browser context");
    await other(`(() => {
        document.querySelector("#login-email").value = ${JSON.stringify(email)};
        document.querySelector("#login-password").value = ${JSON.stringify(password)};
        document.querySelector("#login-form").requestSubmit();
    })()`);
    await until(()=>other('document.documentElement.dataset.theme === "dark" && Boolean(document.querySelector("#tracked-assets"))'), "theme synced to new context");
    await other('location.hash = "settings"');
    await until(()=>other('document.querySelector("[name=chart_period]")?.value === "3"'), "preferences synced to new context");

    await go("income");
    await go("settings");
    await waitSettings();
    await until(()=>show("[data-sessions] [data-revoke]"), "other active browser session");
    await click("[data-other-sessions]");
    await evaluate('document.querySelector("dialog form").requestSubmit()');
    await until(()=>evaluate('!document.querySelector("[data-sessions] [data-revoke]")'), "other sessions revoked");
    assert.equal(await other('fetch("/api/settings").then(response => response.status)'), 401);
    assert.equal(await evaluate('fetch("/api/settings").then(response => response.status)'), 200);

    await click("[data-password]");
    await fill('dialog [name="currentPassword"]', password);
    await fill('dialog [name="newPassword"]', changedPassword);
    await fill('dialog [name="confirmPassword"]', changedPassword);
    await click('dialog [data-show="newPassword"]');
    assert.equal(await evaluate('document.querySelector("dialog [name=newPassword]").type'), "text");
    await evaluate('document.querySelector("dialog form").requestSubmit()');
    await until(()=>evaluate('document.querySelector("[data-page-status]").textContent === "Password changed."'), "password saved");

    const today = new Date().toISOString().slice(0,10);
    assert.equal(await evaluate(`fetch("/api/finance/income-transactions", {method:"POST",
        headers:{"content-type":"application/json"}, body:JSON.stringify({description:"=1+1",amountCents:2300,incomeDate:${JSON.stringify(today)}})
    }).then(response => response.ok)`), true);
    await click("[data-export]");
    await evaluate('document.querySelector("dialog form").requestSubmit()');
    const jsonFile = resolve(downloadPath, `budget-app-income-expenses-savings-investments-${today}.json`);
    const raw = await until(()=>readFile(jsonFile,"utf8").catch(()=>null), "financial JSON download");
    assert.equal(JSON.parse(raw).sections.income.received_income[0].description, "=1+1");
    assert.doesNotMatch(raw, /session_token|Synthetic-browser-password/);
    await choose('dialog [name=format]', "CSV");
    await until(()=>show('dialog [data-table="received_income"]'), "separate CSV files");
    await click('dialog [data-table="received_income"]');
    const csv = await until(()=>readFile(resolve(downloadPath,`budget-app-received_income-${today}.csv`),"utf8").catch(()=>null), "financial CSV download");
    assert.match(csv, /"'=1\+1"/);
    await click('dialog [data-close]');
    await until(()=>evaluate('!document.querySelector("dialog.settings-dialog")'), "dialog cleaned up");

    await cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 860, deviceScaleFactor: 1, mobile: true });
    for (const theme of ["light", "dark"]) {
        await click(`input[name="theme"][value="${theme}"]`);
        await themeIs(theme);
        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
        assert.equal(await evaluate('getComputedStyle(document.querySelector(".settings-grid")).gridTemplateColumns.split(" ").length'), 1);
    }
    await evaluate(`(() => {
        const original = window.fetch;
        window.fetch = (input, config) => input === "/api/settings" && config?.method === "PATCH"
            ? Promise.resolve(Response.json({error:"Fixture save failure"},{status:503})) : original(input, config);
    })()`);
    await choose("[name=date_format]", "MM/DD/YYYY");
    await until(()=>evaluate('document.querySelector("[data-finance-status]").textContent === "Fixture save failure"'), "settings save error");
    assert.equal(await evaluate('document.querySelector("[name=date_format]").value'), "YYYY-MM-DD");
    await click("[data-password]");
    await go("expenses");
    assert.equal(await evaluate('!document.querySelector("dialog.settings-dialog")'), true);
    for (const page of ["savings","investments","dashboard","settings"]) await go(page);
    await waitSettings();
    await click("#mobile-menu-button");
    assert.equal(await show('.sidebar.open [data-page="settings"]'), true);
    await click("#logout-button");
    await until(()=>show("#login-email"), "normal logout");
    console.log("Settings Chromium passed: 1440px and 390px, preferences/System theme, account sync across contexts, profile, password, session revocation, scoped JSON/CSV downloads, error rollback, navigation and modal cleanup.");
} finally {
    socket?.close();
    browser.kill();
}
