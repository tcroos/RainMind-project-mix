import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

import type { CanvasValueStore } from "./canvas-hover-store";

/**
 * 节点拿到的 scale 分两种（性能第 11 条）：
 * - 选中 / 靠近 / 连线中的节点：精确的已提交缩放，手柄与连接点按屏幕尺寸精确换算；
 * - 其余节点：按下面的档位向上取整的「LOD 缩放」。它们的手柄是隐藏的，内容只用 scale 选图片档位，
 *   所以缩放手势结束提交 viewport 时，只有跨档的节点才重渲染，而不是视口内所有节点。
 * 鼠标悬停到某个节点时，节点自己通过 CanvasLiveScaleContext 订阅精确缩放（见 useCanvasLiveScale）。
 */
export const CANVAS_NODE_SCALE_STEPS = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.44, 0.5, 0.6, 0.7, 0.85, 1] as const;

export function canvasNodeLodScale(scale: number) {
    if (!Number.isFinite(scale) || scale <= 0) return 1;
    if (scale >= 1) return 1;
    return CANVAS_NODE_SCALE_STEPS.find((step) => step >= scale - 1e-6) ?? 1;
}

export const CanvasLiveScaleContext = createContext<CanvasValueStore<number> | null>(null);

const NOOP_UNSUBSCRIBE = () => undefined;

/** enabled 时订阅精确的已提交缩放（悬停中的节点），否则返回 fallback，不订阅、不因缩放重渲染 */
export function useCanvasLiveScale(enabled: boolean, fallback: number) {
    const store = useContext(CanvasLiveScaleContext);
    const active = enabled && store ? store : null;
    const subscribe = useCallback((listener: () => void) => (active ? active.subscribe(listener) : NOOP_UNSUBSCRIBE), [active]);
    const getSnapshot = useCallback(() => (active ? active.get() : fallback), [active, fallback]);
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
