import { useCallback, useSyncExternalStore } from "react";

/**
 * 悬停节点的独立小 store（性能第 13 条）。
 *
 * 之前 hoveredNodeId 是画布页根组件的 useState：鼠标每跨过一个节点，整页（顶栏、工具栏、模型选择器、
 * 生成面板……）都要重渲染一遍，单次 530–1360 个组件。现在把它从页面状态里拿出来，只有真正关心悬停的
 * CanvasSurface（关联高亮、资源角标）用 useSyncExternalStore 订阅。
 *
 * set 的签名和 React 的 setState 一致（值或 updater），原有调用点 setHoveredNodeId(...) 不需要改。
 */
export type CanvasValueStore<T> = {
    get: () => T;
    set: (next: T | ((current: T) => T)) => void;
    subscribe: (listener: () => void) => () => void;
};
export type CanvasHoverStore = CanvasValueStore<string | null>;

/** 最小的外部 store：值不变不通知；配合 useSyncExternalStore，只有订阅者重渲染 */
export function createCanvasValueStore<T>(initial: T): CanvasValueStore<T> {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
        get: () => value,
        set: (next) => {
            const resolved = typeof next === "function" ? (next as (current: T) => T)(value) : next;
            if (Object.is(resolved, value)) return;
            value = resolved;
            listeners.forEach((listener) => listener());
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

export function createCanvasHoverStore(initial: string | null = null): CanvasHoverStore {
    return createCanvasValueStore<string | null>(initial);
}

const NULL_SNAPSHOT = () => null;
const NOOP_SUBSCRIBE = () => () => undefined;

/** 订阅当前悬停的节点 id；store 缺省时恒为 null */
export function useCanvasHoveredNodeId(store: CanvasHoverStore | null | undefined) {
    const subscribe = useCallback((listener: () => void) => (store ? store.subscribe(listener) : NOOP_SUBSCRIBE()), [store]);
    const getSnapshot = store ? store.get : NULL_SNAPSHOT;
    return useSyncExternalStore(subscribe, getSnapshot, NULL_SNAPSHOT);
}

/**
 * 悬停/单选时需要高亮的「活动节点」：多选时没有；否则悬停优先，其次唯一选中的节点。
 * 与原 use-canvas-interaction-core 的推导保持一致。
 */
export function canvasActiveNodeId(hoveredNodeId: string | null, selectedNodeIds: ReadonlySet<string>) {
    if (selectedNodeIds.size > 1) return null;
    if (hoveredNodeId) return hoveredNodeId;
    if (selectedNodeIds.size === 1) return selectedNodeIds.values().next().value ?? null;
    return null;
}

/** 活动节点及其直接上下游：节点集合 + 连线集合 */
export function canvasRelatedHighlight(activeNodeId: string | null, connections: ReadonlyArray<{ id: string; fromNodeId: string; toNodeId: string }>) {
    const nodeIds = new Set<string>();
    const connectionIds = new Set<string>();
    if (!activeNodeId) return { nodeIds, connectionIds };
    nodeIds.add(activeNodeId);
    connections.forEach((connection) => {
        if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
        connectionIds.add(connection.id);
        nodeIds.add(connection.fromNodeId);
        nodeIds.add(connection.toNodeId);
    });
    return { nodeIds, connectionIds };
}
