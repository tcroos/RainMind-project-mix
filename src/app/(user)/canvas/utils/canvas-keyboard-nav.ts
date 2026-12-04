import { CanvasNodeType, type CanvasNodeData } from "../types";

/**
 * 画布键盘导航（第 16 条）：
 * - 节点是「组合控件」：画布里同一时刻只有一个节点 tabIndex=0（roving tabindex），其余 -1；
 *   从顶栏 Tab 进画布先落到这个节点，再按 Tab 按「从上到下、从左到右」逐个走节点（节点内的按钮跟在节点后面），
 *   走完最后一个节点离开画布去 Dock / 缩放条。Shift+Tab 反过来。
 * - 节点获得键盘焦点 = 选中它；Enter / Delete / Ctrl+C 等沿用第二批的选中语义；方向键微移。
 */

const NODE_TYPE_LABEL: Record<string, string> = {
    [CanvasNodeType.Image]: "图片",
    [CanvasNodeType.Panorama]: "全景图",
    [CanvasNodeType.Video]: "视频",
    [CanvasNodeType.Audio]: "音频",
    [CanvasNodeType.Text]: "文字",
    [CanvasNodeType.Config]: "生成配置",
};

const STATUS_LABEL: Record<string, string> = {
    loading: "生成中",
    error: "失败",
    needs_review: "待确认",
    cancelled: "已取消",
};

/** 读屏念出来的节点名：「图片节点：海边日落，生成中」。标题缺省时用提示词/正文前 24 个字 */
export function canvasNodeAccessibleLabel(node: Pick<CanvasNodeData, "type" | "title" | "metadata">, selected = false) {
    const type = NODE_TYPE_LABEL[node.type] || "画布";
    const raw = (node.title || node.metadata?.prompt || (node.type === CanvasNodeType.Text ? node.metadata?.content : "") || "").replace(/\s+/g, " ").trim();
    const name = raw.length > 24 ? `${raw.slice(0, 24)}…` : raw;
    const parts = [`${type}节点${name ? `：${name}` : ""}`];
    const uploading = node.metadata?.uploadState === "uploading";
    const status = uploading ? "上传中" : STATUS_LABEL[node.metadata?.status || ""];
    if (status) parts.push(status);
    else if (!node.metadata?.content && node.type !== CanvasNodeType.Config) parts.push("空");
    if (selected) parts.push("已选中");
    return parts.join("，");
}

type Box = { id: string; x: number; y: number; width: number; height: number };

/**
 * 键盘顺序：先按行（上边缘落在当前行首节点高度一半以内算同一行），行内从左到右。
 * 比单纯按 y 排序更接近阅读顺序：同一行里高矮不一的节点不会因为上边缘差几像素就被拆开。
 */
export function canvasKeyboardOrder<T extends Box>(nodes: readonly T[]): T[] {
    const byTop = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
    const rows: T[][] = [];
    let row: T[] = [];
    let rowTop = 0;
    let rowHalf = 0;
    for (const node of byTop) {
        if (row.length && node.y < rowTop + rowHalf) {
            row.push(node);
            continue;
        }
        if (row.length) rows.push(row);
        row = [node];
        rowTop = node.y;
        rowHalf = Math.max(1, node.height / 2);
    }
    if (row.length) rows.push(row);
    return rows.flatMap((items) => items.sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id)));
}

/** 方向键微移量（世界坐标）：8，按住 Shift 40 */
export function canvasNudgeDelta(key: string, shiftKey: boolean): { x: number; y: number } | null {
    const step = shiftKey ? 40 : 8;
    if (key === "ArrowLeft") return { x: -step, y: 0 };
    if (key === "ArrowRight") return { x: step, y: 0 };
    if (key === "ArrowUp") return { x: 0, y: -step };
    if (key === "ArrowDown") return { x: 0, y: step };
    return null;
}

const TABBABLE_SELECTOR = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled]):not([type='hidden'])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "audio[controls]",
    "video[controls]",
    "[contenteditable='true']",
    "[tabindex]:not([tabindex='-1'])",
].join(",");

function isRendered(element: Element) {
    if (element.closest("[inert],[aria-hidden='true']")) return false;
    const checkVisibility = (element as HTMLElement & { checkVisibility?: (options?: object) => boolean }).checkVisibility;
    if (typeof checkVisibility === "function") return checkVisibility.call(element, { checkVisibilityCSS: true });
    return (element as HTMLElement).getClientRects?.().length > 0;
}

/** 容器内可 Tab 的元素（文档顺序，跳过隐藏的、tabIndex<0 的） */
export function tabbableWithin(root: ParentNode, exclude?: Element | null): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter((element) => element !== exclude && element.tabIndex >= 0 && isRendered(element));
}

/** 画布之外、文档顺序在画布之后（direction=1）或之前（-1）最近的一个可 Tab 元素 */
export function tabbableOutside(container: Element, direction: 1 | -1, root: ParentNode = document): HTMLElement | null {
    const all = tabbableWithin(root).filter((element) => !container.contains(element));
    if (direction > 0) return all.find((element) => Boolean(container.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) ?? null;
    for (let index = all.length - 1; index >= 0; index -= 1) {
        if (container.compareDocumentPosition(all[index]) & Node.DOCUMENT_POSITION_PRECEDING) return all[index];
    }
    return null;
}

export type CanvasTabStep = { kind: "element"; element: HTMLElement } | { kind: "node"; nodeId: string; edge: "first" | "last" } | { kind: "leave"; direction: 1 | -1 };

/**
 * Tab / Shift+Tab 在节点里该去哪：
 * - 从节点本身 Tab → 节点内第一个控件，没有就下一个节点；
 * - 从节点内控件 Tab → 节点内下一个控件，没有就下一个节点；
 * - Shift+Tab 镜像：控件 → 上一个控件 / 节点本身；节点本身 → 上一个节点的最后一个控件（没有就那个节点本身）。
 * 没有下一个/上一个节点时离开画布。
 */
export function canvasTabStep(input: { nodeElement: HTMLElement; current: Element; order: readonly string[]; direction: 1 | -1 }): CanvasTabStep {
    const { nodeElement, current, order, direction } = input;
    const nodeId = nodeElement.dataset.nodeId || "";
    const inner = tabbableWithin(nodeElement, nodeElement);
    const index = current === nodeElement ? -1 : inner.findIndex((element) => element === current || element.contains(current));
    const neighbor = () => {
        const position = order.indexOf(nodeId);
        const nextId = position < 0 ? null : order[position + direction];
        return nextId ? ({ kind: "node", nodeId: nextId, edge: direction > 0 ? "first" : "last" } as const) : ({ kind: "leave", direction } as const);
    };
    if (direction > 0) {
        const next = inner[index + 1];
        return next ? { kind: "element", element: next } : neighbor();
    }
    if (current === nodeElement) return neighbor();
    if (index > 0) return { kind: "element", element: inner[index - 1] };
    return { kind: "element", element: nodeElement };
}
