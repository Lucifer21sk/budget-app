import { betterAuth } from "better-auth";

export function createAuth(env) {
    return betterAuth({
        database: env.DB,
        secret: env.BETTER_AUTH_SECRET,
        baseURL: env.BETTER_AUTH_URL,

        emailAndPassword: {
            enabled: true
        }
    });
}