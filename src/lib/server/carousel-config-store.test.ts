import { expect, it, vi } from "vitest";
import { bannerKey, bannerType } from "./banner-key";
import { getCarouselConfig, saveCarouselConfig } from "./carousel-config-store";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/database", () => ({ isPostgresDatabaseEnabled: () => true, ensurePostgresSchema: async () => {}, postgresQuery: query }));
vi.mock("@/lib/server/data-adapter", () => ({}));

it("shares writes without reading stale node files", async () => {
    query.mockResolvedValueOnce({ rows: [{ id: "default" }] });
    const saved = await saveCarouselConfig({ slides: [{ image: "/carousel/example.png", href: "/partner" }] });
    expect(query.mock.calls[0][1]).toEqual([JSON.stringify(saved)]);
    query.mockResolvedValueOnce({ rows: [{ carousel_config: saved }] });
    expect(await getCarouselConfig()).toEqual(saved);
    query.mockResolvedValueOnce({ rows: [] });
    await expect(saveCarouselConfig({ slides: [] })).rejects.toThrow();
});

it("only exposes carousel objects", () => {
    const name = "522b0e50-40bd-485a-b49a-97fc727721d4.png";
    expect(bannerKey("a", name)).toBe("a/site/carousel/" + name);
    expect(bannerType(name)).toBe("image/png");
    for (const invalid of ["../" + name, "foo.png", name + ".html", "%2F" + name]) expect(() => bannerKey("", invalid)).toThrow();
});
