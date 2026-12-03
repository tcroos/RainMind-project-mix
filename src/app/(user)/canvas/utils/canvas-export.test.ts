import { beforeEach, describe, expect, it, vi } from "vitest";

const saveAs = vi.fn();
const getImageBlob = vi.fn();
const getMediaBlob = vi.fn();
vi.mock("file-saver", () => ({ saveAs: (...args: unknown[]) => saveAs(...args) }));
vi.mock("@/services/image-storage", () => ({ getImageBlob: (key: string) => getImageBlob(key) }));
vi.mock("@/services/file-storage", () => ({ getMediaBlob: (key: string) => getMediaBlob(key) }));
vi.mock("@/lib/zip", () => ({ createZip: async (files: { name: string }[]) => new Blob([files.map((file) => file.name).join("\n")]) }));

import { canvasExportFileName, canvasExportProgressText, exportCanvasProjects, exportCanvasProjectsWithFeedback, safeCanvasFileTitle } from "./canvas-export";
import type { CanvasProject } from "../stores/use-canvas-store";

const now = new Date(2026, 11, 1, 10, 0, 0);
const project = (title: string, keys: string[] = []) =>
    ({
        id: `p-${title}`,
        title,
        nodes: keys.map((storageKey, index) => ({ id: `n${index}`, type: "image", title: "n", position: { x: 0, y: 0 }, width: 1, height: 1, metadata: { storageKey } })),
        connections: [],
    }) as unknown as CanvasProject;

beforeEach(() => {
    saveAs.mockReset();
    getImageBlob.mockReset();
    getMediaBlob.mockReset();
});

describe("导出文件名", () => {
    it("单个画布用画布名+日期，不再是哈希", () => {
        expect(canvasExportFileName([{ title: "春季海报" }], now)).toBe("春季海报-20261201.zip");
    });

    it("多个画布写明数量", () => {
        expect(canvasExportFileName([{ title: "a" }, { title: "b" }], now)).toBe("画布导出-2个-20261201.zip");
    });

    it("去掉文件名非法字符，空标题有兜底", () => {
        expect(safeCanvasFileTitle('a/b:c*?"<>|d')).toBe("a b c d");
        expect(safeCanvasFileTitle("   ")).toBe("未命名画布");
        expect(safeCanvasFileTitle("x".repeat(100))).toHaveLength(60);
    });
});

describe("exportCanvasProjects", () => {
    it("按素材报告进度，下载名用画布名", async () => {
        getImageBlob.mockImplementation(async () => new Blob(["img"], { type: "image/png" }));
        const progress: string[] = [];
        const result = await exportCanvasProjects([project("海报", ["permanent/images/a", "permanent/images/b"])], { now, onProgress: (item) => progress.push(canvasExportProgressText(item)) });
        expect(progress).toEqual(["正在打包素材 0/2…", "正在打包素材 1/2…", "正在打包素材 2/2…", "正在生成压缩包…"]);
        expect(result).toEqual({ fileName: "海报-20261201.zip", assetCount: 2, missingCount: 0 });
        expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), "海报-20261201.zip");
    });

    it("单个素材读取失败不拖垮整次导出", async () => {
        getImageBlob.mockImplementation(async (key: string) => {
            if (key.endsWith("bad")) throw new Error("boom");
            return new Blob(["img"], { type: "image/png" });
        });
        const result = await exportCanvasProjects([project("海报", ["permanent/images/ok", "permanent/images/bad"])], { now });
        expect(result.assetCount).toBe(1);
        expect(result.missingCount).toBe(1);
    });
});

describe("exportCanvasProjectsWithFeedback", () => {
    it("开始即提示，完成后告诉用户文件名", async () => {
        getImageBlob.mockImplementation(async () => new Blob(["img"], { type: "image/png" }));
        const open = vi.fn();
        await exportCanvasProjectsWithFeedback({ open }, () => [project("海报", ["permanent/images/a"])], "k");
        const calls = open.mock.calls.map(([config]) => `${config.type}:${config.content}`);
        expect(calls[0]).toBe("loading:正在准备导出…");
        expect(calls).toContain("loading:正在打包素材 1/1…");
        expect(calls.at(-1)).toMatch(/^success:已导出 海报-\d{8}\.zip（1 个素材）$/);
        expect(open.mock.calls.every(([config]) => config.key === "k")).toBe(true);
    });

    it("失败时给出用户能懂的原因", async () => {
        const open = vi.fn();
        await exportCanvasProjectsWithFeedback({ open }, async () => {
            throw new TypeError("Failed to fetch");
        });
        expect(open.mock.calls.at(-1)?.[0]).toMatchObject({ type: "error", content: "导出失败：网络连接中断，请检查网络后重试" });
    });
});
