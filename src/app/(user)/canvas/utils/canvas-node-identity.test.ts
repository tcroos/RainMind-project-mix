import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import {
    CANVAS_NODE_TITLE_MAX_LENGTH,
    canvasNodeDisplayName,
    centerRectViewport,
    followRectViewport,
    interpolateViewport,
    keepCustomTitle,
    normalizeCanvasNodeTitle,
    renameCanvasNode,
    searchCanvasNodes,
    stepSearchIndex,
} from "./canvas-node-identity";

const node = (id: string, patch: Partial<CanvasNodeData> = {}): CanvasNodeData => ({
    id,
    type: CanvasNodeType.Image,
    title: id,
    position: { x: 0, y: 0 },
    width: 100,
    height: 100,
    ...patch,
});

describe("canvasNodeDisplayName", () => {
    it("英文占位标题显示成中文类型名", () => {
        expect(canvasNodeDisplayName(node("a", { title: "New Generation" }))).toBe("图片");
        expect(canvasNodeDisplayName(node("a", { title: "Note", type: CanvasNodeType.Text }))).toBe("文字");
        expect(canvasNodeDisplayName(node("a", { title: "" , type: CanvasNodeType.Video }))).toBe("视频");
    });
    it("有意义的自动标题和用户改的名字原样显示", () => {
        expect(canvasNodeDisplayName(node("a", { title: "  海边 日落 " }))).toBe("海边 日落");
        expect(canvasNodeDisplayName(node("a", { title: "Image", metadata: { titleCustom: true } }))).toBe("Image");
    });
});

describe("rename", () => {
    it("规范化：折叠空白、截断、空串返回 null", () => {
        expect(normalizeCanvasNodeTitle("  a\n\nb  ")).toBe("a b");
        expect(normalizeCanvasNodeTitle("   ")).toBeNull();
        expect(Array.from(normalizeCanvasNodeTitle("字".repeat(100)) || "").length).toBe(CANVAS_NODE_TITLE_MAX_LENGTH);
    });
    it("改名写 title 并打 titleCustom，不改入参、不动别的节点", () => {
        const nodes = [node("a", { title: "New Generation", metadata: { prompt: "p" } }), node("b")];
        const next = renameCanvasNode(nodes, "a", " 封面 ");
        expect(next).not.toBe(nodes);
        expect(next[0]).toMatchObject({ title: "封面", metadata: { prompt: "p", titleCustom: true } });
        expect(next[1]).toBe(nodes[1]);
        expect(nodes[0].title).toBe("New Generation");
    });
    it("空名、同名、不存在的节点返回同一引用（不产生撤销步）", () => {
        const nodes = [node("a", { title: "封面", metadata: { titleCustom: true } })];
        expect(renameCanvasNode(nodes, "a", "  ")).toBe(nodes);
        expect(renameCanvasNode(nodes, "a", "封面")).toBe(nodes);
        expect(renameCanvasNode(nodes, "x", "新名")).toBe(nodes);
    });
    it("keepCustomTitle：改过名保留，否则用自动标题", () => {
        expect(keepCustomTitle({ title: "封面", metadata: { titleCustom: true } }, "a cat")).toBe("封面");
        expect(keepCustomTitle({ title: "old", metadata: {} }, "a cat")).toBe("a cat");
        expect(keepCustomTitle(undefined, "a cat")).toBe("a cat");
    });
});

describe("search", () => {
    const nodes = [
        node("p1", { title: "图", position: { x: 0, y: 500 }, metadata: { prompt: "红色 Cat 在海边" } }),
        node("t1", { title: "猫咪封面", position: { x: 300, y: 900 } }),
        node("t2", { title: "Note", type: CanvasNodeType.Text, position: { x: 0, y: 0 }, metadata: { content: "这只猫很可爱" } }),
        node("n", { title: "狗", position: { x: 0, y: 0 } }),
    ];
    it("名字命中排前，其余按阅读顺序；不区分大小写", () => {
        expect(searchCanvasNodes(nodes, "猫").map((m) => m.nodeId)).toEqual(["t1", "t2"]);
        expect(searchCanvasNodes(nodes, "cat")).toEqual([{ nodeId: "p1", field: "prompt" }]);
        expect(searchCanvasNodes(nodes, "可爱")).toEqual([{ nodeId: "t2", field: "content" }]);
        expect(searchCanvasNodes(nodes, "   ")).toEqual([]);
    });
    it("stepSearchIndex 循环步进", () => {
        expect(stepSearchIndex(-1, 3, 1)).toBe(0);
        expect(stepSearchIndex(-1, 3, -1)).toBe(2);
        expect(stepSearchIndex(2, 3, 1)).toBe(0);
        expect(stepSearchIndex(0, 3, -1)).toBe(2);
        expect(stepSearchIndex(0, 0, 1)).toBe(-1);
    });
});

describe("viewport follow", () => {
    const size = { width: 1000, height: 800 };
    const insets = { top: 100, right: 50, bottom: 100, left: 50 };
    it("已在安全区内不动", () => {
        expect(followRectViewport({ x: 0, y: 0, k: 1 }, size, { x: 100, y: 200, width: 200, height: 200 }, insets)).toBeNull();
    });
    it("超出右下：最小平移到刚好放下，缩放不变", () => {
        const next = followRectViewport({ x: 0, y: 0, k: 2 }, size, { x: 400, y: 300, width: 100, height: 100 }, insets);
        // 屏幕 left=800 right=1000 > 950 → dx=-50；top=600 bottom=800 > 700 → dy=-100
        expect(next).toEqual({ x: -50, y: -100, k: 2 });
    });
    it("超出左上：往回平移", () => {
        expect(followRectViewport({ x: 0, y: 0, k: 1 }, size, { x: -100, y: -50, width: 100, height: 100 }, insets)).toEqual({ x: 150, y: 150, k: 1 });
    });
    it("比安全区还大时居中", () => {
        const next = followRectViewport({ x: 0, y: 0, k: 1 }, size, { x: 0, y: 0, width: 2000, height: 100 }, insets);
        expect(next?.x).toBeCloseTo(500 - 1000);
    });
    it("centerRectViewport 把节点中心移到安全区中心，已居中返回 null", () => {
        // 安全区 x[50,950] y[100,700] → 中心 (500,400)
        expect(centerRectViewport({ x: 0, y: 0, k: 2 }, size, { x: 1000, y: 1000, width: 100, height: 100 }, insets)).toEqual({ x: 500 - 2100, y: 400 - 2100, k: 2 });
        expect(centerRectViewport({ x: 0, y: 0, k: 1 }, size, { x: 450, y: 350, width: 100, height: 100 }, insets)).toBeNull();
    });
    it("interpolateViewport 端点与缓动单调", () => {
        const a = { x: 0, y: 0, k: 1 };
        const b = { x: 100, y: -100, k: 2 };
        expect(interpolateViewport(a, b, 0)).toEqual(a);
        expect(interpolateViewport(a, b, 1)).toEqual(b);
        expect(interpolateViewport(a, b, 2)).toEqual(b);
        const mid = interpolateViewport(a, b, 0.5);
        expect(mid.x).toBeGreaterThan(50); // easeOut：前半程走得更多
    });
});
