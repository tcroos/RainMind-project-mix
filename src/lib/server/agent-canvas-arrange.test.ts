import { describe, expect, it } from "vitest";

import { ARRANGE_SPACING, arrangeCanvasNodes, arrangeGridColumns, type ArrangeNode } from "./agent-canvas-arrange";

const node = (id: string, x: number, y: number, width = 300, height = 200, type = "text"): ArrangeNode => ({ id, type, x, y, width, height });

function overlaps(positions: Map<string, { x: number; y: number }>, nodes: ArrangeNode[]) {
    const boxes = nodes.map((item) => ({ ...positions.get(item.id)!, w: item.width!, h: item.height! }));
    return boxes.some((a, i) => boxes.some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
}

describe("整理排版", () => {
    it("grid：阅读顺序、接近 16:9 的列数、不重叠", () => {
        const nodes = Array.from({ length: 9 }, (_, index) => node(`n${index}`, (index * 137) % 900, (index * 211) % 700, 200 + (index % 3) * 60, 150 + (index % 2) * 90));
        const positions = arrangeCanvasNodes(nodes, [], "grid");
        expect(positions.size).toBe(9);
        expect(overlaps(positions, nodes)).toBe(false);
        expect(new Set([...positions.values()].map((p) => p.y)).size).toBe(Math.ceil(9 / arrangeGridColumns(9)));
        expect(arrangeGridColumns(2)).toBe(2);
        expect(arrangeGridColumns(100)).toBe(8);
    });

    it("flow：按连线分层，环不会死循环", () => {
        const nodes = [node("a", 500, 0), node("b", 0, 300), node("c", 0, 0), node("d", 900, 900)];
        const edges = [
            { fromNodeId: "c", toNodeId: "a" },
            { fromNodeId: "a", toNodeId: "b" },
            { fromNodeId: "b", toNodeId: "a" },
        ];
        const positions = arrangeCanvasNodes(nodes, edges, "flow", { x: 0, y: 0 });
        expect(positions.get("c")!.x).toBe(0);
        expect(positions.get("a")!.x).toBeGreaterThan(0);
        expect(overlaps(positions, nodes)).toBe(false);
        // 孤立节点放在流程右侧
        expect(positions.get("d")!.x).toBeGreaterThan(Math.max(positions.get("a")!.x, positions.get("b")!.x));
    });

    it("row / column 按原顺序排开，间距一致；缺尺寸用类型默认值", () => {
        const nodes = [node("b", 500, 0), node("a", 0, 40), { id: "m", type: "image", x: 900, y: 10 }];
        const row = arrangeCanvasNodes(nodes, [], "row");
        expect([...row.entries()].sort((l, r) => l[1].x - r[1].x).map(([id]) => id)).toEqual(["a", "b", "m"]);
        expect(row.get("b")!.x - row.get("a")!.x).toBe(300 + ARRANGE_SPACING.columnGap);
        const column = arrangeCanvasNodes(nodes, [], "column", { x: 10, y: 10 });
        expect(column.get("b")).toEqual({ x: 10, y: 10 });
        expect(column.get("a")!.y - column.get("m")!.y).toBe(320 + ARRANGE_SPACING.rowGap);
    });
});
