import { CANVAS_TOP_BAR_SAFE_INSET } from "@/lib/canvas-layers";
import type { ViewportTransform } from "../types";
import type { CanvasBounds } from "./canvas-spatial-index";

/**
 * 多选工具条的估算屏幕宽度，只作首帧兜底。
 * 真实宽度随文案、编组状态变化（实测 742px），由工具条自己用 ResizeObserver 量出来后，
 * 经 `selectionToolbarOffsetX` 做最终的水平夹边；别再靠这个常量保证不出界。
 */
export const SELECTION_TOOLBAR_WIDTH = 742;
export const SELECTION_TOOLBAR_HEIGHT = 40;
/** 工具条左右与画布可视区边缘的最小距离 */
export const SELECTION_TOOLBAR_SIDE_MARGIN = 16;
const SCREEN_MARGIN = 12;
/**
 * 底部 Dock（canvas-toolbar.tsx：.canvas-toolbar-dock-wrap 距底 bottom-5 = 20px，行高 62px）占掉的屏幕高度。
 * Dock 层级（50）高于多选工具条（35），工具条底边必须停在 Dock 上沿再往上 SCREEN_MARGIN 处，否则「打组」等按钮被盖住
 * （实测 900 高视口：Dock 上沿 y=821，修前工具条 y=818–846）。
 */
export const CANVAS_BOTTOM_DOCK_SAFE_INSET = 20 + 62;
const ANCHOR_GAP = 12;
/**
 * 节点左上/右上的资源标签（「图片1」等，ResourceLabelBadge）在世界坐标里占的高度：
 * 字高约 19 + 与节点的 6px 间距 ≈ 26，随画布缩放。工具条底边要再留 6px 屏幕间距。
 */
export const NODE_LABEL_WORLD_EXTENT = 26;
const NODE_LABEL_SCREEN_GAP = 6;

/** 节点上方标签占掉的屏幕高度 + 间距：悬浮在节点上方的工具条至少离节点上沿这么远，才不会压住标签 */
export function nodeLabelClearance(zoom: number) {
    return NODE_LABEL_WORLD_EXTENT * Math.max(0, zoom) + NODE_LABEL_SCREEN_GAP;
}

/** 组框左上角 Group N 纯文字标签的屏幕锚点，和组框共用同一个 viewport 换算，缩放时严格跟手 */
export function groupLabelScreenAnchor(bounds: CanvasBounds, viewport: ViewportTransform, size: { width: number; height: number }) {
    return {
        left: Math.min(Math.max(8, viewport.x + bounds.left * viewport.k + 8), Math.max(8, size.width - 120)),
        top: Math.min(Math.max(8, viewport.y + bounds.top * viewport.k - 20), Math.max(8, size.height - 28)),
    };
}

/**
 * 把世界坐标的选区边界换算成工具栏的屏幕锚点。
 * 工具栏挂在屏幕层（不随画布缩放），left 是水平中心、top 是底边（贴在选区上沿）。
 * 选区贴到画布顶部或左右边缘时，把工具栏收进可视区域，避免被裁掉；底边不进入底部 Dock（bottomInset）；
 * 上方空间被顶栏占掉时翻到选区下方，不再压顶栏。
 * 与选区上沿的距离至少要让出节点上方的资源标签（nodeLabelClearance），不再压住「图片1」。
 * 水平方向按 toolbarWidth 夹边；传入实测宽度最准，缺省时用估算值，组件侧还会按实测宽度再夹一次。
 */
export function toolbarScreenAnchor(
    bounds: CanvasBounds,
    viewport: ViewportTransform,
    size: { width: number; height: number },
    gap = ANCHOR_GAP,
    topInset = CANVAS_TOP_BAR_SAFE_INSET,
    toolbarWidth = SELECTION_TOOLBAR_WIDTH,
    bottomInset = CANVAS_BOTTOM_DOCK_SAFE_INSET,
) {
    const centerX = viewport.x + ((bounds.left + bounds.right) / 2) * viewport.k;
    const topY = viewport.y + bounds.top * viewport.k - Math.max(gap, nodeLabelClearance(viewport.k));
    const halfWidth = Math.min(toolbarWidth / 2, Math.max(0, size.width / 2 - SELECTION_TOOLBAR_SIDE_MARGIN));
    const minX = halfWidth + SELECTION_TOOLBAR_SIDE_MARGIN;
    const maxX = size.width - halfWidth - SELECTION_TOOLBAR_SIDE_MARGIN;
    /* 顶栏层级高于工具栏：工具栏顶边不得进入顶栏 + 12px 间距（底边最小 = 80 + 12 + 40 = 132） */
    const minTop = Math.min(topInset + SCREEN_MARGIN + SELECTION_TOOLBAR_HEIGHT, Math.max(SELECTION_TOOLBAR_HEIGHT + SCREEN_MARGIN, size.height - SCREEN_MARGIN));
    /* 底边上限扣掉底部 Dock + 安全边距；画布矮到放不下时退回 minTop，宁可贴顶栏也不进 Dock */
    const maxTop = Math.max(minTop, size.height - bottomInset - SCREEN_MARGIN);
    let top = topY;
    if (topY < minTop) {
        /* 上方放不下：先翻到选区下方；下方也放不下（选区占满屏）就贴在顶栏下沿 */
        const below = viewport.y + bounds.bottom * viewport.k + ANCHOR_GAP + SELECTION_TOOLBAR_HEIGHT;
        top = below >= minTop && below <= maxTop ? below : minTop;
    }
    return {
        left: maxX >= minX ? Math.min(maxX, Math.max(minX, centerX)) : size.width / 2,
        top: Math.min(maxTop, Math.max(minTop, top)),
    };
}

/**
 * 按实测宽度做最终的水平夹边，返回在「以 centerX 居中」基础上需要的水平位移（px）。
 * 结果让工具条左右缘落在 [margin, containerWidth - margin] 内；工具条比可视区还宽时左缘贴 margin，
 * 宁可右侧被裁也保证第一个操作（保存到资产）可见。
 */
export function selectionToolbarOffsetX(centerX: number, toolbarWidth: number, containerWidth: number, margin = SELECTION_TOOLBAR_SIDE_MARGIN) {
    if (!(toolbarWidth > 0) || !(containerWidth > 0)) return 0;
    const naturalLeft = centerX - toolbarWidth / 2;
    const maxLeft = containerWidth - margin - toolbarWidth;
    const left = maxLeft < margin ? margin : Math.min(maxLeft, Math.max(margin, naturalLeft));
    return Math.round((left - naturalLeft) * 100) / 100;
}
