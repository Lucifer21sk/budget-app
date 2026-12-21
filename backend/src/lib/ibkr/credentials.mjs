function encode(bytes) {
    return btoa(String.fromCharCode(...bytes));
}

function decode(value) {
    return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

async function key(secret) {
    const bytes = decode(secret ?? "");
    if (bytes.length !== 32) throw new Error("Missing investment encryption key");
    return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function context(userId, iv) {
    return { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`ibkr:v1:${userId}`) };
}

export async function encryptToken(secret, userId, token) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(context(userId, iv), await key(secret), new TextEncoder().encode(token));
    return `v1.${encode(iv)}.${encode(new Uint8Array(cipher))}`;
}

export async function decryptToken(secret, userId, stored) {
    const [version, iv, cipher] = stored.split(".");
    if (version !== "v1") throw new Error("Unsupported encryption version");
    const plaintext = await crypto.subtle.decrypt(context(userId, decode(iv)), await key(secret), decode(cipher));
    return new TextDecoder().decode(plaintext);
}
