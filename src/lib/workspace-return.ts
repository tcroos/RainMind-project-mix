const WORKSPACE_PATH = /^\/(?:create|canvas|studio\/(?:canvas|drama|marketing|assets)|drama|assets|skills|community|gallery|me|profile|wallet|billing)(?:\/[\w-]+)*\/?$/;

export function workspaceReturnPath(value?: string | string[]) {
    const path = Array.isArray(value) ? value[0] : value;
    return path && (path === "/" || WORKSPACE_PATH.test(path)) ? path : undefined;
}

export function workspaceReferrerPath(referrer: string | null, host: string | null) {
    if (!referrer || !host) return undefined;
    const origin = URL.parse(referrer);
    return origin?.host === host && (origin.protocol === "http:" || origin.protocol === "https:")
        ? workspaceReturnPath(origin.pathname)
        : undefined;
}
