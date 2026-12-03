import { describe, expect, it } from "vitest";
import { canvasAgentRevealIds, canvasFreeArea, revealRectsAvoiding, toCanvasScreenRect } from "./canvas-agent-viewport";

const size = { width: 1440, height: 900 };
/* 实测：浮层 Agent 面板 1005..1423 × 129..807（rec-post.json） */
const panel = { left: 1005, top: 129, right: 1423, bottom: 807 };

describe("canvas agent viewport", () => {
    it("carves the panel side out of the free area", () => {
        expect(canvasFreeArea(size, panel)).toEqual({ left: 24, top: 88, right: 981, bottom: 800 });
        expect(canvasFreeArea(size, null)).toEqual({ left: 24, top: 88, right: 1416, bottom: 800 });
        /* 面板不和画布重叠（停靠模式画布已经让出位置）→ 不扣 */
        expect(canvasFreeArea({ width: 1000, height: 900 }, { left: 1010, top: 0, right: 1440, bottom: 900 })).toEqual({ left: 24, top: 88, right: 976, bottom: 800 });
    });

    it("moves new agent nodes out from under the panel (repro: outputs at x 800..2119 under/behind the panel)", () => {
        const viewport = { x: 0, y: 0, k: 1 };
        const outputs = [
            { x: 800, y: 96, width: 330, height: 330 },
            { x: 1166, y: 396, width: 330, height: 330 },
            { x: 1532, y: 696, width: 587, height: 330 },
        ];
        const next = revealRectsAvoiding(viewport, size, outputs, panel)!;
        expect(next).not.toBeNull();
        const toScreen = (r: (typeof outputs)[number]) => ({ left: r.x * next.k + next.x, right: (r.x + r.width) * next.k + next.x, top: r.y * next.k + next.y, bottom: (r.y + r.height) * next.k + next.y });
        for (const rect of outputs.map(toScreen)) {
            expect(rect.right).toBeLessThanOrEqual(panel.left);
            expect(rect.left).toBeGreaterThanOrEqual(0);
            expect(rect.top).toBeGreaterThanOrEqual(88);
            expect(rect.bottom).toBeLessThanOrEqual(800 + 0.001);
        }
        expect(next.k).toBeLessThan(1);
    });

    it("does not touch the viewport when the targets are already visible beside the panel, and never zooms in", () => {
        expect(revealRectsAvoiding({ x: 0, y: 0, k: 1 }, size, [{ x: 100, y: 200, width: 200, height: 200 }], panel)).toBeNull();
        const forced = revealRectsAvoiding({ x: 0, y: 0, k: 0.5 }, size, [{ x: 100, y: 200, width: 50, height: 50 }], panel, { onlyIfHidden: false })!;
        expect(forced.k).toBe(0.5);
    });

    it("converts window rects into container-relative rects", () => {
        expect(toCanvasScreenRect({ left: 1005, top: 129, right: 1423, bottom: 807 }, { left: 5, top: 9 })).toEqual({ left: 1000, top: 120, right: 1418, bottom: 798 });
        expect(toCanvasScreenRect(null, { left: 0, top: 0 })).toBeNull();
    });
});

describe("canvasAgentRevealIds", () => {
    it("collects added nodes plus nodes linked to them (the reference image), ignoring pure updates", () => {
        expect(
            canvasAgentRevealIds([
                { type: "add_node", id: "task-0" },
                { type: "add_node", id: "out-0" },
                { type: "connect_nodes", fromNodeId: "task-0", toNodeId: "out-0" },
                { type: "connect_nodes", fromNodeId: "ref", toNodeId: "out-0" },
                { type: "connect_nodes", fromNodeId: "a", toNodeId: "b" },
            ]),
        ).toEqual(["task-0", "out-0", "ref"]);
        expect(canvasAgentRevealIds([{ type: "update_node", id: "out-0" }])).toEqual([]);
        expect(canvasAgentRevealIds(undefined)).toEqual([]);
    });
});
