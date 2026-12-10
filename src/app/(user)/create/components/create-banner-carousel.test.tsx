import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { CreateBannerCarousel } from "./create-banner-carousel";

afterEach(() => vi.unstubAllGlobals());

it("renders the same hydration markup even when the browser already cached slides", () => {
    const firstHtml = renderToString(<CreateBannerCarousel />);
    vi.stubGlobal("window", {
        localStorage: {
            getItem: () => JSON.stringify([{ key: "cached", title: "缓存轮播", image: "/cached.webp" }]),
        },
    });

    expect(renderToString(<CreateBannerCarousel />)).toBe(firstHtml);
    expect(firstHtml).not.toContain("/cached.webp");
});
