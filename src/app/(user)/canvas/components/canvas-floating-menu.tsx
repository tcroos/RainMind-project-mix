"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { CANVAS_TOP_BAR_SAFE_INSET } from "@/lib/canvas-layers";

/**
 * 画布上的浮动菜单（新建节点、连线新建、节点右键）统一挂到 body，用 `--canvas-z-menu` 定层。
 *
 * 以前新建菜单挂在世界层（带 transform、z-index: auto）里，写的 `z-[120]` 只在世界层内部有效，
 * 外层 z=50 的缩放控件和 Dock 反而压住它（style-review P1-3）。挂到 body 后层级只和层级表比。
 */

/** 顶栏下沿：菜单不许伸进顶栏 */
export const CANVAS_MENU_SAFE_TOP = CANVAS_TOP_BAR_SAFE_INSET;
/** Dock / 缩放控件上沿：Dock 是 bottom-5 + h-14 = 76px，再留 20px 空隙 */
export const CANVAS_MENU_SAFE_BOTTOM = 96;
/** 左右贴边留白 */
export const CANVAS_MENU_SIDE_MARGIN = 12;

export type CanvasMenuPlacement = {
    x: number;
    y: number;
    /** 可用竖向空间（屏幕像素），菜单比它高时用它当 max-height 并滚动 */
    maxHeight: number;
    /** 下方放不下、改为向上展开 */
    flipped: boolean;
};

/**
 * 把菜单（屏幕像素尺寸）放在锚点附近：
 * - 左右夹在 [margin, vw − margin − w]
 * - 上下夹在 [顶栏下沿, vh − Dock 安全区]；下方放不下时以锚点为底边向上展开，两边都放不下时贴着可用区域并限高
 */
export function placeCanvasMenu(
    anchor: { x: number; y: number },
    menu: { width: number; height: number },
    viewport: { width: number; height: number },
    insets: { top?: number; bottom?: number; side?: number } = {},
): CanvasMenuPlacement {
    const top = insets.top ?? CANVAS_MENU_SAFE_TOP;
    const bottomLimit = viewport.height - (insets.bottom ?? CANVAS_MENU_SAFE_BOTTOM);
    const side = insets.side ?? CANVAS_MENU_SIDE_MARGIN;

    const maxX = Math.max(side, viewport.width - side - menu.width);
    const x = Math.round(Math.min(Math.max(anchor.x, side), maxX));

    // 视口矮到连安全区都放不下：至少保留 120px，宁可压一点 Dock 也别让菜单塌成一条
    const available = Math.max(120, bottomLimit - top);
    const height = Math.min(menu.height, available);
    let y: number;
    let flipped = false;
    if (anchor.y + height <= bottomLimit) {
        y = Math.max(top, anchor.y);
    } else if (anchor.y - height >= top) {
        y = anchor.y - height;
        flipped = true;
    } else {
        y = Math.max(top, bottomLimit - height);
    }
    return { x, y: Math.round(y), maxHeight: Math.floor(available), flipped };
}

/** 读当前视口（测试/SSR 下给一个桌面默认值） */
export function canvasMenuViewport() {
    if (typeof window === "undefined") return { width: 1440, height: 900 };
    return { width: window.innerWidth, height: window.innerHeight };
}

/** 挂到 body 的菜单容器；SSR / 测试环境没有 document 时不渲染 */
export function CanvasMenuPortal({ children }: { children: ReactNode }) {
    if (typeof document === "undefined") return null;
    return createPortal(children, document.body);
}

/**
 * 菜单在 React 树里仍挂在画布表面下面，portal 出去后合成事件会沿 React 树冒泡回画布：
 * 双击会再开一个新建菜单、右键会触发画布右键、滚轮会被当成缩放。菜单内部把这些都截住。
 */
export const stopCanvasMenuEventPropagation = {
    onMouseDown: (event: React.SyntheticEvent) => event.stopPropagation(),
    onPointerDown: (event: React.SyntheticEvent) => event.stopPropagation(),
    onClick: (event: React.SyntheticEvent) => event.stopPropagation(),
    onDoubleClick: (event: React.SyntheticEvent) => event.stopPropagation(),
    onContextMenu: (event: React.SyntheticEvent) => {
        event.preventDefault();
        event.stopPropagation();
    },
    onWheel: (event: React.SyntheticEvent) => event.stopPropagation(),
} as const;
