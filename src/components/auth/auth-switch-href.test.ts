import { describe, expect, it } from "vitest";

import { authSwitchHref } from "./auth-form";

describe("authSwitchHref（登录 ↔ 注册切换保留回跳地址）", () => {
    it("keeps a same-site next path, url-encoded", () => {
        expect(authSwitchHref("/register", "/canvas?mode=new")).toBe("/register?next=%2Fcanvas%3Fmode%3Dnew");
        expect(authSwitchHref("/login", "/canvas/abc")).toBe("/login?next=%2Fcanvas%2Fabc");
    });

    it("drops the default /create and missing next so the link stays clean", () => {
        expect(authSwitchHref("/login", "/create")).toBe("/login");
        expect(authSwitchHref("/register", undefined)).toBe("/register");
        expect(authSwitchHref("/register", "")).toBe("/register");
    });

    it("never forwards an off-site next (open redirect)", () => {
        expect(authSwitchHref("/login", "https://evil.example")).toBe("/login");
        expect(authSwitchHref("/login", "//evil.example")).toBe("/login");
        expect(authSwitchHref("/register", "/\\evil.example")).toBe("/register");
    });
});
