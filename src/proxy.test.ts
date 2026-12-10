import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { proxy } from "./proxy";

describe("application proxy security", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("ignores spoofed forwarded origins unless a trusted proxy is configured", () => {
        const request = writeRequest({
            origin: "https://public.example.com",
            "x-forwarded-host": "public.example.com",
            "x-forwarded-proto": "https",
        });

        expect(proxy(request).status).toBe(403);
        vi.stubEnv("VOZEB_PRO_TRUSTED_PROXY_HOPS", "1");
        expect(proxy(request).status).toBe(200);
    });

    it.each(["http://localhost:3100", "http://127.0.0.1:3100"])("redirects the old local canvas link when the site URL is %s", (site) => {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("NEXT_PUBLIC_SITE_URL", site);
        vi.stubEnv("NEXT_PUBLIC_STUDIO_ORIGIN", "http://localhost:5173");
        const response = proxy(new NextRequest("http://127.0.0.1:3100/canvas?mode=new", {
            headers: { accept: "text/html", host: "127.0.0.1:3100" },
        }));

        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe("http://localhost:3100/canvas?mode=new");
    });

    it("keeps API requests and production page requests on their original origin", () => {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3100");
        vi.stubEnv("NEXT_PUBLIC_STUDIO_ORIGIN", "http://localhost:5173");
        const headers = { accept: "text/html", host: "127.0.0.1:3100" };
        expect(proxy(new NextRequest("http://127.0.0.1:3100/api/auth/session", { headers })).status).toBe(200);
        expect(proxy(new NextRequest("http://localhost:3100/canvas", { headers: { ...headers, host: "localhost:3100" } })).status).toBe(200);
        vi.stubEnv("NODE_ENV", "production");
        expect(proxy(new NextRequest("http://127.0.0.1:3100/canvas", { headers })).status).toBe(200);
    });

    it("uses a per-request script nonce and restricts production connections", () => {
        vi.stubEnv("NODE_ENV", "production");

        const policy = proxy(new NextRequest("https://app.example.com/create")).headers.get("content-security-policy") || "";

        expect(policy).toMatch(/script-src 'self' 'nonce-[a-f0-9]+' 'strict-dynamic' 'wasm-unsafe-eval'/);
        expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
        expect(policy).not.toMatch(/script-src[^;]* 'unsafe-eval'/);
        expect(policy).toContain("connect-src 'self' https:");
        expect(policy).not.toMatch(/connect-src[^;]*http:/);
        expect(policy).toContain("upgrade-insecure-requests");
    });
});

function writeRequest(headers: Record<string, string>) {
    return new NextRequest("http://app.internal/api/auth/login", { method: "POST", headers });
}
