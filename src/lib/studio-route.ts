export function studioRoute(path: string) {
    path = path.startsWith("/studio/") ? path.slice(7) : path;
    if (path === "/canvas" || path === "/canvases") return { host: "/canvas", child: "/canvases", module: "canvas", fullscreen: false };
    if (!/^\/(?:canvas\/[a-zA-Z0-9_-]{1,128}(?:\/(?:reader|collaboration))?|drama(?:\/[a-zA-Z0-9_-]{1,128}(?:\/reader|\/ep\/[1-9][0-9]{0,5})?)?|marketing(?:\/[a-zA-Z0-9_-]{1,128})?|assets)$/.test(path)) return null;
    const section = path.split("/")[1];
    const host = path.split("/").length > 2 || section === "marketing" ? `/studio${path}` : path;
    return { host, child: path, module: section, fullscreen: section === "canvas" };
}

export function studioHostRoute(path: string): ReturnType<typeof studioRoute> {
    // 双画布：/canvas 系走连镜（主界面），drama/marketing/assets 走原生
    return path.startsWith("/studio/") || ["/canvas"].includes(path) ? studioRoute(path) : null;
}
