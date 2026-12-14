export function previewUrl(value: unknown, type: string, hosts = process.env.RAINMIND_PREVIEW_HOSTS || "") {
    if (typeof value !== "string" || value.length > 2048 || !/^https:\/\/[a-z0-9.-]+\/[^?#\\\s]+$/i.test(value)) return;
    try {
        const url = new URL(value);
        if (!hosts.split(",").some(host => host.trim().toLowerCase() === url.hostname)) return;
        if (type === "image" ? /\.(png|jpe?g|webp|avif)$/i.test(url.pathname) : type === "video" && /\.(mp4|webm|mov)$/i.test(url.pathname)) return url.href;
    } catch { return; }
}
