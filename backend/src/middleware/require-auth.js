
import { createAuth } from "../auth.js";

export async function requireAuth(c, next) {
    let session;
    try {
        const auth = createAuth(c.env);
        session = await auth.api.getSession({
            headers: c.req.raw.headers
        });
    } catch {
        return c.json({
            error: "Authentication failed"
        }, 401);
    }

    if (!session) return c.json({
        error: "Unauthorized",
        message: "Please log in first."
    }, 401);

    c.set("user", session.user);
    c.set("session", session.session);
    await next();
}
