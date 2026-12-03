/**
 * 画布底栏（缩放控件 · Dock · Agent 呼吸球）的布局计算。
 *
 * 规则：
 * - Dock 只能待在「缩放控件右缘 + 间距」到「呼吸球左缘 − 间距」这条车道里；
 *   能放在画布正中就放正中，放不下就在车道内夹边，绝不压到两侧控件。
 * - 车道放不下完整 Dock 时，先把缩放控件收成紧凑态（隐藏滑杆），
 *   还放不下再按优先级把次要按钮收进「更多」。
 * - 选择 + 三个主创建（视频 / 图片 / 文字）是常驻按钮（pinned），不进「更多」。
 *   以前常驻的是「选择 / 下载 / 删除」：Agent 停靠后的 1024 宽只剩车道 ~240px，Dock 上只剩选择、两个置灰的下载/删除和「更多」，
 *   新建图片/视频/文字全进了「更多」（第 20 条）。下载/删除在节点悬停条、多选工具条、右键菜单、Delete 键都有入口，
 *   没选区时还是置灰的，所以挤不下时它们先进「更多」；放得下时位置和置灰行为不变。
 * - 「清空画布」是低频的破坏性操作，最先收进「更多」。
 *
 * 这里只有纯函数和常量，组件和单测共用同一套数字。
 */

export type CanvasDockItemId =
    | "tool-mode"
    | "tool-undo"
    | "tool-redo"
    | "tool-style"
    | "tool-video"
    | "tool-image"
    | "tool-text"
    | "tool-audio"
    | "tool-panorama"
    | "tool-upload"
    | "tool-assets"
    | "tool-auto-layout"
    | "tool-download"
    | "tool-delete"
    | "tool-shortcuts"
    | "tool-clear";

export type CanvasDockItemKind = "button" | "primary" | "download";

export type CanvasDockItemSpec = {
    id: CanvasDockItemId;
    /** 同组按钮之间不画分隔线，组与组之间画一条 */
    group: number;
    kind?: CanvasDockItemKind;
    /** 常驻：任何宽度下都留在 Dock 上 */
    pinned?: boolean;
};

/** Dock 上按钮的顺序（从左到右） */
export const CANVAS_DOCK_ITEMS: readonly CanvasDockItemSpec[] = [
    { id: "tool-mode", group: 0, kind: "primary", pinned: true },
    { id: "tool-undo", group: 0 },
    { id: "tool-redo", group: 0 },
    { id: "tool-style", group: 1 },
    { id: "tool-video", group: 2, pinned: true },
    { id: "tool-image", group: 2, pinned: true },
    { id: "tool-text", group: 2, pinned: true },
    { id: "tool-audio", group: 2 },
    { id: "tool-panorama", group: 2 },
    { id: "tool-upload", group: 2 },
    { id: "tool-assets", group: 3 },
    { id: "tool-auto-layout", group: 3 },
    { id: "tool-download", group: 4, kind: "download" },
    { id: "tool-delete", group: 4 },
    { id: "tool-shortcuts", group: 5 },
    { id: "tool-clear", group: 5 },
];

/** 空间不够时的收纳顺序：越靠前越先进「更多」 */
export const CANVAS_DOCK_COLLAPSE_ORDER: readonly CanvasDockItemId[] = [
    "tool-clear",
    "tool-shortcuts",
    "tool-panorama",
    "tool-audio",
    "tool-auto-layout",
    "tool-assets",
    "tool-style",
    "tool-redo",
    "tool-download",
    "tool-delete",
    "tool-upload",
    "tool-undo",
];

export type CanvasDockMetrics = {
    /** 普通图标按钮宽 */
    button: number;
    /** 主按钮（选择/小手）宽 */
    primary: number;
    /** 下载按钮宽（图标 + 数量，固定宽度，数量变化不撑宽） */
    download: number;
    /** 「更多」按钮宽 */
    more: number;
    /** flex gap */
    gap: number;
    /** 分隔线占位（1px 线 + 左右 margin）；0 表示该布局不画分隔线 */
    divider: number;
    /** 左右 padding + 边框 */
    chrome: number;
};

/** 桌面：按钮 32、主按钮 36、gap 6、分隔线 1+4+4、padding 10×2 + 边框 1×2 */
export const DESKTOP_DOCK_METRICS: CanvasDockMetrics = { button: 32, primary: 36, download: 52, more: 32, gap: 6, divider: 9, chrome: 22 };
/** 触屏 / ≤768：按钮 36（global-canvas-responsive.css），不画分隔线 */
export const TOUCH_DOCK_METRICS: CanvasDockMetrics = { button: 36, primary: 36, download: 52, more: 36, gap: 6, divider: 0, chrome: 22 };

/** 与 canvas-zoom-controls.tsx / CSS 对应的几何常量 */
export const CANVAS_BOTTOM_BAR = {
    /** 桌面：缩放控件 left-5、呼吸球 right-5 */
    desktopEdge: 20,
    /** 触屏：左右留 12 */
    touchEdge: 12,
    /** Dock 与两侧控件的最小间距 */
    desktopGap: 16,
    touchGap: 10,
    /** 呼吸球托盘（.canvas-agent-orb-shell）宽 */
    orbWidth: 62,
    /** 缩放控件完整宽度 / 收起滑杆后的宽度（滑杆 80 + 一个 gap 4） */
    zoomFullWidth: 312,
    zoomCompactWidth: 228,
} as const;

/** 和 global-canvas-responsive.css 的移动端断点保持一致 */
export const CANVAS_TOUCH_LAYOUT_QUERY = "(max-width: 768px), (hover: none) and (pointer: coarse)";

function itemWidth(item: CanvasDockItemSpec, metrics: CanvasDockMetrics) {
    if (item.kind === "primary") return metrics.primary;
    if (item.kind === "download") return metrics.download;
    return metrics.button;
}

/** 给定要显示的按钮（保持 CANVAS_DOCK_ITEMS 顺序），算 Dock 的外宽 */
export function measureCanvasDockWidth(visibleIds: readonly CanvasDockItemId[], metrics: CanvasDockMetrics, withMore: boolean, items: readonly CanvasDockItemSpec[] = CANVAS_DOCK_ITEMS) {
    const visible = new Set(visibleIds);
    const shown = items.filter((item) => visible.has(item.id));
    let children = 0;
    let width = 0;
    let lastGroup: number | null = null;
    for (const item of shown) {
        if (metrics.divider > 0 && lastGroup !== null && item.group !== lastGroup) {
            width += metrics.divider;
            children += 1;
        }
        width += itemWidth(item, metrics);
        children += 1;
        lastGroup = item.group;
    }
    if (withMore) {
        if (metrics.divider > 0 && children > 0) {
            width += metrics.divider;
            children += 1;
        }
        width += metrics.more;
        children += 1;
    }
    return metrics.chrome + width + Math.max(0, children - 1) * metrics.gap;
}

export type CanvasDockItemPlan = {
    visible: CanvasDockItemId[];
    overflow: CanvasDockItemId[];
    width: number;
};

/** 在 available 宽度内决定哪些按钮留在 Dock、哪些进「更多」 */
export function planCanvasDockItems(available: number, metrics: CanvasDockMetrics, items: readonly CanvasDockItemSpec[] = CANVAS_DOCK_ITEMS): CanvasDockItemPlan {
    const all = items.map((item) => item.id);
    const fullWidth = measureCanvasDockWidth(all, metrics, false, items);
    if (fullWidth <= available) return { visible: all, overflow: [], width: fullWidth };

    const pinned = new Set(items.filter((item) => item.pinned).map((item) => item.id));
    const order = [...CANVAS_DOCK_COLLAPSE_ORDER.filter((id) => all.includes(id) && !pinned.has(id)), ...all.filter((id) => !pinned.has(id) && !CANVAS_DOCK_COLLAPSE_ORDER.includes(id))];
    const hidden = new Set<CanvasDockItemId>();
    for (const id of order) {
        hidden.add(id);
        const visible = all.filter((itemId) => !hidden.has(itemId));
        const width = measureCanvasDockWidth(visible, metrics, true, items);
        if (width <= available) return { visible, overflow: all.filter((itemId) => hidden.has(itemId)), width };
    }
    const visible = all.filter((itemId) => !hidden.has(itemId));
    return { visible, overflow: all.filter((itemId) => hidden.has(itemId)), width: measureCanvasDockWidth(visible, metrics, true, items) };
}

/** 在车道 [laneStart, laneEnd] 内放置宽 width 的 Dock：优先画布居中，放不下就夹边 */
export function placeCanvasDock({ containerWidth, width, laneStart, laneEnd }: { containerWidth: number; width: number; laneStart: number; laneEnd: number }) {
    const laneWidth = Math.max(0, laneEnd - laneStart);
    if (width >= laneWidth) return { left: laneStart, maxWidth: laneWidth };
    const ideal = containerWidth / 2 - width / 2;
    /* 画布正中放得下就放正中；放不下时在车道里居中，而不是贴着车道一侧（以前会偏离中心 65–72px，视觉上明显歪） */
    const fitsCentered = ideal >= laneStart && ideal + width <= laneEnd;
    const left = fitsCentered ? ideal : laneStart + (laneWidth - width) / 2;
    return { left: Math.round(left), maxWidth: laneWidth };
}

export type CanvasBottomBarInput = {
    containerWidth: number;
    touch: boolean;
    /** 实测的缩放控件右缘（相对容器）；null 表示不在同一行或没测到，用常量推算 */
    zoomRight?: number | null;
    /** 实测的呼吸球托盘左缘（相对容器）；null 表示没有呼吸球 */
    orbLeft?: number | null;
    /** 是否有呼吸球，默认有 */
    hasOrb?: boolean;
};

export type CanvasBottomBarPlan = CanvasDockItemPlan & {
    /** 缩放控件是否收起滑杆 */
    zoomCompact: boolean;
    laneStart: number;
    laneEnd: number;
    left: number;
    maxWidth: number;
};

function laneEndFor({ containerWidth, touch, orbLeft, hasOrb = true }: CanvasBottomBarInput) {
    const edge = touch ? CANVAS_BOTTOM_BAR.touchEdge : CANVAS_BOTTOM_BAR.desktopEdge;
    const gap = touch ? CANVAS_BOTTOM_BAR.touchGap : CANVAS_BOTTOM_BAR.desktopGap;
    if (!hasOrb) return containerWidth - edge;
    const orb = orbLeft ?? containerWidth - edge - CANVAS_BOTTOM_BAR.orbWidth;
    return orb - gap;
}

/** 缩放控件只看容器宽度就能决定要不要收起滑杆（两个组件各算一遍，结果一致） */
export function shouldCompactCanvasZoom(containerWidth: number, touch: boolean, hasOrb = true) {
    if (touch) return false;
    const laneStart = CANVAS_BOTTOM_BAR.desktopEdge + CANVAS_BOTTOM_BAR.zoomFullWidth + CANVAS_BOTTOM_BAR.desktopGap;
    const laneEnd = laneEndFor({ containerWidth, touch, hasOrb });
    const full = measureCanvasDockWidth(
        CANVAS_DOCK_ITEMS.map((item) => item.id),
        DESKTOP_DOCK_METRICS,
        false,
    );
    return laneEnd - laneStart < full;
}

/** 整条底栏的布局 */
export function planCanvasBottomBar(input: CanvasBottomBarInput): CanvasBottomBarPlan {
    const { containerWidth, touch, hasOrb = true } = input;
    const metrics = touch ? TOUCH_DOCK_METRICS : DESKTOP_DOCK_METRICS;
    const zoomCompact = shouldCompactCanvasZoom(containerWidth, touch, hasOrb);
    let laneStart: number;
    if (touch) {
        // 触屏下缩放控件在 Dock 上方另起一行，不占车道
        laneStart = CANVAS_BOTTOM_BAR.touchEdge;
    } else {
        const zoomRight = input.zoomRight ?? CANVAS_BOTTOM_BAR.desktopEdge + (zoomCompact ? CANVAS_BOTTOM_BAR.zoomCompactWidth : CANVAS_BOTTOM_BAR.zoomFullWidth);
        laneStart = zoomRight + CANVAS_BOTTOM_BAR.desktopGap;
    }
    const laneEnd = Math.max(laneStart, laneEndFor(input));
    const items = planCanvasDockItems(laneEnd - laneStart, metrics);
    const { left, maxWidth } = placeCanvasDock({ containerWidth, width: items.width, laneStart, laneEnd });
    return { ...items, zoomCompact, laneStart, laneEnd, left, maxWidth };
}
