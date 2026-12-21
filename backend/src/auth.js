import { betterAuth } from "better-auth";
import { deploymentPolicy } from "./lib/deployment.mjs";

export function createAuth(env, { bootstrap = false } = {}) {
    const policy = deploymentPolicy(env);
    if (!policy) throw new Error("Invalid authentication configuration.");
    return betterAuth({
        database: env.DB,
        secret: env.BETTER_AUTH_SECRET,
        baseURL: policy.origin,
        trustedOrigins: [policy.origin],
        logger: { disabled: policy.production },
        advanced: {
            useSecureCookies: policy.secureCookies,
            defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: policy.secureCookies },
            ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] }
        },

        emailAndPassword: {
            enabled: true,
            disableSignUp: !policy.registration && !bootstrap,
            autoSignIn: !bootstrap,
            minPasswordLength: bootstrap ? 12 : 8
        }
    });
}
