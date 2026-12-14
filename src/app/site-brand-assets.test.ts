import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { DEFAULT_SITE_SETTINGS } from "@/lib/auth/store";

it("provides bundled PNGs for the default site logo and browser icon", async () => {
    expect(DEFAULT_SITE_SETTINGS.logoUrl).toBe("/rainmind-brand-mark.png");
    expect(DEFAULT_SITE_SETTINGS.iconUrl).toBe("/rainmind-tab-mark-v2.png");
    const image = await readFile(resolve(process.cwd(), "public/rainmind-brand-mark.png"));
    expect(image.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const icon = await readFile(resolve(process.cwd(), "public/rainmind-tab-mark-v2.png"));
    expect(icon.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([32, 32]);
});
