
import { createAuth } from "../auth.js";

export async function requireAuth(c, next) {
    try {
        const auth = createAuth(c.env);

        const session = await auth.api.getSession({
            headers: c.req.raw.headers
        });

        if (!session) {
            return c.json({
                error: "Unauthorized",
                message: "Please log in first."
            }, 401);
        }

        // Make authenticated user available to API routes
        c.set("user", session.user);
        c.set("session", session.session);

        await next();

    } catch (error) {
        console.error("Authentication error:", error);

        return c.json({
            error: "Authentication failed"
        }, 401);
    }
}
