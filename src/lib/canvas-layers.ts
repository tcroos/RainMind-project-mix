/**
 * 画布 z-index 层级表（唯一来源）。
 *
 * 画布页里，顶栏 / 画布表面 / 悬停工具条 / 底栏 / Agent 面板都在同一个层叠上下文里比大小，
 * 以前各组件各写各的数字（悬停条 70 > Agent 60、选中工具条 85 > 顶栏 50），结果互相压。
 * 现在统一按下面的顺序从低到高排，CSS 侧同名变量见 `src/app/styles/global-canvas-overrides.css`
 * 的「画布层级表」区块，两边由 `canvas-layers.test.ts` 保持一致。
 *
 * 画布内容 < 节点 < 节点悬停工具条 < 多选/组工具条 < 生成面板 < 拖拽中的连线/剪刀
 *   < 底栏·缩放·小地图 < Agent 面板/球 < 顶栏 < 手机全屏 Agent 面板 < 右键菜单/下拉 < Modal（antd 1000）< 挂在 Modal 之上的 portal 浮层
 *
 * 节点本身在世界层（带 transform，自成层叠上下文）里排序，`node` / `nodeSelected` 只在世界层内部有效。
 */
export const CANVAS_LAYERS = {
    world: 0,
    node: 10,
    nodeSelected: 20,
    hoverToolbar: 30,
    selectionToolbar: 35,
    nodePanel: 40,
    interaction: 45,
    dock: 50,
    agent: 60,
    topbar: 70,
    /** 手机（≤768 / 触屏）上 Agent 是全屏面板：必须盖住顶栏，否则标题栏的历史/关闭按钮被顶栏挡住点不到（第 20 条） */
    agentSheet: 75,
    menu: 80,
    modal: 1000,
    portalPopover: 1200,
} as const;

export type CanvasLayer = keyof typeof CANVAS_LAYERS;

const CSS_VAR_NAMES: Record<CanvasLayer, string> = {
    world: "--canvas-z-world",
    node: "--canvas-z-node",
    nodeSelected: "--canvas-z-node-selected",
    hoverToolbar: "--canvas-z-hover-toolbar",
    selectionToolbar: "--canvas-z-selection-toolbar",
    nodePanel: "--canvas-z-node-panel",
    interaction: "--canvas-z-interaction",
    dock: "--canvas-z-dock",
    agent: "--canvas-z-agent",
    topbar: "--canvas-z-topbar",
    agentSheet: "--canvas-z-agent-sheet",
    menu: "--canvas-z-menu",
    modal: "--canvas-z-modal",
    portalPopover: "--canvas-z-portal-popover",
};

export function canvasLayerVar(layer: CanvasLayer) {
    return CSS_VAR_NAMES[layer];
}

/** 给 inline style 用：`style={{ zIndex: canvasZ("hoverToolbar") }}`，变量缺失时回落到表里的数字 */
export function canvasZ(layer: CanvasLayer) {
    return `var(${CSS_VAR_NAMES[layer]}, ${CANVAS_LAYERS[layer]})`;
}

/**
 * 顶栏占用的高度（sm 及以上是 h-20 = 80px，小屏 h-16）。
 * 浮在画布上的工具条要避开这一条，按大屏取值，小屏多留一点空隙无妨。
 */
export const CANVAS_TOP_BAR_SAFE_INSET = 80;
