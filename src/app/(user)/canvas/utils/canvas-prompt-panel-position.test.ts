import { describe, expect, it } from "vitest";

import { computePromptPanelPosition, promptPanelWidth, PROMPT_PANEL_MAX_WIDTH, PROMPT_PANEL_MIN_WIDTH, type PromptPanelRect } from "./canvas-prompt-panel-position";

const container = { width: 1440, height: 900 };
// 1440×900 视口下的真实控件：底部工具栏（58px 高，距底 20px）、右侧 Agent 球、左下缩放控件、顶栏两侧
const dock: PromptPanelRect = { left: 350, top: 818, right: 1015, bottom: 876 };
const orb: PromptPanelRect = { left: 1029, top: 818, right: 1091, bottom: 880 };
const zoom: PromptPanelRect = { left: 20, top: 824, right: 330, bottom: 880 };
const topLeft: PromptPanelRect = { left: 24, top: 20, right: 280, bottom: 60 };
const topRight: PromptPanelRect = { left: 1130, top: 20, right: 1416, bottom: 60 };
const obstacles = [dock, orb, zoom, topLeft, topRight];
const panel = { width: 560, height: 240 };

function rectOf(position: { left: number; top: number; width: number }, height = panel.height): PromptPanelRect {
    return { left: position.left, top: position.top, right: position.left + position.width, bottom: position.top + height };
}
function overlaps(a: PromptPanelRect, b: PromptPanelRect) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
function expectInside(rect: PromptPanelRect, margin = 16) {
    expect(rect.left).toBeGreaterThanOrEqual(margin);
    expect(rect.top).toBeGreaterThanOrEqual(margin);
    expect(rect.right).toBeLessThanOrEqual(container.width - margin);
    expect(rect.bottom).toBeLessThanOrEqual(container.height - margin);
}

describe("promptPanelWidth", () => {
    it("follows the node screen width within 400~560 regardless of zoom", () => {
        expect(promptPanelWidth(120, 1440)).toBe(PROMPT_PANEL_MIN_WIDTH);
        expect(promptPanelWidth(480, 1440)).toBe(480);
        expect(promptPanelWidth(3000, 1440)).toBe(PROMPT_PANEL_MAX_WIDTH);
    });

    it("never exceeds the visible width minus the 16px margins", () => {
        expect(promptPanelWidth(500, 390)).toBe(358);
        expect(promptPanelWidth(Number.NaN, 1440)).toBe(PROMPT_PANEL_MIN_WIDTH);
    });
});

describe("computePromptPanelPosition", () => {
    it("keeps the panel centered right below the node when there is room", () => {
        const anchor = { left: 600, top: 200, right: 840, bottom: 400 };
        const result = computePromptPanelPosition({ container, anchor, panel, obstacles });
        expect(result.placement).toBe("bottom");
        expect(result.top).toBe(412);
        expect(result.left).toBe(440);
        expect(overlaps(rectOf(result), dock)).toBe(false);
    });

    it("flips above the node when the bottom toolbar would cover the panel", () => {
        const anchor = { left: 600, top: 520, right: 840, bottom: 760 };
        const result = computePromptPanelPosition({ container, anchor, panel, obstacles });
        expect(result.placement).toBe("top");
        expect(result.top + panel.height).toBe(anchor.top - 12);
        const rect = rectOf(result);
        expectInside(rect);
        for (const obstacle of obstacles) expect(overlaps(rect, obstacle)).toBe(false);
    });

    it("clamps to the right edge with a 16px margin for nodes near the right side", () => {
        const anchor = { left: 1300, top: 200, right: 1500, bottom: 360 };
        const result = computePromptPanelPosition({ container, anchor, panel, obstacles });
        expect(result.placement).toBe("bottom");
        expect(result.left + result.width).toBe(container.width - 16);
    });

    it("avoids the agent orb in the bottom-right corner", () => {
        const anchor = { left: 1100, top: 470, right: 1400, bottom: 640 };
        const result = computePromptPanelPosition({ container, anchor, panel, obstacles });
        const rect = rectOf(result);
        expectInside(rect);
        for (const obstacle of obstacles) expect(overlaps(rect, obstacle)).toBe(false);
    });

    it("pins inside the visible band when neither above nor below fits", () => {
        const anchor = { left: 500, top: 150, right: 900, bottom: 780 };
        const tall = { width: 560, height: 400 };
        const result = computePromptPanelPosition({ container, anchor, panel: tall, obstacles });
        expect(result.placement).toBe("pinned");
        const height = Math.min(tall.height, result.maxHeight);
        const rect = rectOf(result, height);
        expectInside(rect);
        expect(overlaps(rect, dock)).toBe(false);
    });

    it("pins and shrinks maxHeight when the panel is taller than the viewport", () => {
        const small = { width: 800, height: 420 };
        const result = computePromptPanelPosition({ container: small, anchor: { left: 300, top: 100, right: 500, bottom: 300 }, panel: { width: 560, height: 600 }, obstacles: [{ left: 200, top: 350, right: 600, bottom: 400 }] });
        expect(result.placement).toBe("pinned");
        expect(result.maxHeight).toBeLessThanOrEqual(small.height - 32);
        expect(result.top).toBeGreaterThanOrEqual(16);
        expect(result.top + Math.min(600, result.maxHeight)).toBeLessThanOrEqual(350 - 12);
    });

    it("stays pinned on screen when the node is panned completely out of view", () => {
        const result = computePromptPanelPosition({ container, anchor: { left: 2000, top: 1200, right: 2200, bottom: 1400 }, panel, obstacles });
        const rect = rectOf(result, Math.min(panel.height, result.maxHeight));
        expectInside(rect);
        expect(overlaps(rect, dock)).toBe(false);
        expect(overlaps(rect, orb)).toBe(false);
    });

    it("keeps the previous top placement while it still fits so panning near the edge does not flicker", () => {
        const anchor = { left: 600, top: 300, right: 840, bottom: 500 };
        expect(computePromptPanelPosition({ container, anchor, panel, obstacles }).placement).toBe("bottom");
        expect(computePromptPanelPosition({ container, anchor, panel, obstacles, previous: "top" }).placement).toBe("top");
        // 上方放不下时即使上一帧在上方也会回到下方
        const high = { left: 600, top: 120, right: 840, bottom: 320 };
        expect(computePromptPanelPosition({ container, anchor: high, panel, obstacles, previous: "top" }).placement).toBe("bottom");
    });

    it("moves continuously with the node while panning (no jumps between frames)", () => {
        let last: number | null = null;
        for (let dx = 0; dx <= 200; dx += 10) {
            const anchor = { left: 500 + dx, top: 200, right: 740 + dx, bottom: 400 };
            const result = computePromptPanelPosition({ container, anchor, panel, obstacles });
            if (last !== null) expect(Math.abs(result.left - last)).toBeLessThanOrEqual(10);
            last = result.left;
        }
    });
});
