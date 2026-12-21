import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { unstable_readConfig as readConfig } from "wrangler";
import { deploymentPolicy } from "../src/lib/deployment.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const config = fileURLToPath(new URL("../wrangler.toml", import.meta.url));
const development = readConfig({ config });
const production = readConfig({ config, env: "production" });
const devDb = development.d1_databases.find(database => database.binding === "DB");
const prodDb = production.d1_databases.find(database => database.binding === "DB");
const placeholder = "00000000-0000-0000-0000-000000000000";

if (production.vars?.APP_ENV !== "production" || !prodDb || !devDb
    || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(prodDb.database_id)
    || prodDb.database_id === placeholder || prodDb.database_id.toLowerCase() === devDb.database_id.toLowerCase()
    || prodDb.database_name === devDb.database_name || prodDb.remote) {
    console.error("Set the separate production D1 database ID and keep production bindings out of local development.");
    process.exit(1);
}
if (!deploymentPolicy({ ...production.vars, BETTER_AUTH_SECRET: "validation-only".repeat(4) })?.production) {
    console.error("Set the assigned HTTPS Worker origin in env.production.vars.BETTER_AUTH_URL.");
    process.exit(1);
}

if (process.argv.includes("--check")) {
    console.log("Production Worker configuration passed the deployment checks.");
    process.exit(0);
}

const branch = process.env.WORKERS_CI || process.env.CI
    ? process.env.WORKERS_CI_BRANCH
    : execFileSync("git", ["branch", "--show-current"], { cwd, encoding: "utf8" }).trim();
if (branch !== "main") {
    console.error("Only main may deploy the production Worker.");
    process.exit(1);
}
if (!process.env.WORKERS_CI && execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).trim()) {
    console.error("Commit reviewed changes and use a clean main checkout before deploying.");
    process.exit(1);
}

const tests = spawnSync(process.execPath, ["--test", "test/*.test.mjs"], { cwd, stdio: "inherit" });
if (tests.status !== 0) process.exit(tests.status || 1);

// Routine code deploys do not mutate or restore the production database.
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const deploy = spawnSync(process.execPath, [wrangler, "deploy", "--env", "production"], { cwd, stdio: "inherit" });
process.exit(deploy.status ?? 1);
