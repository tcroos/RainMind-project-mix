"use client";

import { nanoid } from "nanoid";
import { useCallback, useRef } from "react";

import { CanvasNodeType, type CanvasNodeData, type Position } from "../types";
import { isAgentInternalNode } from "../utils/canvas-auto-layout";
import { cloneCanvasNodes } from "../utils/canvas-node-clone";
import { CANVAS_PLACEMENT_GAP, boundsOfRects, findFreePlacement, nodeRect, revealRectViewport, type CanvasRect } from "../utils/canvas-node-placement";
import { resizeImageNodeToNaturalRatio } from "../utils/canvas-node-size";

import { createCanvasNode } from "./canvas-page-elements";
import { getGenerationCount } from "./canvas-page-utils";

import type { CanvasPageState } from "./use-canvas-page-state";

import type { CanvasInteractionCore } from "./use-canvas-interaction-core";

export function useCanvasNodeActions({ state, core }: { state: CanvasPageState; core: CanvasInteractionCore }) {
    const {
        clipboardRef,
        quietPanelNodeIdRef,
        projectId,
        updateProject,
        flushProjectSave,
        effectiveConfig,
        nodes,
        setNodes,
        connections,
        setConnections,
        size,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setHoveredNodeId,
        setContextMenu,
        setRunningNodeId,
        setClearConfirmOpen,
        setToolbarNodeId,
        setDialogNodeId,
        setEditingNodeId,
        setInfoNodeId,
        setCropNodeId,
        setMaskEditNodeId,
        setAngleNodeId,
        setPreviewNodeId,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        setViewport,
        viewportRef,
    } = state;
    const { getCanvasCenter, cancelPendingConnectionCreate } = core;

    /* 同一帧里连续放置（多文件上传、连续点击新建）时 nodesRef 还没刷新，
     * 先把刚放下的矩形记在这里当障碍物，等节点进入 nodesRef 或超时后再清掉。 */
    const reservedRectsRef = useRef<Array<{ id: string; rect: CanvasRect; at: number }>>([]);
    const clipboardTokenRef = useRef<string | null>(null);

    const placementObstacles = useCallback((excludeIds?: Set<string>) => {
        const now = Date.now();
        const existingIds = new Set(nodesRef.current.map((node) => node.id));
        reservedRectsRef.current = reservedRectsRef.current.filter((item) => !existingIds.has(item.id) && now - item.at < 3000);
        return [
            ...nodesRef.current.filter((node) => !excludeIds?.has(node.id) && !isAgentInternalNode(node)).map(nodeRect),
            ...reservedRectsRef.current.filter((item) => !excludeIds?.has(item.id)).map((item) => item.rect),
        ];
    }, []);

    /** 在 center 附近找空位放一个 width x height 的节点，返回左上角，并预占该位置。 */
    const placeCanvasNode = useCallback(
        (id: string, width: number, height: number, center?: Position, excludeIds?: Set<string>) => {
            const position = findFreePlacement({ center: center || getCanvasCenter(), width, height, obstacles: placementObstacles(excludeIds), aspect: size.width / Math.max(1, size.height) });
            reservedRectsRef.current.push({ id, rect: { x: position.x, y: position.y, width, height }, at: Date.now() });
            return position;
        },
        [getCanvasCenter, placementObstacles, size.height, size.width],
    );

    /** 矩形不在当前视口内时把视口平移过去（缩放不变）。 */
    const revealCanvasRect = useCallback(
        (rect: CanvasRect) => {
            const next = revealRectViewport(viewportRef.current, size, rect);
            if (next) setViewport(next);
        },
        [size],
    );

    const createNode = useCallback(
        (type: CanvasNodeType, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const configMetadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          size: effectiveConfig.size,
                          sizeLocked: effectiveConfig.size !== "auto",
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : undefined;
            const created = createCanvasNode(type, targetPosition, configMetadata);
            const newNode = { ...created, position: placeCanvasNode(created.id, created.width, created.height, targetPosition) };

            setNodes((prev) => [...prev, newNode]);
            revealCanvasRect(nodeRect(newNode));
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio) setDialogNodeId(newNode.id);
            /* 返回新节点 id：空画布引导的示例提示词要在新节点上填好提示词 */
            return newNode.id;
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, getCanvasCenter, placeCanvasNode, revealCanvasRect],
    );

    const deleteNodes = useCallback((ids: Set<string>) => {
        if (!ids.size) return;
        const allIds = new Set(ids);
        nodesRef.current.forEach((node) => {
            if (ids.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => allIds.add(childId));
        });
        setNodes((prev) => {
            const next = prev.filter((node) => !allIds.has(node.id));
            return next.map((node) => {
                const childIds = node.metadata?.batchChildIds?.filter((childId) => !allIds.has(childId));
                if (!node.metadata?.isBatchRoot || childIds?.length === node.metadata.batchChildIds?.length) return node;
                const primaryImageId = childIds?.includes(node.metadata.primaryImageId || "") ? node.metadata.primaryImageId : childIds?.[0];
                const primaryNode = next.find((item) => item.id === primaryImageId);
                return {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        batchChildIds: childIds,
                        primaryImageId,
                        content: primaryNode?.metadata?.content || node.metadata.content,
                        naturalWidth: primaryNode?.metadata?.naturalWidth || node.metadata.naturalWidth,
                        naturalHeight: primaryNode?.metadata?.naturalHeight || node.metadata.naturalHeight,
                    },
                };
            });
        });
        setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
        setToolbarNodeId((current) => (current && allIds.has(current) ? null : current));
        setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
        setEditingNodeId((current) => (current && allIds.has(current) ? null : current));
        setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
        setCropNodeId((current) => (current && allIds.has(current) ? null : current));
        setMaskEditNodeId((current) => (current && allIds.has(current) ? null : current));
        setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
        setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
        setRunningNodeId((current) => (current && allIds.has(current) ? null : current));
        setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
    }, []);

    const deleteConnection = useCallback((connectionId: string) => {
        setConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setSelectedConnectionId((current) => (current === connectionId ? null : current));
        setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
    }, []);

    const handleImageDimensions = useCallback((nodeId: string, naturalWidth: number, naturalHeight: number) => {
        setNodes((prev) => {
            let changed = false;
            const next = prev.map((node) => {
                if (node.id !== nodeId || node.type !== CanvasNodeType.Image) return node;
                const resized = resizeImageNodeToNaturalRatio(node, naturalWidth, naturalHeight);
                if (resized !== node) changed = true;
                return resized;
            });
            return changed ? next : prev;
        });
    }, []);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
        setEditingNodeId(null);
    }, [cancelPendingConnectionCreate]);

    const clearCanvas = useCallback(() => {
        setNodes([]);
        setConnections([]);
        updateProject(projectId, { nodes: [], connections: [] });
        void flushProjectSave(projectId);
        setInfoNodeId(null);
        setCropNodeId(null);
        setMaskEditNodeId(null);
        setAngleNodeId(null);
        setPreviewNodeId(null);
        setRunningNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
    }, [deselectCanvas, flushProjectSave, projectId, updateProject]);

    const duplicateNode = useCallback(
        (nodeId: string) => {
            const source = nodesRef.current.find((node) => node.id === nodeId);
            if (!source) return;

            const preferredCenter = { x: source.position.x + source.width * 1.5 + CANVAS_PLACEMENT_GAP, y: source.position.y + source.height / 2 };
            const { nodes: cloned } = cloneCanvasNodes([source], [], { x: 0, y: 0 });
            const clone = cloned[0];
            const next: CanvasNodeData = { ...clone, position: placeCanvasNode(clone.id, clone.width, clone.height, preferredCenter) };

            setNodes((prev) => [...prev, next]);
            setSelectedNodeIds(new Set([next.id]));
            setSelectedConnectionId(null);
            /* 复制出来的节点只是被选中，面板不抢焦点，接着按 Delete / Ctrl+D 仍作用于节点 */
            quietPanelNodeIdRef.current = next.id;
            setDialogNodeId(next.id);
            revealCanvasRect(nodeRect(next));
        },
        [placeCanvasNode, revealCanvasRect],
    );

    /** 复制选中节点到内部剪贴板，返回本次复制的标记（写入系统剪贴板，粘贴时据此判断剪贴板里是不是这批节点）。 */
    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return null;

        const copiedNodes = nodesRef.current
            .filter((node) => selectedIds.has(node.id))
            .map((node) => ({
                ...node,
                position: { ...node.position },
                metadata: node.metadata ? structuredClone(node.metadata) : undefined,
            }));

        if (!copiedNodes.length) return null;

        clipboardRef.current = {
            nodes: copiedNodes,
            connections: connectionsRef.current.filter((connection) => selectedIds.has(connection.fromNodeId) && selectedIds.has(connection.toNodeId)).map((connection) => ({ ...connection })),
        };
        const token = nanoid(10);
        clipboardTokenRef.current = token;
        return { token, count: copiedNodes.length };
    }, []);

    const getClipboardToken = useCallback(() => (clipboardRef.current?.nodes.length ? clipboardTokenRef.current : null), []);

    const pasteCopiedNodes = useCallback(() => {
        const clipboard = clipboardRef.current;
        if (!clipboard?.nodes.length) return false;

        const bounds = boundsOfRects(clipboard.nodes.map(nodeRect));
        if (!bounds) return false;
        const placeholderId = `paste-${nanoid()}`;
        const target = placeCanvasNode(placeholderId, bounds.width, bounds.height);
        const { nodes: nextNodes, connections: nextConnections } = cloneCanvasNodes(clipboard.nodes, clipboard.connections, { x: target.x - bounds.x, y: target.y - bounds.y });
        reservedRectsRef.current = reservedRectsRef.current.filter((item) => item.id !== placeholderId);
        nextNodes.forEach((node) => reservedRectsRef.current.push({ id: node.id, rect: nodeRect(node), at: Date.now() }));

        setNodes((prev) => [...prev, ...nextNodes]);
        setConnections((prev) => [...prev, ...nextConnections]);
        setSelectedNodeIds(new Set(nextNodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        /* 粘贴节点同上：面板不抢焦点 */
        quietPanelNodeIdRef.current = nextNodes.length === 1 ? nextNodes[0].id : null;
        setDialogNodeId(nextNodes.length === 1 ? nextNodes[0].id : null);
        revealCanvasRect({ x: target.x, y: target.y, width: bounds.width, height: bounds.height });
        return true;
    }, [placeCanvasNode, revealCanvasRect]);
    return {
        createNode,
        deleteNodes,
        deleteConnection,
        handleImageDimensions,
        deselectCanvas,
        clearCanvas,
        duplicateNode,
        copySelectedNodes,
        getClipboardToken,
        pasteCopiedNodes,
        placeCanvasNode,
        revealCanvasRect,
    };
}

export type CanvasNodeActions = ReturnType<typeof useCanvasNodeActions>;
