export function studioRoute(path: string) {
    path = path.startsWith("/studio/") ? path.slice(7) : path;
    if (path === "/canvas" || path === "/canvases") return { host: "/canvas", child: "/canvases", module: "canvas", fullscreen: false };
    if (!/^\/(?:canvas\/[a-zA-Z0-9_-]{1,128}(?:\/(?:reader|collaboration))?|drama(?:\/[a-zA-Z0-9_-]{1,128}(?:\/reader|\/ep\/[1-9][0-9]{0,5})?)?|marketing(?:\/[a-zA-Z0-9_-]{1,128})?|assets)$/.test(path)) return null;
    const section = path.split("/")[1];
    // Keep embedded module routes in the host namespace so native pages cannot unload the iframe.
    const host = `/studio${path}`;
    return { host, child: path, module: section, fullscreen: section === "canvas" };
}

export function studioHostRoute(path: string): ReturnType<typeof studioRoute> {
    if (path === "/canvas") return studioRoute(path);
    if (path === "/assets" || path.startsWith("/studio/")) return studioRoute(path);
    return null;
}
