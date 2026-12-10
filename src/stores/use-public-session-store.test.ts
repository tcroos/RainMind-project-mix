import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SiteLogo } from "@/components/layout/site-logo";
import { applyPublicSiteSettings, loadPublicSession, PublicSessionBootstrap, resetPublicSession, usePublicSessionStore } from "@/stores/use-public-session-store";

afterEach(() => {
    resetPublicSession();
    vi.unstubAllGlobals();
});

describe("public session refresh", () => {
    it("renders each request's configured logo before browser session hydration", () => {
        function Brand() {
            const logoUrl = usePublicSessionStore((state) => state.payload?.settings?.site?.logoUrl) || "/logo.svg";
            return createElement(SiteLogo, { logoUrl });
        }

        function renderBrand(logoUrl: string) {
            return renderToStaticMarkup(createElement(PublicSessionBootstrap, {
                site: { title: "RainMind", logoUrl },
            }, createElement(Brand)));
        }

        expect(renderBrand("/brand-one.svg")).toContain('src="/brand-one.svg"');
        const second = renderBrand("/brand-two.svg");
        expect(second).toContain('src="/brand-two.svg"');
        expect(second).not.toMatch(/brand-one|url\(\/logo\.svg\)/);
        expect(usePublicSessionStore.getState().payload).toBeNull();
    });

    it("applies the administrator save response immediately while preserving the current session", () => {
        usePublicSessionStore.setState({
            ready: true,
            payload: { user: { id: "user-1" } as never, settings: { site: { title: "旧标题", logoUrl: "/old.svg" }, logicalModels: [] } },
        });

        applyPublicSiteSettings({ title: "新标题", logoUrl: "/new.svg" });

        expect(usePublicSessionStore.getState().payload).toMatchObject({
            user: { id: "user-1" },
            settings: { site: { title: "新标题", logoUrl: "/new.svg" }, logicalModels: [] },
        });
    });

    it("can replace a cached model catalog after an administrator saves settings", async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(Response.json({ user: null, settings: { logicalModels: [] } }))
            .mockResolvedValueOnce(Response.json({ user: null, settings: { logicalModels: [{ id: "video-one", name: "视频一", capability: "video", enabled: true, bindings: [] }] } }));
        vi.stubGlobal("fetch", fetchMock);

        expect((await loadPublicSession()).settings?.logicalModels).toEqual([]);
        expect((await loadPublicSession()).settings?.logicalModels).toEqual([]);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const refreshed = await loadPublicSession({ force: true });

        expect(refreshed.settings?.logicalModels?.map((model) => model.id)).toEqual(["video-one"]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(usePublicSessionStore.getState().payload).toEqual(refreshed);
    });
});
