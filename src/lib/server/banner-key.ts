const types: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif" };

export function bannerType(name: string) {
    const match = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(jpg|png|webp|avif|gif)$/.exec(name);
    return match ? types[match[1]] : undefined;
}

export function bannerKey(prefix: string, name: string) {
    if (!bannerType(name)) throw new Error("Invalid carousel image");
    return [prefix, "site/carousel", name].filter(Boolean).join("/");
}
