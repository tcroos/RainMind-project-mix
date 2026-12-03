import { createElement, type SetStateAction } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ViewportTransform } from "../types";
import { nodeRect, rectsOverlap } from "../utils/canvas-node-placement";

import { useCanvasNodeActions, type CanvasNodeActions } from "./use-canvas-node-actions";

import type { CanvasClipboard } from "./canvas-page-elements";
import type { CanvasInteractionCore } from "./use-canvas-interaction-core";
import type { CanvasPageState } from "./use-canvas-page-state";

function apply<T>(current: T, action: SetStateAction<T>) {
    return typeof action === "function" ? (action as (value: T) => T)(current) : action;
}

/** 用 SSR 渲染一次拿到 hook 返回的回调，再在测试里直接调用；state 用最小桩实现。 */
function setup(initialNodes: CanvasNodeData[] = [], initialConnections: CanvasConnection[] = [], viewport: ViewportTransform = { x: 720, y: 450, k: 1 }) {
    const store = {
        nodes: initialNodes,
        connections: initialConnections,
        selected: new Set<string>(),
        viewport,
        dialogNodeId: null as string | null,
    };
    const ref = <T,>(current: T) => ({ current });
    const nodesRef = ref(store.nodes);
    const connectionsRef = ref(store.connections);
    const selectedNodeIdsRef = ref(store.selected);
    const viewportRef = ref(store.viewport);
    const noop = () => undefined;
    const state = {
        clipboardRef: ref<CanvasClipboard | null>(null),
        quietPanelNodeIdRef: ref<string | null>(null),
        projectId: "p",
        updateProject: noop,
        flushProjectSave: async () => undefined,
        effectiveConfig: { size: "auto" },
        nodes: store.nodes,
        setNodes: (action: SetStateAction<CanvasNodeData[]>) => {
            store.nodes = apply(store.nodes, action);
        },
        connections: store.connections,
        setConnections: (action: SetStateAction<CanvasConnection[]>) => {
            store.connections = apply(store.connections, action);
        },
        size: { width: 1440, height: 900 },
        setSelectedNodeIds: (action: SetStateAction<Set<string>>) => {
            store.selected = apply(store.selected, action);
        },
        setSelectedConnectionId: noop,
        setHoveredNodeId: noop,
        setContextMenu: noop,
        setRunningNodeId: noop,
        setClearConfirmOpen: noop,
        setToolbarNodeId: noop,
        setDialogNodeId: (action: SetStateAction<string | null>) => {
            store.dialogNodeId = apply(store.dialogNodeId, action);
        },
        setEditingNodeId: noop,
        setInfoNodeId: noop,
        setCropNodeId: noop,
        setMaskEditNodeId: noop,
        setAngleNodeId: noop,
        setPreviewNodeId: noop,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        setViewport: (action: SetStateAction<ViewportTransform>) => {
            store.viewport = apply(store.viewport, action);
            viewportRef.current = store.viewport;
        },
        viewportRef,
    } as unknown as CanvasPageState;
    const core = {
        getCanvasCenter: () => ({ x: (720 - viewportRef.current.x) / viewportRef.current.k, y: (450 - viewportRef.current.y) / viewportRef.current.k }),
        cancelPendingConnectionCreate: noop,
    } as unknown as CanvasInteractionCore;

    let actions: CanvasNodeActions | null = null;
    function Probe() {
        actions = useCanvasNodeActions({ state, core });
        return null;
    }
    renderToStaticMarkup(createElement(Probe));
    /** 模拟一次重新渲染后 ref 同步到最新 state。 */
    const sync = () => {
        nodesRef.current = store.nodes;
        connectionsRef.current = store.connections;
    };
    return { actions: actions as unknown as CanvasNodeActions, store, sync, selectedNodeIdsRef, quietPanelNodeIdRef: (state as unknown as { quietPanelNodeIdRef: { current: string | null } }).quietPanelNodeIdRef };
}

function expectNoOverlap(nodes: CanvasNodeData[]) {
    for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
            expect(rectsOverlap(nodeRect(nodes[i]), nodeRect(nodes[j])), `${nodes[i].id} vs ${nodes[j].id}`).toBe(false);
        }
    }
}

describe("useCanvasNodeActions placement", () => {
    it("places consecutive toolbar nodes near the viewport center without overlap, even before refs refresh", () => {
        const { actions, store } = setup();
        [CanvasNodeType.Text, CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio].forEach((type) => actions.createNode(type));
        expect(store.nodes).toHaveLength(4);
        expectNoOverlap(store.nodes);
        // 第一个正好落在视口中心
        const first = store.nodes[0];
        expect(first.position.x + first.width / 2).toBe(0);
        expect(first.position.y + first.height / 2).toBe(0);
    });

    it("avoids existing nodes and pans the viewport when the free spot is off screen", () => {
        const blocker: CanvasNodeData = { id: "big", type: CanvasNodeType.Image, title: "big", position: { x: -3000, y: -2000 }, width: 6000, height: 4000 };
        const { actions, store } = setup([blocker]);
        actions.createNode(CanvasNodeType.Text);
        const created = store.nodes[1];
        expect(rectsOverlap(nodeRect(created), nodeRect(blocker))).toBe(false);
        expect(store.viewport).not.toEqual({ x: 720, y: 450, k: 1 });
        const screenX = created.position.x * store.viewport.k + store.viewport.x;
        expect(screenX).toBeGreaterThanOrEqual(0);
        expect(screenX + created.width * store.viewport.k).toBeLessThanOrEqual(1440);
    });
});

describe("useCanvasNodeActions clipboard and duplicate", () => {
    const generating: CanvasNodeData = {
        id: "img-1",
        type: CanvasNodeType.Image,
        title: "Cat",
        position: { x: -100, y: -100 },
        width: 200,
        height: 200,
        metadata: { status: "loading", imageTask: { id: "task-1", kind: "generate" as never, model: "m" }, groupId: "g1", batchRootId: "root", agentRunId: "run" },
    };
    const text: CanvasNodeData = { id: "text-1", type: CanvasNodeType.Text, title: "Note", position: { x: 200, y: -100 }, width: 200, height: 100, metadata: { content: "hi", groupId: "g1" } };
    const outside: CanvasNodeData = { id: "out", type: CanvasNodeType.Text, title: "Out", position: { x: 600, y: 600 }, width: 100, height: 100 };
    const connections: CanvasConnection[] = [
        { id: "c1", fromNodeId: "text-1", toNodeId: "img-1" },
        { id: "c2", fromNodeId: "out", toNodeId: "img-1" },
    ];

    it("pastes copied nodes with new ids, clean metadata, remapped internal connections and no overlap", () => {
        const { actions, store, sync, selectedNodeIdsRef } = setup([generating, text, outside], connections);
        selectedNodeIdsRef.current = new Set(["img-1", "text-1"]);
        const copied = actions.copySelectedNodes();
        expect(copied?.count).toBe(2);
        expect(actions.getClipboardToken()).toBe(copied?.token);

        expect(actions.pasteCopiedNodes()).toBe(true);
        sync();
        expect(actions.pasteCopiedNodes()).toBe(true);

        const pasted = store.nodes.slice(3);
        expect(pasted).toHaveLength(4);
        expect(new Set(pasted.map((node) => node.id)).size).toBe(4);
        pasted.forEach((node) => expect(["img-1", "text-1"]).not.toContain(node.id));
        const image = pasted[0];
        expect(image.title).toBe("Cat 副本");
        expect(image.metadata?.imageTask).toBeUndefined();
        expect(image.metadata?.batchRootId).toBeUndefined();
        expect(image.metadata?.agentRunId).toBeUndefined();
        expect(image.metadata?.status).toBe("idle");
        expect(image.metadata?.groupId).toBeTruthy();
        expect(image.metadata?.groupId).not.toBe("g1");
        expect(pasted[1].metadata?.groupId).toBe(image.metadata?.groupId);
        expect(pasted[2].metadata?.groupId).not.toBe(image.metadata?.groupId);

        const newConnections = store.connections.slice(2);
        expect(newConnections).toEqual([
            { id: expect.any(String), fromNodeId: pasted[1].id, toNodeId: pasted[0].id },
            { id: expect.any(String), fromNodeId: pasted[3].id, toNodeId: pasted[2].id },
        ]);
        expectNoOverlap(store.nodes);
    });

    it("duplicates a node next to the source without task fields or outside connections", () => {
        const { actions, store } = setup([generating, text, outside], connections);
        actions.duplicateNode("img-1");
        const copy = store.nodes[3];
        expect(copy.id).not.toBe("img-1");
        expect(copy.title).toBe("Cat 副本");
        expect(copy.metadata?.imageTask).toBeUndefined();
        expect(copy.metadata?.groupId).toBeUndefined();
        expect(store.connections).toHaveLength(2);
        expectNoOverlap(store.nodes);
    });

    it("创建副本后打开的面板标记为安静：不抢焦点，接着 Delete/Ctrl+D 仍作用于节点", () => {
        const { actions, store, quietPanelNodeIdRef } = setup([generating, text, outside], connections);
        actions.duplicateNode("img-1");
        const copy = store.nodes[3];
        expect(store.dialogNodeId).toBe(copy.id);
        expect(quietPanelNodeIdRef.current).toBe(copy.id);
    });
});
