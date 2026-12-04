import { describe, expect, it } from "vitest";

import { CANVAS_BOTTOM_BAR, CANVAS_DOCK_ITEMS, DESKTOP_DOCK_METRICS, TOUCH_DOCK_METRICS, measureCanvasDockWidth, placeCanvasDock, planCanvasBottomBar, planCanvasDockItems, shouldCompactCanvasZoom } from "./canvas-dock-layout";

const ALL = CANVAS_DOCK_ITEMS.map((item) => item.id);
const PINNED = CANVAS_DOCK_ITEMS.filter((item) => item.pinned).map((item) => item.id);

/** 断言 Dock 不压缩放控件、不压呼吸球 */
function expectInsideLane(plan: ReturnType<typeof planCanvasBottomBar>, zoomRight: number | null, orbLeft: number) {
    if (zoomRight !== null) expect(plan.left).toBeGreaterThanOrEqual(zoomRight + CANVAS_BOTTOM_BAR.desktopGap);
    expect(plan.left + Math.min(plan.width, plan.maxWidth)).toBeLessThanOrEqual(orbLeft - CANVAS_BOTTOM_BAR.desktopGap);
}

describe("measureCanvasDockWidth", () => {
    it("与线上实测一致：旧 Dock（14 个按钮 4 条分隔线）= 612px", () => {
        const legacy = ALL.filter((id) => id !== "tool-download" && id !== "tool-delete");
        expect(measureCanvasDockWidth(legacy, DESKTOP_DOCK_METRICS, false)).toBe(612);
    });

    it("完整 Dock 宽度固定，含常驻的下载 + 删除", () => {
        expect(measureCanvasDockWidth(ALL, DESKTOP_DOCK_METRICS, false)).toBe(723);
    });

    it("触屏布局不画分隔线", () => {
        const withDividers = measureCanvasDockWidth(ALL, { ...TOUCH_DOCK_METRICS, divider: 9 }, false);
        const touch = measureCanvasDockWidth(ALL, TOUCH_DOCK_METRICS, false);
        expect(withDividers - touch).toBe(5 * (9 + TOUCH_DOCK_METRICS.gap));
    });
});

describe("planCanvasDockItems", () => {
    it("放得下时全部显示，没有「更多」", () => {
        const plan = planCanvasDockItems(800, DESKTOP_DOCK_METRICS);
        expect(plan.overflow).toEqual([]);
        expect(plan.visible).toEqual(ALL);
    });

    it("放不下时先收快捷键、全景图等次要按钮，结果宽度不超过可用宽度", () => {
        const plan = planCanvasDockItems(600, DESKTOP_DOCK_METRICS);
        expect(plan.overflow).toContain("tool-shortcuts");
        expect(plan.overflow).not.toContain("tool-image");
        expect(plan.overflow).toContain("tool-panorama");
        expect(plan.width).toBeLessThanOrEqual(600);
        expect(plan.visible).toEqual(expect.arrayContaining(PINNED));
    });

    it("常驻按钮（选择 + 视频/图片/文字）永远不进「更多」", () => {
        const plan = planCanvasDockItems(40, DESKTOP_DOCK_METRICS);
        expect(plan.visible).toEqual(PINNED);
        for (const id of PINNED) expect(plan.overflow).not.toContain(id);
    });

    it("可见按钮保持原有顺序", () => {
        const plan = planCanvasDockItems(420, DESKTOP_DOCK_METRICS);
        const order = plan.visible.map((id) => ALL.indexOf(id));
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });
});

describe("placeCanvasDock", () => {
    it("车道够宽时在画布正中", () => {
        expect(placeCanvasDock({ containerWidth: 1600, width: 600, laneStart: 348, laneEnd: 1500 }).left).toBe(500);
    });

    /* 第 20 条：放不下画布正中时在车道里居中，不再贴着车道一侧（1280 下曾偏离中心 65px，1024 停靠 72px） */
    it("正中会压到左侧缩放控件时在车道内居中", () => {
        expect(placeCanvasDock({ containerWidth: 1280, width: 723, laneStart: 348, laneEnd: 1182 }).left).toBe(404);
    });

    it("正中会压到右侧呼吸球时在车道内居中", () => {
        expect(placeCanvasDock({ containerWidth: 1000, width: 400, laneStart: 100, laneEnd: 560 }).left).toBe(130);
    });

    it("比车道还宽时从车道左缘开始并限制 max-width", () => {
        expect(placeCanvasDock({ containerWidth: 400, width: 500, laneStart: 12, laneEnd: 306 })).toEqual({ left: 12, maxWidth: 294 });
    });
});

describe("planCanvasBottomBar", () => {
    it("1280：Dock 不再钻到缩放控件下面（旧值 Dock 左缘 296 < 缩放右缘 332）", () => {
        const plan = planCanvasBottomBar({ containerWidth: 1280, touch: false, zoomRight: 332, orbLeft: 1198 });
        expect(plan.zoomCompact).toBe(false);
        expect(plan.overflow).toEqual([]);
        expect(plan.left).toBe(404);
        expectInsideLane(plan, 332, 1198);
    });

    it("1024 + Agent 停靠（画布 603px）：新建视频/图片/文字仍在 Dock 上，清空画布先进「更多」", () => {
        const plan = planCanvasBottomBar({ containerWidth: 603, touch: false });
        expect(plan.zoomCompact).toBe(true);
        for (const id of ["tool-mode", "tool-video", "tool-image", "tool-text"] as const) expect(plan.visible).toContain(id);
        expect(plan.overflow).toContain("tool-clear");
        expect(plan.width).toBeLessThanOrEqual(plan.laneEnd - plan.laneStart);
    });

    it("1366 / 1440：有无选区 Dock 宽度一样，且都不重叠", () => {
        for (const width of [1366, 1440]) {
            const orbLeft = width - 20 - 62;
            const plan = planCanvasBottomBar({ containerWidth: width, touch: false, zoomRight: 332, orbLeft });
            expect(plan.width).toBe(723);
            expectInsideLane(plan, 332, orbLeft);
        }
    });

    it("容器变窄（例如 Agent 侧栏停靠后）先收缩放滑杆，再收次要按钮", () => {
        const compactOnly = planCanvasBottomBar({ containerWidth: 1150, touch: false });
        expect(compactOnly.zoomCompact).toBe(true);
        expect(compactOnly.overflow).toEqual([]);

        const narrow = planCanvasBottomBar({ containerWidth: 860, touch: false });
        expect(narrow.zoomCompact).toBe(true);
        expect(narrow.overflow.length).toBeGreaterThan(0);
        const zoomRight = CANVAS_BOTTOM_BAR.desktopEdge + CANVAS_BOTTOM_BAR.zoomCompactWidth;
        expectInsideLane(narrow, zoomRight, 860 - 20 - 62);
    });

    it("宽屏下缩放控件保持完整", () => {
        expect(shouldCompactCanvasZoom(1280, false)).toBe(false);
        expect(shouldCompactCanvasZoom(1920, false)).toBe(false);
        expect(shouldCompactCanvasZoom(1100, false)).toBe(true);
        expect(shouldCompactCanvasZoom(390, true)).toBe(false);
    });

    it("390 移动端：按宽度收纳，不需要横向滚动，常驻按钮都在", () => {
        const orbLeft = 390 - 12 - 62;
        const plan = planCanvasBottomBar({ containerWidth: 390, touch: true, orbLeft });
        expect(plan.width).toBeLessThanOrEqual(plan.maxWidth);
        expect(plan.left).toBeGreaterThanOrEqual(CANVAS_BOTTOM_BAR.touchEdge);
        expect(plan.left + plan.width).toBeLessThanOrEqual(orbLeft - CANVAS_BOTTOM_BAR.touchGap);
        expect(plan.visible).toEqual(expect.arrayContaining(PINNED));
        expect(plan.visible).toContain("tool-image");
        expect(plan.overflow.length).toBeGreaterThan(0);
    });

    it("触屏下缩放控件在上一行，不占车道", () => {
        const plan = planCanvasBottomBar({ containerWidth: 768, touch: true, zoomRight: 400 });
        expect(plan.laneStart).toBe(CANVAS_BOTTOM_BAR.touchEdge);
    });

    it("没有呼吸球时车道延伸到右边缘", () => {
        const plan = planCanvasBottomBar({ containerWidth: 1000, touch: false, hasOrb: false });
        expect(plan.laneEnd).toBe(1000 - CANVAS_BOTTOM_BAR.desktopEdge);
    });
});
