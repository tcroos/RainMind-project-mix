import { describe, expect, it } from "vitest";

import { CanvasNodeType } from "../types";
import { canvasKeyboardOrder, canvasNodeAccessibleLabel, canvasNudgeDelta, canvasTabStep } from "./canvas-keyboard-nav";

const box = (id: string, x: number, y: number, width = 300, height = 200) => ({ id, x, y, width, height });

describe("canvasKeyboardOrder (Tab 顺序 = 阅读顺序)", () => {
    it("goes row by row, left to right, regardless of creation order", () => {
        const nodes = [box("c", 720, 0), box("e", 360, 300), box("a", 0, 0), box("d", 0, 300), box("b", 360, 0)];
        expect(canvasKeyboardOrder(nodes).map((node) => node.id)).toEqual(["a", "b", "c", "d", "e"]);
    });
    it("keeps slightly staggered nodes in the same row", () => {
        const nodes = [box("right", 400, -30), box("left", 0, 40)];
        expect(canvasKeyboardOrder(nodes).map((node) => node.id)).toEqual(["left", "right"]);
    });
    it("starts a new row once a node is below half of the row's first node", () => {
        const nodes = [box("low", 0, 150), box("top", 400, 0)];
        expect(canvasKeyboardOrder(nodes).map((node) => node.id)).toEqual(["top", "low"]);
    });
});

describe("canvasNudgeDelta", () => {
    it("moves 8px, 40px with Shift, and ignores other keys", () => {
        expect(canvasNudgeDelta("ArrowLeft", false)).toEqual({ x: -8, y: 0 });
        expect(canvasNudgeDelta("ArrowDown", true)).toEqual({ x: 0, y: 40 });
        expect(canvasNudgeDelta("Enter", false)).toBeNull();
    });
});

describe("canvasNodeAccessibleLabel", () => {
    it("names type, title, status and selection", () => {
        expect(canvasNodeAccessibleLabel({ type: CanvasNodeType.Image, title: "海报", metadata: { content: "/a.png" } })).toBe("图片节点：海报");
        expect(canvasNodeAccessibleLabel({ type: CanvasNodeType.Video, title: "", metadata: { status: "loading", prompt: "海边日落" } }, true)).toBe("视频节点：海边日落，生成中，已选中");
        expect(canvasNodeAccessibleLabel({ type: CanvasNodeType.Image, title: "", metadata: {} })).toBe("图片节点，空");
        expect(canvasNodeAccessibleLabel({ type: CanvasNodeType.Text, title: "", metadata: { content: "一二三四五六七八九十一二三四五六七八九十一二三四五六" } })).toBe("文字节点：一二三四五六七八九十一二三四五六七八九十一二三四…");
    });
});

/* 不依赖 DOM 环境的最小假元素：只实现 canvasTabStep 用到的接口 */
type Fake = { tabIndex: number; dataset: Record<string, string>; closest: () => null; checkVisibility: () => boolean; contains: (other: unknown) => boolean; querySelectorAll: () => Fake[] };
function fake(children: Fake[] = [], nodeId?: string): Fake {
    const element: Fake = {
        tabIndex: 0,
        dataset: nodeId ? { nodeId } : {},
        closest: () => null,
        checkVisibility: () => true,
        contains: (other) => other === element,
        querySelectorAll: () => children,
    };
    return element;
}

describe("canvasTabStep (节点是组合控件)", () => {
    const retry = fake();
    const details = fake();
    const node = fake([retry, details], "b") as unknown as HTMLElement;
    const order = ["a", "b", "c"];
    const step = (current: unknown, direction: 1 | -1) => canvasTabStep({ nodeElement: node, current: current as Element, order, direction });

    it("Tab: node → its controls → next node", () => {
        expect(step(node, 1)).toEqual({ kind: "element", element: retry });
        expect(step(retry, 1)).toEqual({ kind: "element", element: details });
        expect(step(details, 1)).toEqual({ kind: "node", nodeId: "c", edge: "first" });
    });
    it("Shift+Tab mirrors it: control → previous control → node → previous node's last control", () => {
        expect(step(details, -1)).toEqual({ kind: "element", element: retry });
        expect(step(retry, -1)).toEqual({ kind: "element", element: node });
        expect(step(node, -1)).toEqual({ kind: "node", nodeId: "a", edge: "last" });
    });
    it("leaves the canvas after the last node / before the first", () => {
        const last = fake([], "c") as unknown as HTMLElement;
        expect(canvasTabStep({ nodeElement: last, current: last, order, direction: 1 })).toEqual({ kind: "leave", direction: 1 });
        const first = fake([], "a") as unknown as HTMLElement;
        expect(canvasTabStep({ nodeElement: first, current: first, order, direction: -1 })).toEqual({ kind: "leave", direction: -1 });
    });
});
