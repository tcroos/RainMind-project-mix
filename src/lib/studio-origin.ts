export function studioOrigin() {
    try {
        const value = process.env.NEXT_PUBLIC_STUDIO_ORIGIN || "";
        const url = new URL(value);
        if (url.origin !== value) return null;
        if (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return url.origin;
    } catch { /* An unset or malformed origin disables the bridge. */ }
    return null;
}
