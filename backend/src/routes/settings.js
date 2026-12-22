import { Hono } from "hono";
import { createAuth } from "../auth.js";
import { requireAuth } from "../middleware/require-auth.js";
import { readBody } from "../lib/income.js";
import { preferencePatch, preferences, publicUser, savePreferences, sessionInfo, withAuthCookies } from "../lib/settings.mjs";
import { exportData, exportCatalog } from "../lib/financial-export.mjs";

const settings = new Hono();
settings.use("*", requireAuth);

settings.get("/", async c => c.json({
    preferences: await preferences(c.env.DB, c.get("user").id), user: publicUser(c.get("user"))
}));

settings.patch("/", async c => {
    const changes = preferencePatch(await readBody(c));
    if (!changes) return c.json({ error: "Invalid preferences." }, 400);
    return c.json(await savePreferences(c.env.DB, c.get("user").id, changes));
});

settings.patch("/profile", async c => {
    const body = await readBody(c);
    const name = typeof body?.name === "string" ? body.name.trim().normalize("NFC") : "";
    if (!name || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name)) {
        return c.json({ error: "Enter a display name from 1 to 100 characters without control characters." }, 400);
    }
    const result = await createAuth(c.env).api.updateUser({
        headers: c.req.raw.headers, body: { name }, asResponse: true
    });
    return withAuthCookies(result, result.ok ? { name } : { error: "Could not update your profile." });
});

settings.post("/password", async c => {
    const body = await readBody(c);
    if (typeof body?.currentPassword !== "string" || !body.currentPassword ||
        typeof body.newPassword !== "string" || body.newPassword.length < 8 ||
        typeof body.revokeOtherSessions !== "boolean") {
        return c.json({ error: "Enter your current password and a new password of at least 8 characters." }, 400);
    }
    const { currentPassword, newPassword, revokeOtherSessions } = body;
    const headers = new Headers(c.req.raw.headers);
    headers.set("Content-Type", "application/json");
    headers.delete("Content-Length");
    const result = await createAuth(c.env).handler(new Request(new URL("/api/auth/change-password", c.req.url), {
        method: "POST", headers, body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions })
    }));
    const data = await result.json().catch(() => null);
    return withAuthCookies(result, result.ok ? { changed: true } : {
        error: data?.code === "INVALID_PASSWORD" ? "Current password is incorrect."
            : data?.code === "PASSWORD_TOO_LONG" ? "The new password is too long."
                : "Could not change your password."
    });
});

settings.get("/sessions", async c => {
    const sessions = await createAuth(c.env).api.listSessions({ headers: c.req.raw.headers });
    return c.json(sessions.map(session => sessionInfo(session, c.get("session").id)));
});

settings.post("/sessions/revoke-others", async c => {
    const result = await createAuth(c.env).api.revokeOtherSessions({ headers: c.req.raw.headers });
    return c.json({ revoked: result.status });
});

settings.delete("/sessions/:id", async c => {
    const id = c.req.param("id");
    if (id === c.get("session").id) return c.json({ error: "Use Log out for this device." }, 400);
    const auth = createAuth(c.env);
    const headers = c.req.raw.headers;
    const sessions = await auth.api.listSessions({ headers });
    const target = sessions.find(session => session.id === id);
    if (!target) return c.json({ error: "Active session not found." }, 404);
    const result = await auth.api.revokeSession({ headers, body: { token: target.token } });
    return result.status ? c.json({ revoked: true }) : c.json({ error: "Could not revoke the session." }, 503);
});

settings.get("/export/catalog", c => c.json(exportCatalog));
settings.get("/export", c => exportData(c, c.get("user").id));

export default settings;
