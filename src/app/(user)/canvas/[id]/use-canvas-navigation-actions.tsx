"use client";

import { useCallback } from "react";

import { resolveSiteTitle } from "@/lib/site-brand";
import { usePublicSessionStore } from "@/stores/use-public-session-store";
import { useCanvasStore } from "../stores/use-canvas-store";
import { autoLayoutCanvas, isAgentInternalNode } from "../utils/canvas-auto-layout";
import { fitViewportToRects, nodeRect } from "../utils/canvas-node-placement";
import { CANVAS_MIN_ZOOM, clampCanvasZoom, stepCanvasZoom } from "../utils/canvas-zoom";
import { revealRectsAvoiding, toCanvasScreenRect } from "../utils/canvas-agent-viewport";

/** 定位选项：avoid 为遮挡物（Agent 面板）的窗口坐标；includeIds 一起框进来；reveal=true 时只在看不见时平移且不改选中 */
export type CanvasLocateOptions = { avoid?: { left: number; top: number; right: number; bottom: number } | null; includeIds?: string[]; reveal?: boolean };

import { CanvasHistoryEntry } from "./canvas-page-elements";

import type { CanvasPageState } from "./use-canvas-page-state";
import { commitCanvasHistory } from "../utils/canvas-history-rebase";

export function useCanvasNavigationActions({ state }: { state: CanvasPageState }) {
    const siteTitle = usePublicSessionStore((current) => resolveSiteTitle(current.payload?.settings?.site?.title));
    const {
        message,
        router,
        projectId,
        containerRef,
        historyRef,
        lastHistoryRef,
        historyCommitTimerRef,
        applyingHistoryRef,
        createProject,
        deleteProjects,
        nodes,
        setNodes,
        connections,
        setConnections,
        chatSessions,
        setChatSessions,
        activeChatId,
        setActiveChatId,
        setViewport,
        size,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
        backgroundMode,
        setBackgroundMode,
        showImageInfo,
        setShowImageInfo,
        setHistoryState,
        nodesRef,
        viewportRef,
        selectedNodeIdsRef,
    } = state;

    /** 缩放到全部内容（Shift+1）：带留白、最大 100%；空画布回到原点 100%。 */
    const fitCanvasToContent = useCallback(() => {
        const measured = containerRef.current?.getBoundingClientRect();
        const canvasSize = { width: measured?.width || size.width, height: measured?.height || size.height };
        const visible = nodesRef.current.filter((node) => !isAgentInternalNode(node));
        setViewport(fitViewportToRects(visible.map(nodeRect), canvasSize));
        setContextMenu(null);
    }, [containerRef, size.height, size.width]);
    /** 缩放到选中（Shift+2，Figma 惯例）：没有选中时退回到「缩放到全部内容」。最大 100%，与 Shift+1 一致。 */
    const fitCanvasToSelection = useCallback(() => {
        const selected = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id) && !isAgentInternalNode(node));
        if (!selected.length) {
            fitCanvasToContent();
            return;
        }
        const measured = containerRef.current?.getBoundingClientRect();
        const canvasSize = { width: measured?.width || size.width, height: measured?.height || size.height };
        setViewport(fitViewportToRects(selected.map(nodeRect), canvasSize));
        setContextMenu(null);
    }, [containerRef, fitCanvasToContent, selectedNodeIdsRef, size.height, size.width]);
    /* 缩放条左侧按钮沿用 resetViewport 这个名字接线，行为已改为「缩放到全部内容」。 */
    const resetViewport = fitCanvasToContent;

    const locateCanvasNode = useCallback(
        (nodeId: string, options?: CanvasLocateOptions) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node) return;
            /* Agent 调用时带上面板的位置：定位到没被面板挡住的那块画布；reveal 只在目标看不见时平移、不改选中 */
            if (options?.avoid || options?.includeIds?.length || options?.reveal) {
                const ids = new Set([nodeId, ...(options.includeIds || [])]);
                const targets = nodesRef.current.filter((item) => ids.has(item.id) && !isAgentInternalNode(item));
                const measured = containerRef.current?.getBoundingClientRect();
                const canvasSize = { width: measured?.width || size.width, height: measured?.height || size.height };
                const next = revealRectsAvoiding(viewportRef.current, canvasSize, (targets.length ? targets : [node]).map(nodeRect), toCanvasScreenRect(options.avoid, measured), { onlyIfHidden: Boolean(options.reveal) });
                if (!options.reveal) setSelectedNodeIds(new Set([nodeId]));
                if (next) setViewport(next);
                return;
            }
            const k = Math.min(1, Math.max(0.45, viewportRef.current.k));
            setSelectedNodeIds(new Set([nodeId]));
            setViewport({ x: size.width / 2 - (node.position.x + node.width / 2) * k, y: size.height / 2 - (node.position.y + node.height / 2) * k, k });
        },
        [containerRef, size.height, size.width],
    );

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = clampCanvasZoom(scale);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [size.height, size.width],
    );

    /** 以视口中心为锚点缩放到 100%（Shift+0 / Ctrl+0 / 点击缩放百分比）。 */
    const resetZoom = useCallback(() => setZoomScale(1), [setZoomScale]);

    /** 放大 / 缩小一档（Ctrl/Cmd + = / -、缩放条 + / −），以视口中心为锚点 */
    const stepZoom = useCallback((direction: 1 | -1) => setZoomScale(stepCanvasZoom(viewportRef.current.k, direction)), [setZoomScale]);

    const applyHistory = useCallback((entry: CanvasHistoryEntry) => {
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
        }
        applyingHistoryRef.current = true;
        setNodes(entry.nodes);
        setConnections(entry.connections);
        setChatSessions(entry.chatSessions);
        setActiveChatId(entry.activeChatId);
        setBackgroundMode(entry.backgroundMode);
        setShowImageInfo(entry.showImageInfo);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setTimeout(() => {
            lastHistoryRef.current = entry;
            applyingHistoryRef.current = false;
            setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
        });
    }, []);

    const undoCanvas = useCallback(() => {
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
            const last = lastHistoryRef.current;
            if (last) {
                /* 与防抖提交同一规则：其中的生成结果回写不成一步，也不会被这次撤销退回去 */
                const committed = commitCanvasHistory(historyRef.current, last, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
                historyRef.current = committed.stack;
                lastHistoryRef.current = committed.last;
            }
        }
        const previous = historyRef.current.past.pop();
        const current = lastHistoryRef.current;
        if (!previous || !current) return;
        historyRef.current.future.push(current);
        applyHistory(previous);
    }, [activeChatId, applyHistory, backgroundMode, chatSessions, connections, nodes, showImageInfo]);

    const redoCanvas = useCallback(() => {
        const next = historyRef.current.future.pop();
        const current = lastHistoryRef.current;
        if (!next || !current) return;
        historyRef.current.past.push(current);
        applyHistory(next);
    }, [applyHistory]);

    const autoLayout = useCallback(() => {
        const measuredSize = containerRef.current?.getBoundingClientRect();
        const canvasWidth = measuredSize?.width || size.width;
        const canvasHeight = measuredSize?.height || size.height;
        const availableWidth = Math.max(1, canvasWidth - 128);
        const availableHeight = Math.max(1, canvasHeight - 152);
        const next = autoLayoutCanvas(nodesRef.current, connections, { width: availableWidth, height: availableHeight });
        if (!next.length) return message.info("画布上还没有节点");
        const visible = next.filter((node) => !isAgentInternalNode(node));
        if (!visible.length) return message.info("画布上没有可整理的可见节点");
        setNodes(next);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        const left = Math.min(...visible.map((node) => node.position.x));
        const top = Math.min(...visible.map((node) => node.position.y));
        const right = Math.max(...visible.map((node) => node.position.x + node.width));
        const bottom = Math.max(...visible.map((node) => node.position.y + node.height));
        const contentWidth = Math.max(1, right - left);
        const contentHeight = Math.max(1, bottom - top);
        const scale = Math.min(1, Math.max(CANVAS_MIN_ZOOM, Math.min(availableWidth / contentWidth, availableHeight / contentHeight)));
        setViewport({ x: canvasWidth / 2 - (left + contentWidth / 2) * scale, y: canvasHeight / 2 - (top + contentHeight / 2) * scale, k: scale });
        message.success("画布已整理，操作可撤销");
    }, [connections, containerRef, message, size.height, size.width]);

    const createAndOpenProject = useCallback(async () => {
        try {
            const id = await createProject(`${siteTitle} 画布 ${useCanvasStore.getState().summaries.length + 1}`);
            router.push(`/canvas/${id}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "画布创建失败");
        }
    }, [createProject, message, router, siteTitle]);

    const deleteCurrentProject = useCallback(async () => {
        try {
            await deleteProjects([projectId]);
            router.push("/canvas");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "画布删除失败");
        }
    }, [deleteProjects, message, projectId, router]);
    return {
        resetViewport,
        fitCanvasToContent,
        resetZoom,
        fitCanvasToSelection,
        stepZoom,
        locateCanvasNode,
        setZoomScale,
        applyHistory,
        undoCanvas,
        redoCanvas,
        autoLayout,
        createAndOpenProject,
        deleteCurrentProject,
    };
}

export type CanvasNavigationActions = ReturnType<typeof useCanvasNavigationActions>;
