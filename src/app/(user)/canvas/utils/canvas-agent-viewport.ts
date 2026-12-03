/**
 * Agent 执行时把新节点移进「没被 Agent 面板挡住」的那块画布（纯函数，便于单测）。
 *
 * 浮层面板压在画布右侧时，普通的「居中到视口」会把新节点放到面板底下（审查 N-c5 / N-b5）。
 * 这里先从画布可视区里扣掉面板占的那一侧，再在剩下的区域里：
 * - 目标已经完整可见 → 不动（不和用户抢视口）；
 * - 否则平移到剩余区域中心；放不下就缩小（不放大，最小 minZoom）。
 */
import type { ViewportTransform } from "../types";
import type { CanvasAgentOp } from "./canvas-agent-ops";
import { boundsOfRects, type CanvasRect, type CanvasSize } from "./canvas-node-placement";

/** 相对画布容器左上角的屏幕矩形 */
export type CanvasScreenRect = { left: number; top: number; right: number; bottom: number };

export const CANVAS_AGENT_REVEAL_SAFE = { top: 88, bottom: 100, side: 24, gap: 24 };

export function canvasFreeArea(size: CanvasSize, occluder?: CanvasScreenRect | null): CanvasScreenRect {
    const area = { left: CANVAS_AGENT_REVEAL_SAFE.side, top: CANVAS_AGENT_REVEAL_SAFE.top, right: size.width - CANVAS_AGENT_REVEAL_SAFE.side, bottom: size.height - CANVAS_AGENT_REVEAL_SAFE.bottom };
    if (!occluder) return area;
    const overlaps = occluder.left < area.right && occluder.right > area.left && occluder.top < area.bottom && occluder.bottom > area.top;
    if (!overlaps) return area;
    const leftSpace = occluder.left - area.left;
    const rightSpace = area.right - occluder.right;
    /* 面板贴哪边就让开哪边；两边都太窄（窄屏全屏面板）时不扣，交给调用方 */
    if (Math.max(leftSpace, rightSpace) < 160) return area;
    return leftSpace >= rightSpace ? { ...area, right: occluder.left - CANVAS_AGENT_REVEAL_SAFE.gap } : { ...area, left: occluder.right + CANVAS_AGENT_REVEAL_SAFE.gap };
}

export function revealRectsAvoiding(
    viewport: ViewportTransform,
    size: CanvasSize,
    rects: CanvasRect[],
    occluder?: CanvasScreenRect | null,
    { onlyIfHidden = true, minZoom = 0.25 }: { onlyIfHidden?: boolean; minZoom?: number } = {},
): ViewportTransform | null {
    const bounds = boundsOfRects(rects);
    if (!bounds) return null;
    const free = canvasFreeArea(size, occluder);
    const freeWidth = Math.max(1, free.right - free.left);
    const freeHeight = Math.max(1, free.bottom - free.top);
    const screen = { left: bounds.x * viewport.k + viewport.x, top: bounds.y * viewport.k + viewport.y, right: (bounds.x + bounds.width) * viewport.k + viewport.x, bottom: (bounds.y + bounds.height) * viewport.k + viewport.y };
    const visible = screen.left >= free.left && screen.top >= free.top && screen.right <= free.right && screen.bottom <= free.bottom;
    if (visible && onlyIfHidden) return null;
    const k = Math.max(minZoom, Math.min(viewport.k, freeWidth / Math.max(1, bounds.width), freeHeight / Math.max(1, bounds.height)));
    const centerX = (free.left + free.right) / 2;
    const centerY = (free.top + free.bottom) / 2;
    return { x: centerX - (bounds.x + bounds.width / 2) * k, y: centerY - (bounds.y + bounds.height / 2) * k, k };
}

/** 把窗口坐标的遮挡矩形换成相对画布容器的坐标 */
export function toCanvasScreenRect(rect: { left: number; top: number; right: number; bottom: number } | null | undefined, container: { left: number; top: number } | null | undefined): CanvasScreenRect | null {
    if (!rect) return null;
    const left = container?.left || 0;
    const top = container?.top || 0;
    return { left: rect.left - left, top: rect.top - top, right: rect.right - left, bottom: rect.bottom - top };
}

/** Agent ops 里新加的节点 + 连到它们上的节点（参考图），用于执行时让开面板定位；内部节点由定位方过滤 */
export function canvasAgentRevealIds(ops?: CanvasAgentOp[]) {
    const added = (ops || []).flatMap((op) => (op?.type === "add_node" && op.id ? [op.id] : []));
    if (!added.length) return [];
    const linked = (ops || []).flatMap((op) => (op?.type === "connect_nodes" && (added.includes(op.toNodeId) || added.includes(op.fromNodeId)) ? [op.fromNodeId, op.toNodeId] : []));
    return Array.from(new Set([...added, ...linked]));
}
