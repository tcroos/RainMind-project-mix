/**
 * 画布节点放置与视口适配工具（纯函数，便于单测）。
 *
 * - findFreePlacement：以目标点为中心，按「节点尺寸网格 + 由近到远的螺旋环」找第一个不与已有节点
 *   （含间距）重叠的位置，返回节点左上角坐标。
 * - revealRectViewport：节点不在可视区域内时，计算把它平移到视口中心的新视口（保持缩放）。
 * - fitViewportToRects：缩放到全部内容（带 padding，最大 100%），空画布回到原点 100%。
 */
import type { CanvasNodeData, Position, ViewportTransform } from "../types";

import { CANVAS_MIN_ZOOM } from "./canvas-zoom";

export type CanvasRect = { x: number; y: number; width: number; height: number };
export type CanvasSize = { width: number; height: number };
export type CanvasPadding = { top: number; right: number; bottom: number; left: number };

/** 新节点与已有节点之间至少留出的世界坐标间距。 */
export const CANVAS_PLACEMENT_GAP = 32;
/** 螺旋查找的最大环数；超过后退回到所有节点包围盒右侧。 */
export const CANVAS_PLACEMENT_MAX_RINGS = 24;
/** 缩放到全部内容时四周留白（屏幕像素）：顶部让出顶栏、底部让出工具栏。 */
export const CANVAS_FIT_PADDING: CanvasPadding = { top: 96, right: 80, bottom: 128, left: 80 };
/** 缩放到全部内容时的最大缩放（100%），避免只有一两个节点时被放得很大。 */
export const CANVAS_FIT_MAX_ZOOM = 1;

export function nodeRect(node: Pick<CanvasNodeData, "position" | "width" | "height">): CanvasRect {
    return { x: node.position.x, y: node.position.y, width: node.width, height: node.height };
}

export function rectsOverlap(a: CanvasRect, b: CanvasRect, gap = 0) {
    return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}

export function boundsOfRects(rects: CanvasRect[]): CanvasRect | null {
    if (!rects.length) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const rect of rects) {
        left = Math.min(left, rect.x);
        top = Math.min(top, rect.y);
        right = Math.max(right, rect.x + rect.width);
        bottom = Math.max(bottom, rect.y + rect.height);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * 以 center 为中心找一个能放下 width x height 的空位，返回左上角。
 *
 * 候选位置有两类：
 * - 紧贴已有节点四周（右/左/下/上，各按起边、居中、末边对齐），让新节点和已有内容排得紧凑整齐；
 * - 以节点尺寸（含间距）为步长的螺旋网格，保证总能找到空位。
 * 所有候选按「离中心的视口相对距离」排序（dy 乘以视口宽高比，宽屏上优先横向排开），取第一个空位。
 */
export function findFreePlacement({
    center,
    width,
    height,
    obstacles,
    gap = CANVAS_PLACEMENT_GAP,
    maxRings = CANVAS_PLACEMENT_MAX_RINGS,
    aspect = 16 / 10,
}: {
    center: Position;
    width: number;
    height: number;
    obstacles: CanvasRect[];
    gap?: number;
    maxRings?: number;
    /** 视口宽 / 高，用于把纵向距离换算成和横向可比的「视口相对距离」。 */
    aspect?: number;
}): Position {
    const origin = { x: center.x - width / 2, y: center.y - height / 2 };
    const isFree = (x: number, y: number) => {
        const candidate = { x, y, width, height };
        return obstacles.every((obstacle) => !rectsOverlap(candidate, obstacle, gap));
    };
    if (isFree(origin.x, origin.y)) return origin;

    const weight = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    const candidates: Array<{ x: number; y: number; distance: number; order: number }> = [];
    const push = (x: number, y: number) => {
        const dx = x - origin.x;
        const dy = y - origin.y;
        candidates.push({ x, y, distance: Math.hypot(dx, dy * weight), order: candidates.length });
    };

    const stepX = width + gap;
    const stepY = height + gap;
    const reach = Math.max(stepX, stepY) * (maxRings + 1);
    for (const obstacle of obstacles) {
        if (Math.abs(obstacle.x + obstacle.width / 2 - center.x) > reach + obstacle.width || Math.abs(obstacle.y + obstacle.height / 2 - center.y) > reach + obstacle.height) continue;
        const right = obstacle.x + obstacle.width + gap;
        const left = obstacle.x - gap - width;
        const below = obstacle.y + obstacle.height + gap;
        const above = obstacle.y - gap - height;
        const alignTop = obstacle.y;
        const alignMiddle = obstacle.y + (obstacle.height - height) / 2;
        const alignBottom = obstacle.y + obstacle.height - height;
        const alignLeft = obstacle.x;
        const alignCenter = obstacle.x + (obstacle.width - width) / 2;
        const alignRight = obstacle.x + obstacle.width - width;
        for (const y of [alignTop, alignMiddle, alignBottom]) {
            push(right, y);
            push(left, y);
        }
        for (const x of [alignLeft, alignCenter, alignRight]) {
            push(x, below);
            push(x, above);
        }
    }
    for (let ring = 1; ring <= maxRings; ring += 1) {
        for (let i = -ring; i <= ring; i += 1) {
            for (let j = -ring; j <= ring; j += 1) {
                if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
                push(origin.x + i * stepX, origin.y + j * stepY);
            }
        }
    }

    candidates.sort((a, b) => a.distance - b.distance || a.order - b.order);
    for (const candidate of candidates) {
        if (isFree(candidate.x, candidate.y)) return { x: candidate.x, y: candidate.y };
    }

    const bounds = boundsOfRects(obstacles);
    return bounds ? { x: bounds.x + bounds.width + gap, y: origin.y } : origin;
}

/** 当前视口在世界坐标中的可见矩形。 */
export function viewportWorldRect(viewport: ViewportTransform, size: CanvasSize): CanvasRect {
    return { x: -viewport.x / viewport.k, y: -viewport.y / viewport.k, width: size.width / viewport.k, height: size.height / viewport.k };
}

/**
 * rect 已完整落在视口内（留 margin 屏幕像素）时返回 null；
 * 否则返回把 rect 中心平移到视口中心的新视口，缩放不变。
 */
export function revealRectViewport(viewport: ViewportTransform, size: CanvasSize, rect: CanvasRect, margin = 48): ViewportTransform | null {
    const visible = viewportWorldRect(viewport, size);
    const inset = margin / viewport.k;
    const inside = rect.x >= visible.x + inset && rect.y >= visible.y + inset && rect.x + rect.width <= visible.x + visible.width - inset && rect.y + rect.height <= visible.y + visible.height - inset;
    if (inside) return null;
    return {
        x: size.width / 2 - (rect.x + rect.width / 2) * viewport.k,
        y: size.height / 2 - (rect.y + rect.height / 2) * viewport.k,
        k: viewport.k,
    };
}

/** 缩放到全部内容；没有内容时回到原点 100%（原点位于视口中心）。 */
export function fitViewportToRects(
    rects: CanvasRect[],
    size: CanvasSize,
    { padding = CANVAS_FIT_PADDING, maxZoom = CANVAS_FIT_MAX_ZOOM, minZoom = CANVAS_MIN_ZOOM }: { padding?: CanvasPadding; maxZoom?: number; minZoom?: number } = {},
): ViewportTransform {
    const bounds = boundsOfRects(rects);
    if (!bounds) return { x: size.width / 2, y: size.height / 2, k: 1 };
    const availableWidth = Math.max(1, size.width - padding.left - padding.right);
    const availableHeight = Math.max(1, size.height - padding.top - padding.bottom);
    const contentWidth = Math.max(1, bounds.width);
    const contentHeight = Math.max(1, bounds.height);
    const k = Math.min(maxZoom, Math.max(minZoom, Math.min(availableWidth / contentWidth, availableHeight / contentHeight)));
    const centerX = padding.left + availableWidth / 2;
    const centerY = padding.top + availableHeight / 2;
    return {
        x: centerX - (bounds.x + contentWidth / 2) * k,
        y: centerY - (bounds.y + contentHeight / 2) * k,
        k,
    };
}
