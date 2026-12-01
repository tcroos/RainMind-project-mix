import { describe, expect, it } from "vitest";

import { CANVAS_MENU_SAFE_BOTTOM, CANVAS_MENU_SAFE_TOP, placeCanvasMenu } from "./canvas-floating-menu";

const desktop = { width: 1440, height: 900 };
const menu = { width: 210, height: 326 };

describe("placeCanvasMenu", () => {
    it("opens below the anchor when there is room", () => {
        expect(placeCanvasMenu({ x: 400, y: 200 }, menu, desktop)).toMatchObject({ x: 400, y: 200, flipped: false });
    });

    it("flips up instead of running under the zoom controls / Dock (style-review P1-3: menu bottom was 884)", () => {
        const placed = placeCanvasMenu({ x: 16, y: 558 }, menu, desktop);
        expect(placed.flipped).toBe(true);
        expect(placed.y + menu.height).toBeLessThanOrEqual(desktop.height - CANVAS_MENU_SAFE_BOTTOM);
        expect(placed.y).toBeGreaterThanOrEqual(CANVAS_MENU_SAFE_TOP);
    });

    it("never goes under the top bar", () => {
        expect(placeCanvasMenu({ x: 300, y: 10 }, menu, desktop).y).toBe(CANVAS_MENU_SAFE_TOP);
    });

    it("clamps horizontally into the viewport", () => {
        expect(placeCanvasMenu({ x: 1400, y: 200 }, menu, desktop).x).toBe(1440 - 12 - 210);
        expect(placeCanvasMenu({ x: -40, y: 200 }, menu, desktop).x).toBe(12);
    });

    it("pins to the safe band and limits height when neither side fits", () => {
        const small = { width: 390, height: 500 };
        const placed = placeCanvasMenu({ x: 20, y: 250 }, { width: 210, height: 400 }, small);
        expect(placed.maxHeight).toBe(500 - CANVAS_MENU_SAFE_TOP - CANVAS_MENU_SAFE_BOTTOM);
        expect(placed.y).toBe(CANVAS_MENU_SAFE_TOP);
    });
});
