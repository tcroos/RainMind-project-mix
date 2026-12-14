import { NextResponse, type NextRequest } from "next/server";
import { getTrustedProxyHops } from "@/lib/server/trusted-proxy";
import { studioOrigin } from "@/lib/studio-origin";

export function proxy(request: NextRequest) {
    const localPageRedirect = redirectLocalStudioPage(request);
    if (localPageRedirect) return localPageRedirect;

    // 合作页是独立的静态运营页，通过 /partner 的 iframe 展示；需允许被同源嵌套与外部 CDN 脚本。
    if (request.nextUrl.pathname === "/partner.html") {
        const relaxed = "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: http:; frame-ancestors 'self';";
        const response = NextResponse.next();
        response.headers.set("Content-Security-Policy", relaxed);
        response.headers.delete("X-Frame-Options");
        return response;
    }
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const contentSecurityPolicy = buildContentSecurityPolicy(nonce);
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("content-security-policy", contentSecurityPolicy);

    if (!request.nextUrl.pathname.startsWith("/api/") || request.nextUrl.pathname.startsWith("/api/billing/webhooks/") || ["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        return securedNextResponse(requestHeaders, contentSecurityPolicy);
    }

    const requestOrigin = publicRequestOrigin(request);
    const origin = request.headers.get("origin");
    if (origin && origin !== requestOrigin) return securedJsonResponse({ error: "跨站请求已被拦截" }, 403, contentSecurityPolicy);

    const referer = request.headers.get("referer");
    if (referer) {
        try {
            if (new URL(referer).origin !== requestOrigin) return securedJsonResponse({ error: "跨站请求已被拦截" }, 403, contentSecurityPolicy);
        } catch {
            return securedJsonResponse({ error: "请求来源无效" }, 403, contentSecurityPolicy);
        }
    }

    return securedNextResponse(requestHeaders, contentSecurityPolicy);
}

// Keep the RainMind parent and Studio iframe same-site in local development.
function redirectLocalStudioPage(request: NextRequest) {
    if (process.env.NODE_ENV !== "development" || request.method !== "GET" || !request.headers.get("accept")?.includes("text/html")) return;
    if (request.nextUrl.pathname === "/api" || request.nextUrl.pathname.startsWith("/api/")) return;

    const studio = studioOrigin();
    const site = URL.parse(process.env.NEXT_PUBLIC_SITE_URL || "");
    if (!studio || !site || site.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(site.hostname) || new URL(studio).hostname !== "localhost") return;

    // Next may normalize nextUrl.hostname to localhost even for an IPv4 request.
    const inbound = URL.parse(publicRequestOrigin(request));
    if (inbound?.protocol !== "http:" || inbound.hostname !== "127.0.0.1" || inbound.port !== site.port) return;

    // Assign the path and query separately so a path cannot override the destination origin.
    const target = new URL(site.origin);
    target.hostname = "localhost";
    target.pathname = request.nextUrl.pathname;
    target.search = request.nextUrl.search;
    return NextResponse.redirect(target);
}

export const config = {
    /* 静态资源和清单文件不需要走 middleware：少一次 CSP 生成和 origin 校验 */
    matcher: "/((?!_next/static|_next/image|favicon.ico|icon.svg|logo.svg|manifest.webmanifest|.*\\.(?:png|jpe?g|webp|avif|svg|ico|txt|xml|woff2?)$).*)",
};

function securedNextResponse(requestHeaders: Headers, contentSecurityPolicy: string) {
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("Content-Security-Policy", contentSecurityPolicy);
    return response;
}

function securedJsonResponse(body: unknown, status: number, contentSecurityPolicy: string) {
    const response = NextResponse.json(body, { status });
    response.headers.set("Content-Security-Policy", contentSecurityPolicy);
    return response;
}

function buildContentSecurityPolicy(nonce: string) {
    const isDev = process.env.NODE_ENV !== "production";
    return [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob: https:",
        "font-src 'self' data: https:",
        `connect-src 'self' https:${isDev ? " http: ws: wss:" : ""}`,
        "worker-src 'self' blob:",
        ["frame-src 'self' https://challenges.cloudflare.com", studioOrigin()].filter(Boolean).join(" "),
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        ...(isDev ? [] : ["upgrade-insecure-requests"]),
    ].join("; ");
}

function publicRequestOrigin(request: NextRequest) {
    const trustForwarded = getTrustedProxyHops() > 0;
    const forwardedProto = trustForwarded ? request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() : "";
    const forwardedHost = trustForwarded ? request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() : "";
    const protocol = forwardedProto || request.nextUrl.protocol.replace(/:$/, "");
    const host = forwardedHost || request.headers.get("host") || request.nextUrl.host;
    try {
        const origin = new URL(`${protocol}://${host}`);
        return origin.protocol === "http:" || origin.protocol === "https:" ? origin.origin : request.nextUrl.origin;
    } catch {
        return request.nextUrl.origin;
    }
}
