export const defaults = { theme: "system", date_format: "DD.MM.YYYY", chart_period: "6" };

const options = {
    theme: ["light", "dark", "system"],
    date_format: ["DD.MM.YYYY", "DD/MM/YYYY", "YYYY-MM-DD", "MM/DD/YYYY"],
    chart_period: ["3", "6", "12", "all"]
};

export function preferencePatch(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const entries = Object.entries(body);
    if (!entries.length || entries.some(([key, value]) => !Object.hasOwn(options, key) || !options[key].includes(value))) {
        return null;
    }
    return Object.fromEntries(entries);
}

export async function preferences(db, userId) {
    return await db.prepare("SELECT theme,date_format,chart_period FROM user_settings WHERE user_id=?")
        .bind(userId).first() ?? defaults;
}

export async function savePreferences(db, userId, changes) {
    const keys = Object.keys(changes);
    return db.prepare(`
        INSERT INTO user_settings(user_id,${keys.join(",")}) VALUES (?,${keys.map(() => "?").join(",")})
        ON CONFLICT(user_id) DO UPDATE SET ${keys.map(key => `${key}=excluded.${key}`).join(",")}
        RETURNING theme,date_format,chart_period
    `).bind(userId, ...Object.values(changes)).first();
}

export function publicUser(user) {
    return user && { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt };
}

export function sessionInfo(session, currentId) {
    const ua = session.userAgent ?? "";
    const browser = /Edg(?:A|iOS)?\//.test(ua) ? "Edge" : /(?:Firefox|FxiOS)\//.test(ua) ? "Firefox"
        : /(?:Chrome|CriOS)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Unknown browser";
    const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS"
        : /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : null;
    return {
        id: session.id, browser, os, current: session.id === currentId,
        createdAt: session.createdAt, expiresAt: session.expiresAt
    };
}

export function withAuthCookies(response, data) {
    const headers = new Headers();
    for (const cookie of response.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    return Response.json(data, { status: response.status, headers });
}
