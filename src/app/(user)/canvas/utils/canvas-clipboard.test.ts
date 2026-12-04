import { describe, expect, it } from "vitest";

import { CANVAS_SUPPORTED_FILE_HINT, canvasClipboardMarkerText, canvasFileKind, canvasUnsupportedFilesMessage, clipboardFiles, readCanvasClipboardToken, resolveCanvasPasteSource } from "./canvas-clipboard";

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

    it("flags nodes copied in another canvas/tab so the paste can explain why it fails", () => {
        expect(resolveCanvasPasteSource({ fileCount: 0, clipboardToken: "other", text: "[marker]", internalToken: null })).toBe("foreign-nodes");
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

describe("canvasUnsupportedFilesMessage", () => {
    it("说清哪个文件、为什么、支持哪些格式", () => {
        const text = canvasUnsupportedFilesMessage([{ name: "notes.txt", type: "text/plain" }]);
        expect(text).toContain("notes.txt");
        expect(text).toContain("画布暂不支持这种文件");
        expect(text).toContain(CANVAS_SUPPORTED_FILE_HINT);
    });

    it("混拖时说明跳过了哪些", () => {
        expect(canvasUnsupportedFilesMessage([{ name: "a.pdf", type: "application/pdf" }], { partial: true })).toMatch(/^已跳过不支持的文件：a\.pdf。/);
    });

    it("HEIC 给出转换建议，文件多时只列前三个", () => {
        expect(canvasUnsupportedFilesMessage([{ name: "IMG_1.HEIC", type: "" }])).toContain("HEIC 照片请先转成 JPG 或 PNG");
        const many = ["1.txt", "2.txt", "3.txt", "4.txt"].map((name) => ({ name, type: "text/plain" }));
        expect(canvasUnsupportedFilesMessage(many)).toContain("1.txt、2.txt、3.txt 等 4 个文件");
    });

    it("没有不支持的文件时不提示", () => {
        expect(canvasUnsupportedFilesMessage([])).toBeNull();
    });
});

