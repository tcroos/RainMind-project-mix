import { it, expect } from "vitest";
import { previewUrl } from "./transfer-preview";
it("only previews approved unsigned media for the expected type", () => {
    const good = "https://cdn.example.org/file.png";
    expect(previewUrl(good, "image", "cdn.example.org")).toBe(good);
    expect(previewUrl(good, "video", "cdn.example.org")).toBeUndefined();
    expect(previewUrl(good, "image", "")).toBeUndefined();
    for (const url of [good+"?token=x", good+"#x", good.replace("https","http"), good.replace("cdn","x@cdn"),good.replace("cdn","sub.cdn"), good+".svg"]) {
        expect(previewUrl(url, "image", "cdn.example.org")).toBeUndefined();
    }
});
