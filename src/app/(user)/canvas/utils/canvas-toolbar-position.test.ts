import { describe, expect, it } from "vitest";

import { CANVAS_TOP_BAR_SAFE_INSET } from "@/lib/canvas-layers";
import { CANVAS_BOTTOM_DOCK_SAFE_INSET, NODE_LABEL_WORLD_EXTENT, SELECTION_TOOLBAR_HEIGHT, SELECTION_TOOLBAR_SIDE_MARGIN, SELECTION_TOOLBAR_WIDTH, groupLabelScreenAnchor, nodeLabelClearance, selectionToolbarOffsetX, toolbarScreenAnchor } from "./canvas-toolbar-position";

const bounds = { left: 400, top: 100, right: 800, bottom: 300 };
/** 离顶栏足够远的选区：工具栏能正常放在上方 */
const lowBounds = { left: 400, top: 300, right: 800, bottom: 500 };
/** 工具栏底边的最小值：顶栏 80 + 间距 12 + 工具栏高 40 */
const MIN_TOOLBAR_BOTTOM = CANVAS_TOP_BAR_SAFE_INSET + 12 + SELECTION_TOOLBAR_HEIGHT;
const viewport = { x: 0, y: 0, k: 1 };
const size = { width: 1280, height: 760 };

describe("toolbarScreenAnchor", () => {
    it("常规位置：工具栏底边在选区上沿上方、让出节点标签，水平居中", () => {
        /* 1 倍缩放：标签 26 + 间距 6 = 32，比默认 12px 间距大 */
        expect(toolbarScreenAnchor(lowBounds, viewport, size)).toEqual({ left: 600, top: 300 - 32 });
    });

    it("随画布缩放与平移换算屏幕坐标", () => {
        /* 0.5 倍：标签占 13 + 6 = 19 > 12 */
        expect(toolbarScreenAnchor(lowBounds, { x: 40, y: 20, k: 0.5 }, size, 12, undefined, 400)).toEqual({ left: 340, top: 20 + 150 - 19 });
    });

    it("选区贴左边缘时把工具栏推进可视区域", () => {
        const left = toolbarScreenAnchor({ left: -400, top: 200, right: -100, bottom: 300 }, viewport, size);
        expect(left.left).toBeGreaterThanOrEqual(SELECTION_TOOLBAR_WIDTH / 2 + SELECTION_TOOLBAR_SIDE_MARGIN);
    });

    it("选区贴右边缘时把工具栏拉回可视区域", () => {
        const right = toolbarScreenAnchor({ left: 1400, top: 200, right: 1700, bottom: 300 }, viewport, size);
        expect(right.left).toBeLessThanOrEqual(size.width - SELECTION_TOOLBAR_WIDTH / 2 - SELECTION_TOOLBAR_SIDE_MARGIN);
    });

    it("选区贴顶边缘时不会让工具栏被裁掉，也不压顶栏", () => {
        expect(toolbarScreenAnchor({ left: 0, top: -200, right: 200, bottom: 0 }, viewport, size).top).toBe(MIN_TOOLBAR_BOTTOM);
    });

    it("选区上方被顶栏占掉时翻到选区下方", () => {
        /* 选区上沿 100px：放上方会进到顶栏（80px）里 */
        const anchor = toolbarScreenAnchor(bounds, viewport, size);
        expect(anchor.top - SELECTION_TOOLBAR_HEIGHT).toBeGreaterThanOrEqual(CANVAS_TOP_BAR_SAFE_INSET + 12);
        expect(anchor.top).toBe(300 + 12 + SELECTION_TOOLBAR_HEIGHT);
    });

    it("选区占满整屏、上下都放不下时贴在顶栏下沿", () => {
        expect(toolbarScreenAnchor({ left: 0, top: 50, right: 800, bottom: 740 }, viewport, size).top).toBe(MIN_TOOLBAR_BOTTOM);
    });

    it("可传入自定义顶部安全区（例如无顶栏的嵌入场景）", () => {
        expect(toolbarScreenAnchor(bounds, viewport, size, 12, 0).top).toBe(100 - 32);
    });

    it("选区贴底边缘时仍留在可视区域内", () => {
        expect(toolbarScreenAnchor({ left: 0, top: 900, right: 200, bottom: 1000 }, viewport, size).top).toBeLessThanOrEqual(size.height - CANVAS_BOTTOM_DOCK_SAFE_INSET - 12);
    });

    it("翻到选区下方时不进入底部 Dock（UX：900 高视口打组按钮 y=818–846 被 Dock 盖住）", () => {
        /* 实测场景：选区上沿 y=100 压顶栏 → 翻到下方；选区下沿 y=770 → below = 822，修前 maxTop=888 放行，正好压在 Dock（上沿 821）上 */
        const tall = { width: 1440, height: 900 };
        const anchor = toolbarScreenAnchor({ left: 300, top: 100, right: 1080, bottom: 770 }, viewport, tall);
        expect(anchor.top).toBeLessThanOrEqual(tall.height - CANVAS_BOTTOM_DOCK_SAFE_INSET - 12);
        /* 下方放不下 → 贴在顶栏下沿 */
        expect(anchor.top).toBe(MIN_TOOLBAR_BOTTOM);
    });

    it("下方空间足够时仍翻到选区下方，且底边在 Dock 上沿之上", () => {
        const tall = { width: 1440, height: 900 };
        const anchor = toolbarScreenAnchor({ left: 300, top: 100, right: 1080, bottom: 500 }, viewport, tall);
        expect(anchor.top).toBe(500 + 12 + SELECTION_TOOLBAR_HEIGHT);
        expect(anchor.top).toBeLessThanOrEqual(900 - CANVAS_BOTTOM_DOCK_SAFE_INSET - 12);
    });

    it("组激活时可自定义更大的间距，给组菜单让位", () => {
        expect(toolbarScreenAnchor(lowBounds, viewport, size, 36).top).toBe(264);
    });

    it("放大后节点标签变高，间距随之加大，仍不压标签", () => {
        const zoom = { x: 0, y: 0, k: 2 };
        const anchor = toolbarScreenAnchor(lowBounds, zoom, { width: 2400, height: 1400 }, 36);
        const labelTop = lowBounds.top * 2 - NODE_LABEL_WORLD_EXTENT * 2;
        expect(anchor.top).toBeLessThanOrEqual(labelTop - 6);
    });

    it("画布比工具栏还窄时退化为居中，不产出越界坐标", () => {
        const narrow = toolbarScreenAnchor(bounds, viewport, { width: 400, height: 300 });
        expect(narrow.left).toBe(200);
        expect(narrow.top).toBeGreaterThanOrEqual(SELECTION_TOOLBAR_HEIGHT + 12);
        expect(narrow.top).toBeLessThanOrEqual(300 - 12);
    });
});

describe("实测宽度夹边（N2：工具条实测 742，估算 620 时左缘伸出 -49px）", () => {
    it("按传入的实测宽度夹边：1280 宽、选区在最左，工具条左缘 = 16", () => {
        const anchor = toolbarScreenAnchor({ left: 0, top: 300, right: 200, bottom: 400 }, viewport, size, 12, undefined, 742);
        expect(anchor.left - 742 / 2).toBe(16);
    });

    it("右侧同样夹在视口内 16px", () => {
        const anchor = toolbarScreenAnchor({ left: 1200, top: 300, right: 1400, bottom: 400 }, viewport, size, 12, undefined, 742);
        expect(anchor.left + 742 / 2).toBe(1280 - 16);
    });

    it("selectionToolbarOffsetX：锚点按旧估算 620 算出的中心，仍能用实测 742 拉回可视区", () => {
        const staleCenter = 620 / 2 + 12; /* 322：旧逻辑给出的中心，按 742 宽左缘是 -49 */
        const dx = selectionToolbarOffsetX(staleCenter, 742, 1440);
        expect(staleCenter - 742 / 2).toBe(-49);
        expect(staleCenter + dx - 742 / 2).toBe(16);
    });

    it("selectionToolbarOffsetX：右缘超出时向左推回，右边距 16", () => {
        const dx = selectionToolbarOffsetX(1400, 742, 1440);
        expect(1400 + dx + 742 / 2).toBe(1440 - 16);
    });

    it("selectionToolbarOffsetX：本来就在可视区内时不动", () => {
        expect(selectionToolbarOffsetX(720, 742, 1440)).toBe(0);
    });

    it("selectionToolbarOffsetX：工具条比可视区还宽时左缘贴 16，保证第一个操作可见", () => {
        const dx = selectionToolbarOffsetX(195, 742, 390);
        expect(195 + dx - 742 / 2).toBe(16);
    });

    it("selectionToolbarOffsetX：尚未测到尺寸（0）时不位移", () => {
        expect(selectionToolbarOffsetX(100, 0, 1440)).toBe(0);
        expect(selectionToolbarOffsetX(100, 742, 0)).toBe(0);
    });
});

describe("nodeLabelClearance（N7：工具条不压节点左上/右上的「图片1」标签）", () => {
    it("随缩放线性增长，并始终留 6px 屏幕间距", () => {
        expect(nodeLabelClearance(1)).toBe(NODE_LABEL_WORLD_EXTENT + 6);
        expect(nodeLabelClearance(0.5)).toBe(NODE_LABEL_WORLD_EXTENT / 2 + 6);
        expect(nodeLabelClearance(0)).toBe(6);
    });
});

describe("groupLabelScreenAnchor", () => {
    it("1 倍缩放下贴在组框左上角上方", () => {
        expect(groupLabelScreenAnchor(bounds, viewport, size)).toEqual({ left: 408, top: 80 });
    });

    it("画布缩放后按同一 viewport 换算，位置立即跟着变（不再等 commit）", () => {
        const zoomed = groupLabelScreenAnchor(bounds, { x: 40, y: 20, k: 0.5 }, size);
        expect(zoomed).toEqual({ left: 248, top: 50 });
        expect(zoomed.left).not.toBe(groupLabelScreenAnchor(bounds, viewport, size).left);
    });

    it("平移与缩放叠加时仍跟着组框走", () => {
        expect(groupLabelScreenAnchor(bounds, { x: -120, y: 60, k: 2 }, size)).toEqual({ left: 688, top: 240 });
    });

    it("组框移出视口时收敛到边缘，不产出负坐标", () => {
        const offscreen = groupLabelScreenAnchor({ left: -2000, top: -2000, right: -1900, bottom: -1900 }, viewport, size);
        expect(offscreen.left).toBeGreaterThanOrEqual(8);
        expect(offscreen.top).toBeGreaterThanOrEqual(8);
    });
});
