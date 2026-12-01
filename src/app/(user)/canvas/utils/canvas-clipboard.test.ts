import { describe, expect, it } from "vitest";

import { canvasClipboardMarkerText, canvasFileKind, clipboardFiles, readCanvasClipboardToken, resolveCanvasPasteSource } from "./canvas-clipboard";

describe("canvas clipboard marker", () => {
    it("round-trips the token through the text marker", () => {
        expect(readCanvasClipboardToken("", canvasClipboardMarkerText("abc_123", 3))).toBe("abc_123");
        expect(readCanvasClipboardToken("from-mime", "whatever")).toBe("from-mime");
        expect(readCanvasClipboardToken(null, "hello world")).toBeNull();
    });
});

describe("resolveCanvasPasteSource", () => {
    it("prefers system clipboard files even after nodes were copied", () => {
        expect(resolveCanvasPasteSource({ fileCount: 1, clipboardToken: null, text: "", internalToken: "t1" })).toBe("files");
    });

    it("pastes internal nodes when the clipboard still holds this copy's marker", () => {
        expect(resolveCanvasPasteSource({ fileCount: 0, clipboardToken: "t1", text: "[marker]", internalToken: "t1" })).toBe("nodes");
    });

    it("pastes newer text copied elsewhere instead of stale nodes", () => {
        expect(resolveCanvasPasteSource({ fileCount: 0, clipboardToken: null, text: "hello", internalToken: "t1" })).toBe("text");
    });

    it("falls back to internal nodes when the clipboard is empty", () => {
        expect(resolveCanvasPasteSource({ fileCount: 0, clipboardToken: null, text: "", internalToken: "t1" })).toBe("nodes");
        expect(resolveCanvasPasteSource({ fileCount: 0, clipboardToken: null, text: "", internalToken: null })).toBe("none");
    });

    it("ignores a marker from another tab when nothing was copied here", () => {
        expect(resolveCanvasPasteSource({ fileCount: 0, clipboardToken: "other", text: "[marker]", internalToken: null })).toBe("none");
    });
});

describe("clipboard files", () => {
    it("reads files from items first and classifies them", () => {
        const png = new File(["x"], "shot.png", { type: "image/png" });
        const files = clipboardFiles({ items: [{ kind: "string", getAsFile: () => null }, { kind: "file", getAsFile: () => png }], files: [] });
        expect(files).toEqual([png]);
        expect(canvasFileKind(png)).toBe("image");
        expect(canvasFileKind({ type: "video/mp4", name: "a.mp4" })).toBe("video");
        expect(canvasFileKind({ type: "", name: "a.wav" })).toBe("audio");
        expect(canvasFileKind({ type: "application/pdf", name: "a.pdf" })).toBeNull();
    });
});
