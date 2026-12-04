import { CanvasNodeType, type CanvasNodeData } from "../types";

/**
 * 画布「选择 / 焦点」规则（对照 Figma / tldraw）：
 * - 单击节点只选中，键盘焦点留在画布容器上，Delete / Ctrl+C / V / D 作用于节点；
 * - 选中单个节点后按 Enter 才进入输入：文字节点进入内容编辑，其它节点聚焦生成面板的提示词框；
 * - 输入框里按 Esc 回到「选中」状态：焦点交还画布容器，选区和面板保留。
 */

/** 选中单个节点时按 Enter 要做什么 */
export type CanvasEnterAction = "edit-text" | "focus-prompt" | null;

export function canvasEnterAction(node: Pick<CanvasNodeData, "type"> | null | undefined): CanvasEnterAction {
    if (!node) return null;
    if (node.type === CanvasNodeType.Text) return "edit-text";
    if (
        node.type === CanvasNodeType.Image ||
        node.type === CanvasNodeType.Panorama ||
        node.type === CanvasNodeType.Video ||
        node.type === CanvasNodeType.Audio ||
        node.type === CanvasNodeType.Config
    )
        return "focus-prompt";
    return null;
}

/** 只认「裸 Enter」：带修饰键的组合、输入法合成中的 Enter 都不触发 */
export function isPlainEnter(event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing">) {
    return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
}

/** 生成面板是否在挂载时抢焦点：只有「单击选中」打开的面板保持安静，其它入口（新建、粘贴、Enter、双击）都有输入意图 */
export function shouldAutoFocusPromptPanel(nodeId: string, quietPanelNodeId: string | null) {
    return nodeId !== quietPanelNodeId;
}

/** 把键盘焦点交还给画布容器（data-canvas-surface，tabIndex=-1） */
export function focusCanvasSurface(from?: Element | null) {
    if (typeof document === "undefined") return false;
    const surface = from?.closest<HTMLElement>("[data-canvas-surface]") || document.querySelector<HTMLElement>("[data-canvas-surface]");
    if (!surface) return false;
    surface.focus({ preventScroll: true });
    return document.activeElement === surface;
}

/** 聚焦当前打开的节点生成面板里的提示词框，光标放到末尾 */
export function focusNodePromptInput(root: ParentNode = document) {
    const panel = root.querySelector<HTMLElement>("[data-canvas-node-panel]");
    const input = panel?.querySelector<HTMLTextAreaElement>('textarea[aria-label="节点提示词"]') || panel?.querySelector<HTMLTextAreaElement>("textarea");
    if (!input) return false;
    input.focus({ preventScroll: true });
    input.setSelectionRange?.(input.value.length, input.value.length);
    return true;
}
