/**
 * 节点生成面板（prompt panel）的屏幕层定位。
 *
 * 面板挂在画布 surface 上（屏幕坐标，不随缩放变形），这里只做纯计算：
 * - 宽度按节点屏幕宽度自适应，但夹在 [PROMPT_PANEL_MIN_WIDTH, PROMPT_PANEL_MAX_WIDTH]，且不超过可视区域；
 * - 默认放节点正下方，放不下（超出视口或压到底部工具栏 / Agent 球等障碍）就翻到节点上方；
 * - 水平居中对齐节点后夹紧到视口（留 PROMPT_PANEL_MARGIN 边距），撞到障碍时左右让开；
 * - 上下都放不下时固定在视口内避开障碍的可见带里，并给出 maxHeight 让面板内部滚动。
 * 所有坐标都相对 surface 左上角。
 */

export type PromptPanelRect = { left: number; top: number; right: number; bottom: number };
export type PromptPanelPlacement = "bottom" | "top" | "pinned";

export const PROMPT_PANEL_MIN_WIDTH = 400;
export const PROMPT_PANEL_MAX_WIDTH = 560;
export const PROMPT_PANEL_MARGIN = 16;
export const PROMPT_PANEL_GAP = 12;

/** 面板宽度：跟随节点屏幕宽度，夹在上下限之间，再受可视宽度约束；与画布缩放无关地保持合理尺寸 */
export function promptPanelWidth(nodeScreenWidth: number, containerWidth: number, margin = PROMPT_PANEL_MARGIN) {
    const preferred = Math.min(PROMPT_PANEL_MAX_WIDTH, Math.max(PROMPT_PANEL_MIN_WIDTH, Number.isFinite(nodeScreenWidth) ? nodeScreenWidth : 0));
    return Math.max(0, Math.min(preferred, containerWidth - margin * 2));
}

export type PromptPanelPositionInput = {
    container: { width: number; height: number };
    /** 节点（含其悬浮工具栏）在 surface 坐标下的矩形 */
    anchor: PromptPanelRect;
    /** 面板的自然尺寸（内容不受 maxHeight 限制时的高度） */
    panel: { width: number; height: number };
    /** 底部工具栏、Agent 球、缩放控件、顶栏等需要避开的矩形（surface 坐标） */
    obstacles?: PromptPanelRect[];
    /** 上一帧的摆放方向：仍然可行时优先沿用，避免在临界位置来回翻转抖动 */
    previous?: PromptPanelPlacement | null;
    margin?: number;
    gap?: number;
};

export type PromptPanelPosition = {
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    placement: PromptPanelPlacement;
};

function intersects(a: PromptPanelRect, b: PromptPanelRect) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
}

function validObstacles(obstacles: PromptPanelRect[] | undefined) {
    return (obstacles || []).filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
}

/** 在给定 top 上找一个不压障碍、离理想位置最近的 left；找不到返回 null */
function findLeft(top: number, width: number, height: number, idealLeft: number, minX: number, maxX: number, obstacles: PromptPanelRect[], gap: number) {
    const candidates = [clamp(idealLeft, minX, maxX - width)];
    const band = { left: minX, right: maxX, top, bottom: top + height };
    for (const rect of obstacles) {
        if (!intersects(band, rect)) continue;
        candidates.push(clamp(rect.left - gap - width, minX, maxX - width), clamp(rect.right + gap, minX, maxX - width));
    }
    candidates.sort((a, b) => Math.abs(a - idealLeft) - Math.abs(b - idealLeft));
    for (const left of candidates) {
        const rect = { left, top, right: left + width, bottom: top + height };
        if (!obstacles.some((obstacle) => intersects(rect, obstacle))) return left;
    }
    return null;
}

export function computePromptPanelPosition(input: PromptPanelPositionInput): PromptPanelPosition {
    const margin = input.margin ?? PROMPT_PANEL_MARGIN;
    const gap = input.gap ?? PROMPT_PANEL_GAP;
    const { container, anchor } = input;
    const obstacles = validObstacles(input.obstacles);
    const minX = margin;
    const maxX = Math.max(minX, container.width - margin);
    const minY = margin;
    const maxY = Math.max(minY, container.height - margin);
    const width = Math.max(0, Math.min(input.panel.width, maxX - minX));
    const height = Math.max(0, input.panel.height);
    const viewportHeight = maxY - minY;
    const idealLeft = (anchor.left + anchor.right) / 2 - width / 2;

    const order: Array<"bottom" | "top"> = input.previous === "top" ? ["top", "bottom"] : ["bottom", "top"];
    if (height <= viewportHeight) {
        for (const placement of order) {
            const top = placement === "bottom" ? anchor.bottom + gap : anchor.top - gap - height;
            if (top < minY || top + height > maxY) continue;
            const left = findLeft(top, width, height, idealLeft, minX, maxX, obstacles, gap);
            if (left !== null) return { left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.floor(viewportHeight), placement };
        }
    }

    // 上下都放不下：固定在视口内避开障碍的可见带，必要时压缩高度让面板内部滚动。
    const left = clamp(idealLeft, minX, maxX - width);
    const columnRight = left + width;
    const centerY = container.height / 2;
    let bandTop = minY;
    let bandBottom = maxY;
    for (const rect of obstacles) {
        if (rect.right <= left || rect.left >= columnRight) continue;
        if ((rect.top + rect.bottom) / 2 >= centerY) bandBottom = Math.min(bandBottom, rect.top - gap);
        else bandTop = Math.max(bandTop, rect.bottom + gap);
    }
    if (bandBottom - bandTop < Math.min(height, 160)) {
        bandTop = minY;
        bandBottom = maxY;
    }
    const available = Math.max(0, bandBottom - bandTop);
    const fitted = Math.min(height, available);
    const preferredTop = anchor.bottom + gap;
    const top = clamp(preferredTop, bandTop, bandBottom - fitted);
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.floor(available), placement: "pinned" };
}
