import { describe, expect, it } from "vitest";

import { CANVAS_FIT_PADDING, findFreePlacement, fitViewportToRects, rectsOverlap, revealRectViewport, type CanvasRect } from "./canvas-node-placement";
import { CANVAS_MIN_ZOOM } from "./canvas-zoom";

const size = { width: 1440, height: 900 };

describe("findFreePlacement", () => {
    it("centers the node on the target when the spot is empty", () => {
        expect(findFreePlacement({ center: { x: 100, y: 50 }, width: 200, height: 100, obstacles: [] })).toEqual({ x: 0, y: 0 });
    });

    it("places four consecutive nodes without overlapping each other", () => {
        const obstacles: CanvasRect[] = [];
        for (let index = 0; index < 4; index += 1) {
            const position = findFreePlacement({ center: { x: 0, y: 0 }, width: 340, height: 240, obstacles });
            const rect = { ...position, width: 340, height: 240 };
            expect(obstacles.some((other) => rectsOverlap(rect, other))).toBe(false);
            obstacles.push(rect);
        }
        expect(obstacles).toHaveLength(4);
        // 第一个落在中心，其余紧挨着中心排开（都在第一环内）
        expect(obstacles[0]).toMatchObject({ x: -170, y: -120 });
        obstacles.slice(1).forEach((rect) => {
            expect(Math.abs(rect.x + 170)).toBeLessThanOrEqual(340 + 32);
            expect(Math.abs(rect.y + 120)).toBeLessThanOrEqual(240 + 32);
        });
    });

    it("on a wide viewport puts the next node beside the previous one rather than below", () => {
        const first = { x: -170, y: -120, width: 340, height: 240 };
        const position = findFreePlacement({ center: { x: 0, y: 0 }, width: 587, height: 330, obstacles: [first], aspect: 1440 / 900 });
        // 横向紧挨着（左右之一），纵向与第一个节点有交叠，而不是摞在下面
        expect(position.x >= first.x + first.width || position.x + 587 <= first.x).toBe(true);
        expect(position.y < first.y + first.height && position.y + 330 > first.y).toBe(true);
    });

    it("avoids an existing large node and keeps the gap", () => {
        const big = { x: -400, y: -300, width: 800, height: 600 };
        const position = findFreePlacement({ center: { x: 0, y: 0 }, width: 200, height: 100, obstacles: [big], gap: 24 });
        expect(rectsOverlap({ ...position, width: 200, height: 100 }, big, 24)).toBe(false);
    });

    it("falls back to the right of all content when the search rings are exhausted", () => {
        const wall = { x: -10_000, y: -10_000, width: 20_000, height: 20_000 };
        const position = findFreePlacement({ center: { x: 0, y: 0 }, width: 100, height: 100, obstacles: [wall], maxRings: 2, gap: 10 });
        expect(position.x).toBe(10_010);
    });
});

describe("revealRectViewport", () => {
    const viewport = { x: 720, y: 450, k: 1 };

    it("returns null when the rect is already visible", () => {
        expect(revealRectViewport(viewport, size, { x: -100, y: -100, width: 200, height: 200 })).toBeNull();
    });

    it("pans so the rect is centered, keeping zoom", () => {
        const next = revealRectViewport(viewport, size, { x: 3000, y: 2000, width: 200, height: 100 });
        expect(next).toEqual({ x: 720 - 3100, y: 450 - 2050, k: 1 });
    });
});

describe("fitViewportToRects", () => {
    it("returns origin at 100% for an empty canvas", () => {
        expect(fitViewportToRects([], size)).toEqual({ x: 720, y: 450, k: 1 });
    });

    it("never zooms in past 100% for small content", () => {
        const next = fitViewportToRects([{ x: 0, y: 0, width: 100, height: 100 }], size);
        expect(next.k).toBe(1);
        const centerX = CANVAS_FIT_PADDING.left + (size.width - CANVAS_FIT_PADDING.left - CANVAS_FIT_PADDING.right) / 2;
        expect(next.x).toBe(centerX - 50);
    });

    it("zooms out so wide content fits within the padded area", () => {
        const rects = [
            { x: -2000, y: 0, width: 100, height: 100 },
            { x: 1900, y: 400, width: 100, height: 100 },
        ];
        const next = fitViewportToRects(rects, size, { minZoom: 0.05 });
        const availableWidth = size.width - CANVAS_FIT_PADDING.left - CANVAS_FIT_PADDING.right;
        expect(next.k).toBeCloseTo(availableWidth / 4000);
        const leftScreen = -2000 * next.k + next.x;
        const rightScreen = 2000 * next.k + next.x;
        expect(leftScreen).toBeCloseTo(CANVAS_FIT_PADDING.left);
        expect(rightScreen).toBeCloseTo(size.width - CANVAS_FIT_PADDING.right);
    });

    it("clamps to the minimum zoom", () => {
        expect(fitViewportToRects([{ x: 0, y: 0, width: 100_000, height: 10 }], size).k).toBe(CANVAS_MIN_ZOOM);
    });
});
