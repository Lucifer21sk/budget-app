import { createAuth } from "../auth.js";
import { deploymentPolicy, setupTokenMatches } from "../lib/deployment.mjs";

export async function provisionOwner(c) {
    const policy = deploymentPolicy(c.env);
    const token = c.req.header("Authorization")?.match(/^Bearer ([\w-]+)$/)?.[1];
    if (!policy?.production || !await setupTokenMatches(c.env.ACCOUNT_SETUP_TOKEN, token)) {
        return c.json({ error: "Not found." }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body?.password;
    if (!name || name.length > 100 || !email || email.length > 254 ||
        typeof password !== "string" || password.length < 12 || password.length > 128) {
        return c.json({ error: "Enter a name, email and a password of 12–128 characters." }, 400);
    }

    const db = c.env.DB;
    const claim = crypto.randomUUID();
    const reserved = await db.prepare(`
        INSERT INTO owner_setup (id, claim)
        SELECT 1, ? WHERE NOT EXISTS (SELECT 1 FROM "user")
        ON CONFLICT(id) DO NOTHING
    `).bind(claim).run();
    if (!reserved.meta.changes) return c.json({ error: "Owner setup is already complete or in progress." }, 409);

    try {
        // Only this server-side call can temporarily enable production signup.
        // The authenticated setup endpoint returns no session or credentials.
        await createAuth(c.env, { bootstrap: true }).api.signUpEmail({ body: { name, email, password } });
        return c.json({ success: true }, 201);
    } catch {
        await db.prepare(`
            DELETE FROM owner_setup WHERE id=1 AND claim=? AND NOT EXISTS (SELECT 1 FROM "user")
        `).bind(claim).run();
        return c.json({ error: "Owner account could not be created. Check the email and try again." }, 400);
    }
}
