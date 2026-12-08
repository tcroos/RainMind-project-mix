/**
 * 节点生成面板（prompt panel）的屏幕层摆放：默认节点正下方水平居中（12/01 用户授权的固定摆放），
 * 只在放不下时夹回可见画布内——恢复 af0cf06 的「不出画布」保证，但不恢复智能避让 / 宽度自适应。
 *
 * 所有坐标相对画布 surface 左上角、屏幕像素（调用方用 getBoundingClientRect 取得，已含缩放与平移）。
 * - 水平：居中对齐节点，再夹到 [margin, surfaceWidth - panelWidth - margin]；面板比可视宽还宽时贴左边距。
 * - 垂直：先放节点下方 gap 处；下方放不下而上方放得下就放节点上方；都放不下就夹到可视带内，
 *   面板比可视高度还高时贴上边距并给出 maxHeight 让面板内部滚动。
 */

export const PROMPT_PANEL_FRAME_MARGIN = 16;
export const PROMPT_PANEL_FRAME_GAP = 12;

export type PromptPanelFrameInput = {
    surface: { width: number; height: number };
    node: { left: number; top: number; right: number; bottom: number };
    panel: { width: number; height: number };
    margin?: number;
    gap?: number;
};

export type PromptPanelFrame = { left: number; top: number; maxHeight: number };

function finite(value: number, fallback = 0) {
    return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
}

export function computePromptPanelFrame(input: PromptPanelFrameInput): PromptPanelFrame {
    const margin = input.margin ?? PROMPT_PANEL_FRAME_MARGIN;
    const gap = input.gap ?? PROMPT_PANEL_FRAME_GAP;
    const surfaceWidth = Math.max(0, finite(input.surface.width));
    const surfaceHeight = Math.max(0, finite(input.surface.height));
    const panelWidth = Math.max(0, finite(input.panel.width));
    const panelHeight = Math.max(0, finite(input.panel.height));
    const nodeLeft = finite(input.node.left);
    const nodeRight = finite(input.node.right, nodeLeft);
    const nodeTop = finite(input.node.top);
    const nodeBottom = finite(input.node.bottom, nodeTop);

    const maxHeight = Math.max(0, surfaceHeight - margin * 2);
    const shownHeight = Math.min(panelHeight, maxHeight);

    const centred = (nodeLeft + nodeRight) / 2 - panelWidth / 2;
    const left = clamp(centred, margin, surfaceWidth - panelWidth - margin);

    const minTop = margin;
    const maxTop = surfaceHeight - shownHeight - margin;
    const below = nodeBottom + gap;
    const above = nodeTop - gap - shownHeight;
    let top: number;
    if (below >= minTop && below <= maxTop) top = below;
    else if (above >= minTop && above <= maxTop) top = above;
    else top = clamp(below, minTop, maxTop);

    return { left: Math.round(left), top: Math.round(top), maxHeight: Math.floor(maxHeight) };
}
