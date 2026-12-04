import { describe, expect, it, vi } from "vitest";

import { canvasActiveNodeId, canvasRelatedHighlight, createCanvasHoverStore } from "./canvas-hover-store";

describe("canvas hover store", () => {
    it("通知订阅者，值不变时不通知（悬停在同一节点上不应触发重渲染）", () => {
        const store = createCanvasHoverStore();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);
        store.set("a");
        store.set("a");
        expect(listener).toHaveBeenCalledTimes(1);
        expect(store.get()).toBe("a");
        store.set(null);
        expect(listener).toHaveBeenCalledTimes(2);
        unsubscribe();
        store.set("b");
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it("支持和 React setState 一样的 updater 写法（删除节点时清掉悬停）", () => {
        const store = createCanvasHoverStore("x");
        store.set((current) => (current === "x" ? null : current));
        expect(store.get()).toBeNull();
        store.set((current) => current ?? "y");
        expect(store.get()).toBe("y");
    });
});

describe("canvasActiveNodeId", () => {
    it("多选时没有活动节点；否则悬停优先，其次唯一选中", () => {
        expect(canvasActiveNodeId("h", new Set(["a", "b"]))).toBeNull();
        expect(canvasActiveNodeId("h", new Set(["a"]))).toBe("h");
        expect(canvasActiveNodeId(null, new Set(["a"]))).toBe("a");
        expect(canvasActiveNodeId(null, new Set())).toBeNull();
    });
});

describe("canvasRelatedHighlight", () => {
    it("只收活动节点的直接上下游", () => {
        const connections = [
            { id: "c1", fromNodeId: "a", toNodeId: "b" },
            { id: "c2", fromNodeId: "b", toNodeId: "c" },
            { id: "c3", fromNodeId: "x", toNodeId: "y" },
        ];
        const result = canvasRelatedHighlight("b", connections);
        expect([...result.nodeIds].sort()).toEqual(["a", "b", "c"]);
        expect([...result.connectionIds].sort()).toEqual(["c1", "c2"]);
        expect(canvasRelatedHighlight(null, connections).nodeIds.size).toBe(0);
    });
});
