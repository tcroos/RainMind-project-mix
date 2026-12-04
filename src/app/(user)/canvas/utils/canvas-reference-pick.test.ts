import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "../types";
import { isUsableReferenceImage, referenceUploadAnchor, resolveImageReferencePick } from "./canvas-reference-pick";

function node(id: string, type: CanvasNodeType, metadata?: CanvasNodeMetadata, extra?: Partial<CanvasNodeData>): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 280, height: 280, metadata, ...extra };
}
const img = (id: string, metadata: CanvasNodeMetadata = {}) => node(id, CanvasNodeType.Image, { content: `https://x/${id}.png`, ...metadata });
const link = (from: string, to: string): CanvasConnection => ({ id: `${from}-${to}`, fromNodeId: from, toNodeId: to });

describe("isUsableReferenceImage", () => {
    it("accepts finished image / panorama nodes with content", () => {
        expect(isUsableReferenceImage(img("a"))).toBe(true);
        expect(isUsableReferenceImage(node("p", CanvasNodeType.Panorama, { content: "https://x/p.png" }))).toBe(true);
    });

    it("rejects empty, loading, failed, uploading, batch children, non-image and agent-internal nodes", () => {
        expect(isUsableReferenceImage(node("empty", CanvasNodeType.Image, {}))).toBe(false);
        expect(isUsableReferenceImage(img("loading", { status: "loading" } as CanvasNodeMetadata))).toBe(false);
        expect(isUsableReferenceImage(img("err", { status: "error" } as CanvasNodeMetadata))).toBe(false);
        expect(isUsableReferenceImage(img("up", { uploadState: "uploading" } as CanvasNodeMetadata))).toBe(false);
        expect(isUsableReferenceImage(img("child", { batchRootId: "root" } as CanvasNodeMetadata))).toBe(false);
        expect(isUsableReferenceImage(node("t", CanvasNodeType.Text, { content: "hello" }))).toBe(false);
        expect(isUsableReferenceImage(img("internal", { internalOnly: true } as CanvasNodeMetadata))).toBe(false);
    });
});

describe("resolveImageReferencePick", () => {
    const target = node("target", CanvasNodeType.Image, {});

    it("returns upload when the canvas has no usable image", () => {
        expect(resolveImageReferencePick([target], [], "target")).toEqual({ kind: "upload" });
        expect(resolveImageReferencePick([target, img("l", { status: "loading" } as CanvasNodeMetadata)], [], "target")).toEqual({ kind: "upload" });
    });

    it("returns single when exactly one usable image exists", () => {
        expect(resolveImageReferencePick([target, img("a")], [], "target")).toEqual({ kind: "single", sourceId: "a" });
    });

    it("returns choose with all usable images (excluding target itself) when several exist", () => {
        const selfWithContent = img("target");
        expect(resolveImageReferencePick([selfWithContent, img("a"), img("b"), img("c", { batchRootId: "a" } as CanvasNodeMetadata)], [], "target")).toEqual({ kind: "choose", sourceIds: ["a", "b"] });
    });

    it("returns connected when an image with content is already wired into the target", () => {
        expect(resolveImageReferencePick([target, img("a"), img("b")], [link("a", "target")], "target")).toEqual({ kind: "connected" });
    });

    it("ignores incoming connections from empty images or non-image nodes", () => {
        const text = node("t", CanvasNodeType.Text, { content: "prompt" });
        const emptyImg = node("e", CanvasNodeType.Image, {});
        expect(resolveImageReferencePick([target, text, emptyImg, img("a")], [link("t", "target"), link("e", "target")], "target")).toEqual({ kind: "single", sourceId: "a" });
    });
});

describe("referenceUploadAnchor", () => {
    it("places the new reference centre to the left of the target, vertically centred", () => {
        expect(referenceUploadAnchor({ position: { x: 1000, y: 200 }, width: 280, height: 400 })).toEqual({ x: 1000 - 80 - 140, y: 400 });
        expect(referenceUploadAnchor({ position: { x: 0, y: 0 }, width: 100, height: 100 }, 20, 100)).toEqual({ x: -70, y: 50 });
    });
});
