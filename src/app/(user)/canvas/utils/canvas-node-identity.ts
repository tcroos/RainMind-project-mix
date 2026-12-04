import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "../types";

/**
 * 节点身份（第六批 C）：常驻标题、改名、画布内搜索、链式生成后的视口跟随。
 *
 * - 标题就是 CanvasNodeData.title。用户改过名的节点带 metadata.titleCustom=true，重新生成时不再被提示词覆盖。
 * - 历史数据里有一批英文占位标题（New Generation / Note / Generated Image…），显示时换成中文类型名，不改数据。
 */

export const CANVAS_NODE_TITLE_MAX_LENGTH = 60;

const NODE_TYPE_NAME: Partial<Record<CanvasNodeType, string>> = {
    [CanvasNodeType.Image]: "图片",
    [CanvasNodeType.Panorama]: "全景图",
    [CanvasNodeType.Video]: "视频",
    [CanvasNodeType.Audio]: "音频",
    [CanvasNodeType.Text]: "文字",
    [CanvasNodeType.Config]: "生成配置",
    [CanvasNodeType.Brief]: "创作简报",
    [CanvasNodeType.Task]: "Agent 任务",
    [CanvasNodeType.BrandKit]: "品牌规范",
};

/** 代码里写死过的英文默认标题：对用户没有信息量，显示时退回类型名 */
const PLACEHOLDER_TITLES = new Set(["new generation", "note", "video", "audio", "image", "prompt", "generated image", "generated panorama", "generated text", "assistant text"]);

export function canvasNodeTypeName(type: CanvasNodeType) {
    return NODE_TYPE_NAME[type] || "节点";
}

/** 节点常驻标题的显示文字：用户名字 > 有意义的自动标题 > 中文类型名 */
export function canvasNodeDisplayName(node: Pick<CanvasNodeData, "type" | "title" | "metadata">) {
    const title = (node.title || "").replace(/\s+/g, " ").trim();
    if (title && (node.metadata?.titleCustom || !PLACEHOLDER_TITLES.has(title.toLowerCase()))) return title;
    return canvasNodeTypeName(node.type);
}

/** 改名输入的规范化：去首尾空白、折叠换行、截断；空串返回 null（表示放弃改名） */
export function normalizeCanvasNodeTitle(input: string) {
    const value = input.replace(/\s+/g, " ").trim();
    if (!value) return null;
    return Array.from(value).slice(0, CANVAS_NODE_TITLE_MAX_LENGTH).join("");
}

/** 生成改名后的节点数组；名字没变或节点不存在时原样返回（同一引用，不产生撤销步） */
export function renameCanvasNode(nodes: CanvasNodeData[], nodeId: string, input: string): CanvasNodeData[] {
    const title = normalizeCanvasNodeTitle(input);
    if (!title) return nodes;
    let changed = false;
    const next = nodes.map((node) => {
        if (node.id !== nodeId) return node;
        if (node.title === title && node.metadata?.titleCustom) return node;
        if (canvasNodeDisplayName(node) === title && node.title === title) return node;
        changed = true;
        return { ...node, title, metadata: { ...node.metadata, titleCustom: true } };
    });
    return changed ? next : nodes;
}

/** 重新生成时决定标题：用户改过名的保留，否则用自动标题 */
export function keepCustomTitle(node: Pick<CanvasNodeData, "title" | "metadata"> | undefined, autoTitle: string) {
    return node?.metadata?.titleCustom && node.title ? node.title : autoTitle;
}

export type CanvasNodeSearchMatch = { nodeId: string; field: "title" | "prompt" | "content" };

/**
 * 画布内搜索：按节点名与提示词（文字节点也搜正文）做不区分大小写的包含匹配。
 * 名字命中的排在前面，同类按阅读顺序（从上到下、从左到右）排，回车逐个定位时顺着画面走。
 */
export function searchCanvasNodes(nodes: readonly CanvasNodeData[], query: string): CanvasNodeSearchMatch[] {
    const needle = query.replace(/\s+/g, " ").trim().toLowerCase();
    if (!needle) return [];
    const matches: Array<CanvasNodeSearchMatch & { rank: number; x: number; y: number }> = [];
    for (const node of nodes) {
        const name = canvasNodeDisplayName(node).toLowerCase();
        const prompt = `${node.metadata?.prompt || ""} ${node.metadata?.sourcePrompt || ""} ${node.metadata?.composerContent || ""}`.toLowerCase();
        const content = node.type === CanvasNodeType.Text ? (node.metadata?.content || "").toLowerCase() : "";
        const field = name.includes(needle) ? "title" : prompt.includes(needle) ? "prompt" : content.includes(needle) ? "content" : null;
        if (!field) continue;
        matches.push({ nodeId: node.id, field, rank: field === "title" ? 0 : 1, x: node.position.x, y: node.position.y });
    }
    matches.sort((a, b) => a.rank - b.rank || a.y - b.y || a.x - b.x);
    return matches.map(({ nodeId, field }) => ({ nodeId, field }));
}

/** 搜索结果循环步进：direction=1 下一个，-1 上一个；current<0 视为尚未定位 */
export function stepSearchIndex(current: number, total: number, direction: 1 | -1) {
    if (total <= 0) return -1;
    if (current < 0) return direction > 0 ? 0 : total - 1;
    return (current + direction + total) % total;
}

export type CanvasSafeInsets = { top: number; right: number; bottom: number; left: number };

/** 视口里要让开的屏幕层控件：顶栏、Dock、两侧留白（屏幕像素） */
export const CANVAS_FOLLOW_INSETS: CanvasSafeInsets = { top: 96, right: 48, bottom: 112, left: 48 };

/**
 * 链式生成后的视口跟随：新节点完全落在「安全区」（视口减去顶栏/Dock 等）里就不动（返回 null）；
 * 否则只平移到刚好放下它的位置（最小位移，缩放不变）；节点比安全区还大时让它居中。
 */
export function followRectViewport(viewport: ViewportTransform, size: { width: number; height: number }, rect: { x: number; y: number; width: number; height: number }, insets: CanvasSafeInsets = CANVAS_FOLLOW_INSETS): ViewportTransform | null {
    const k = viewport.k || 1;
    const left = viewport.x + rect.x * k;
    const top = viewport.y + rect.y * k;
    const right = left + rect.width * k;
    const bottom = top + rect.height * k;
    const safeLeft = insets.left;
    const safeTop = insets.top;
    const safeRight = Math.max(safeLeft + 1, size.width - insets.right);
    const safeBottom = Math.max(safeTop + 1, size.height - insets.bottom);
    const axis = (start: number, end: number, min: number, max: number) => {
        if (end - start > max - min) return (min + max) / 2 - (start + end) / 2;
        if (start < min) return min - start;
        if (end > max) return max - end;
        return 0;
    };
    const dx = axis(left, right, safeLeft, safeRight);
    const dy = axis(top, bottom, safeTop, safeBottom);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return null;
    return { x: viewport.x + dx, y: viewport.y + dy, k };
}

/** 搜索定位：把矩形中心移到安全区中心（缩放不变）；已在中心附近（<1px）返回 null */
export function centerRectViewport(viewport: ViewportTransform, size: { width: number; height: number }, rect: { x: number; y: number; width: number; height: number }, insets: CanvasSafeInsets = CANVAS_FOLLOW_INSETS): ViewportTransform | null {
    const k = viewport.k || 1;
    const centerX = (insets.left + Math.max(insets.left + 1, size.width - insets.right)) / 2;
    const centerY = (insets.top + Math.max(insets.top + 1, size.height - insets.bottom)) / 2;
    const dx = centerX - (viewport.x + (rect.x + rect.width / 2) * k);
    const dy = centerY - (viewport.y + (rect.y + rect.height / 2) * k);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;
    return { x: viewport.x + dx, y: viewport.y + dy, k };
}

/** 平滑平移的缓动（easeOutCubic）与插值；t∈[0,1] */
export function interpolateViewport(from: ViewportTransform, to: ViewportTransform, t: number): ViewportTransform {
    const clamped = Math.min(1, Math.max(0, t));
    const eased = 1 - Math.pow(1 - clamped, 3);
    return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased, k: from.k + (to.k - from.k) * eased };
}
