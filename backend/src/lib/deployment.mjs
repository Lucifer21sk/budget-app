const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export function deploymentPolicy(env) {
    let url;
    try { url = new URL(env.BETTER_AUTH_URL); }
    catch { return null; }
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
    if (typeof env.BETTER_AUTH_SECRET !== "string" || env.BETTER_AUTH_SECRET.length < 32) return null;
    if (env.APP_ENV === "production" && url.protocol === "https:" && !loopback.has(url.hostname)) {
        return { origin: url.origin, production: true, secureCookies: true, registration: false };
    }
    if (env.APP_ENV === "development" && url.protocol === "http:" && loopback.has(url.hostname)) {
        return { origin: url.origin, production: false, secureCookies: false, registration: true };
    }
    return null;
}

export function requestIsAllowed(request, policy) {
    if (new URL(request.url).origin !== policy.origin) return false;
    if (safeMethods.has(request.method)) return true;
    const origin = request.headers.get("Origin");
    const fetchSite = request.headers.get("Sec-Fetch-Site");
    return (!request.headers.has("Origin") || origin === policy.origin) &&
        (!fetchSite || fetchSite === "same-origin" || fetchSite === "none");
}

export function apiHeaders(response, secure) {
    const result = new Response(response.body, response);
    result.headers.set("Cache-Control", "private, no-store");
    result.headers.set("X-Content-Type-Options", "nosniff");
    result.headers.set("X-Frame-Options", "DENY");
    result.headers.set("Referrer-Policy", "no-referrer");
    if (secure) result.headers.set("Strict-Transport-Security", "max-age=31536000");
    return result;
}

export async function setupTokenMatches(expected, actual) {
    if (!/^[\w-]{43,128}$/.test(expected ?? "") || !/^[\w-]{43,128}$/.test(actual ?? "")) return false;
    const encode = new TextEncoder();
    const [trusted, provided] = await Promise.all([expected, actual].map(async value =>
        new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(value)))));
    let difference = 0;
    for (let index = 0; index < trusted.length; index++) difference |= trusted[index] ^ provided[index];
    return difference === 0;
}
