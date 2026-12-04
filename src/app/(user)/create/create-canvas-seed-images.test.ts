import { describe, expect, it, vi } from "vitest";
import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import { resolveCanvasSeedImages } from "./create-canvas-seed-images";

function asset(id: string, patch: Partial<CreativeAsset> = {}): CreativeAsset {
    return { id, userId: "u", conversationId: "", ordinal: 0, type: "image", status: "ready", title: `${id}.png`, metadata: {}, createdAt: 1, updatedAt: 1, ...patch };
}

describe("resolveCanvasSeedImages", () => {
    it("uploads draft images to the canvas conversation and keeps already uploaded ones", async () => {
        const draft = new File([new Uint8Array([1])], "draft.png", { type: "image/png" });
        const upload = vi.fn(async () => asset("uploaded", { serverUrl: "/api/reference-assets/permanent/draft.png", width: 512, height: 512, mimeType: "image/png" }));
        const result = await resolveCanvasSeedImages(
            [asset("draft", { serverUrl: "blob:http://localhost/1", title: "我的参考图" }), asset("library", { serverUrl: "/api/reference-assets/permanent/library.png" }), asset("video", { type: "video", serverUrl: "/api/reference-assets/v.mp4" })],
            "conversation-canvas",
            { draftFile: (id) => (id === "draft" ? draft : undefined), upload },
        );
        expect(upload).toHaveBeenCalledWith("conversation-canvas", draft);
        expect(result).toEqual({
            failed: 0,
            images: [
                expect.objectContaining({ url: "/api/reference-assets/permanent/draft.png", title: "我的参考图", width: 512, height: 512 }),
                expect.objectContaining({ url: "/api/reference-assets/permanent/library.png", title: "library.png" }),
            ],
        });
    });

    it("skips a failed upload and never writes blob URLs", async () => {
        const draft = new File([new Uint8Array([1])], "draft.png", { type: "image/png" });
        const result = await resolveCanvasSeedImages([asset("draft", { serverUrl: "blob:http://localhost/1" }), asset("orphan", { serverUrl: "blob:http://localhost/2" })], "conversation-canvas", {
            draftFile: (id) => (id === "draft" ? draft : undefined),
            upload: async () => {
                throw new Error("network");
            },
        });
        expect(result).toEqual({ images: [], failed: 1 });
    });

    it("counts draft images as failed when the canvas has no conversation", async () => {
        const draft = new File([new Uint8Array([1])], "draft.png", { type: "image/png" });
        const upload = vi.fn();
        const result = await resolveCanvasSeedImages([asset("draft", { serverUrl: "blob:x" })], undefined, { draftFile: () => draft, upload });
        expect(upload).not.toHaveBeenCalled();
        expect(result).toEqual({ images: [], failed: 1 });
    });
});
