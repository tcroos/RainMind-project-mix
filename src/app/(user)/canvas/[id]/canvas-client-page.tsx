"use client";

import { reportCreativeAgentImageTool } from "@/services/api/creative";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button, Modal } from "antd";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { takeCanvasAgentSeed } from "@/lib/canvas-agent-seed";
import { canvasAgentImageToolOps, type CanvasAgentOp } from "../utils/canvas-agent-ops";
import { switchCanvasNodeVersion } from "../utils/canvas-node-versions";
import { replayFinishedCanvasAgentRuns } from "../components/canvas-agent-run-client";
import { CanvasConfigComposer } from "../components/canvas-config-composer";
import { CanvasConfigNodePanel } from "../components/canvas-config-node-panel";
import { CanvasNodeContextMenu } from "../components/canvas-context-menu";
import { CanvasAssetsPanel } from "../components/canvas-assets-panel";
import { CanvasSurface, type CanvasInteractionMode } from "../components/canvas-surface";
import { CanvasNodeAngleDialog } from "../components/canvas-node-angle-dialog";
import { CanvasNodeEmotionDialog } from "../components/canvas-node-emotion-dialog";
import { CanvasNodeCropDialog } from "../components/canvas-node-crop-dialog";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "../components/canvas-node-hover-toolbar";
import { CanvasNodeMaskEditDialog } from "../components/canvas-node-mask-edit-dialog";
import { CanvasNodePromptPanel } from "../components/canvas-node-prompt-panel";
import { CanvasNodeSplitDialog } from "../components/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog } from "../components/canvas-node-upscale-dialog";
import { CanvasToolbar } from "../components/canvas-toolbar";
import { CanvasShortcutsDialog } from "../components/canvas-shortcuts-dialog";
import { CanvasTopBar } from "../components/canvas-top-bar";
import { CanvasZoomControls } from "../components/canvas-zoom-controls";
import { CanvasNodeType, type CanvasNodeData, type Position } from "../types";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";
import { shouldAutoFocusPromptPanel } from "../utils/canvas-keyboard-focus";
import { applyNodeGroup, buildGroupLabels, clearNonMembersFromGroupFrame, commonGroupId, expandGroupSelection, renameNodeGroup } from "../utils/canvas-node-group";
import { alignCanvasNodes, arrangeCanvasNodes, distributeCanvasNodes, type CanvasAlignMode, type CanvasArrangeMode, type CanvasDistributeMode, type CanvasNodePositionUpdate } from "../utils/canvas-node-arrange";
import { renameCanvasNode } from "../utils/canvas-node-identity";
import { exportCanvasProjectsWithFeedback } from "../utils/canvas-export";
import { isAgentInternalNode } from "../utils/canvas-auto-layout";
import type { PromptSuggestionOptions } from "../components/canvas-node-content";
import { CanvasReferencePickerDialog } from "../components/canvas-reference-picker-dialog";
import { CanvasEmptyGuide } from "../components/canvas-empty-guide";
import { useCanvasImageReferencePick } from "./use-canvas-image-reference-pick";

const CanvasAssistantPanel = dynamic(() => import("../components/canvas-assistant-panel").then((mod) => mod.CanvasAssistantPanel), { ssr: false });
import { CanvasConnectionMenuErrorBoundary, CanvasRefreshShell, ConnectionCreateMenu, NodeCreateMenu } from "./canvas-page-elements";
import { getInputSummary, isHiddenBatchChild } from "./canvas-page-utils";

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <VozebProCanvasPage />;
}

import { useCanvasPageController } from "./use-canvas-page-controller";

/** 把位置更新写回节点数组（只替换有更新的节点） */
function applyPositionUpdates(nodes: CanvasNodeData[], updates: readonly CanvasNodePositionUpdate[]) {
    if (!updates.length) return nodes;
    const byId = new Map(updates.map((update) => [update.id, update.position]));
    return nodes.map((node) => (byId.has(node.id) ? { ...node, position: byId.get(node.id)! } : node));
}

function VozebProCanvasPage() {
    const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(null);
    const [interactionMode, setInteractionMode] = useState<CanvasInteractionMode>("select");
    const [entryReady, setEntryReady] = useState(false);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [agentDocked, setAgentDocked] = useState(false);
    const controller = useCanvasPageController();
    const hoverCommitHandleRef = useRef<number | null>(null);
    const queuedHoveredNodeIdRef = useRef<string | null>(null);
    const {
        message,
        modal,
        params,
        router,
        projectId,
        containerRef,
        imageInputRef,
        uploadTargetRef,
        clipboardRef,
        historyRef,
        lastHistoryRef,
        historyCommitTimerRef,
        applyingHistoryRef,
        didInitialCenterRef,
        toolbarHideTimerRef,
        nodeDraggingRef,
        effectiveConfig,
        isAiConfigReady,
        openConfigDialog,
        addAsset,
        userId,
        hydrated,
        hydratedUserId,
        hydrate,
        loadProject,
        createProject,
        updateProject,
        flushProjectSave,
        projectSaveState,
        renameProject,
        deleteProjects,
        currentProject,
        theme,
        nodes,
        setNodes,
        connections,
        setConnections,
        chatSessions,
        setChatSessions,
        activeChatId,
        setActiveChatId,
        setSize,
        viewport,
        setViewport,
        selectedNodeIds,
        setSelectedNodeIds,
        selectedConnectionId,
        setSelectedConnectionId,
        hoverStore,
        setHoveredNodeId,
        pendingConnectionCreate,
        setPendingConnectionCreate,
        contextMenu,
        setContextMenu,
        runningNodeId,
        setRunningNodeId,
        isMiniMapOpen,
        setIsMiniMapOpen,
        backgroundMode,
        setBackgroundMode,
        paletteStyle,
        showImageInfo,
        setShowImageInfo,
        clearConfirmOpen,
        setClearConfirmOpen,
        assetPickerOpen,
        setAssetPickerOpen,
        projectLoaded,
        projectLoadError,
        retryProjectLoad,
        setProjectLoaded,
        toolbarNodeId,
        setToolbarNodeId,
        nodeImageSettingsOpen,
        setNodeImageSettingsOpen,
        dialogNodeId,
        setDialogNodeId,
        editingNodeId,
        setEditingNodeId,
        editRequestNonce,
        setEditRequestNonce,
        infoNodeId,
        setInfoNodeId,
        cropNodeId,
        setCropNodeId,
        maskEditNodeId,
        setMaskEditNodeId,
        splitNodeId,
        setSplitNodeId,
        upscaleNodeId,
        setUpscaleNodeId,
        angleNodeId,
        setAngleNodeId,
        emotionNodeId,
        setEmotionNodeId,
        previewNodeId,
        setPreviewNodeId,
        assistantCollapsed,
        setAssistantCollapsed,
        assistantMounted,
        setAssistantMounted,
        assistantClosing,
        setAssistantClosing,
        titleEditing,
        setTitleEditing,
        titleDraft,
        setTitleDraft,
        historyState,
        setHistoryState,
        collapsingBatchIds,
        setCollapsingBatchIds,
        openingBatchIds,
        setOpeningBatchIds,
        isNodeDragging,
        setIsNodeDragging,
        followNodeRequest,
        nodesRef,
        quietPanelNodeIdRef,
        connectionsRef,
        selectedNodeIdsRef,
        viewportRef,
        generateNodeRef,
        agentCloseTimerRef,
        autoOpenedAgentRef,
        pendingConnectionCreateRef,
        generationRequestsRef,
        resumingImageTaskIdsRef,
        resumingVideoTaskIdsRef,
        resumingTextTaskIdsRef,
        resumingAudioTaskIdsRef,
        createHistoryEntry,
        startGenerationRequest,
        finishGenerationRequest,
        stopGenerationByRunningId,
        confirmStopGeneration,
        completeVideoTask,
        completeImageTask,
        startAndCompleteImageTask,
        completeTextTask,
        completeAudioTask,
        getCanvasCenter,
        keepNodeToolbar,
        connectNodes,
        connectNodesBatch,
        createConnectedNode,
        cancelPendingConnectionCreate,
        toolbarNode,
        infoNode,
        cropNode,
        maskEditNode,
        splitNode,
        upscaleNode,
        angleNode,
        emotionNode,
        previewNode,
        hasMultipleSelectedNodes,
        batchChildCountById,
        batchMotionById,
        configInputsById,
        resourceReferenceIndex,
        mentionReferencesByNodeId,
        agentSnapshot,
        applyAgentOps,
        restoreAgentCanvas,
        createNode,
        deleteNodes,
        deleteConnection,
        deselectCanvas,
        clearCanvas,
        duplicateNode,
        copySelectedNodes,
        pasteCopiedNodes,
        resetViewport,
        locateCanvasNode,
        setZoomScale,
        applyHistory,
        undoCanvas,
        redoCanvas,
        autoLayout,
        createAndOpenProject,
        deleteCurrentProject,
        createImageFileNode,
        createVideoFileNode,
        createAudioFileNode,
        retryFileUpload,
        createTextNodeFromClipboard,
        handleImageDimensions,
        toggleNodeFreeResize,
        handleNodeContentChange,
        toggleBatchExpanded,
        setBatchPrimary,
        openTextEditor,
        handleNodePromptChange,
        handleConfigNodeChange,
        downloadNodeImage,
        downloadSelectedMedia,
        selectedMediaCount,
        selectedMediaDownloadPending,
        saveNodeAsset,
        createImageReversePromptNodes,
        appendDerivedImageNode,
        cropImageNode,
        splitImageNode,
        splitImageLayers,
        removeBackgroundImageNode,
        maskEditImageNode,
        emotionEditImageNode,
        upscaleImageNode,
        generateAngleNode,
        handleFontSizeChange,
        handleUploadRequest,
        handleImageInputChange,
        handleDrop,
        pasteAssistantImage,
        handleAssistantSessionsChange,
        startTitleEditing,
        finishTitleEditing,
        preventCanvasContextMenu,
        handleGenerateNode,
        handleRetryNode,
        generateImageFromTextNode,
        insertAssistantImage,
        insertAssistantText,
        handleAssetInsert,
        assistantOpen,
        openAgent,
        closeAgent,
    } = controller;

    /* Agent 工具 v2：run_image_tool 交给画布现有的图像工具处理函数（需要参数的打开对应弹窗，由用户确认后执行），其余 ops 走纯数据变更 */
    const applyAgentOpsWithImageTools = useCallback(
        (ops?: CanvasAgentOp[], options?: { runId?: string }) => {
            const toolOps = canvasAgentImageToolOps(ops);
            const result = applyAgentOps(toolOps.length ? (ops || []).filter((op) => op?.type !== "run_image_tool") : ops, options);
            if (toolOps.length)
                queueMicrotask(() =>
                    toolOps.forEach((op) => {
                        /* 图像工具结果回写到 run：失败不再只停留在浏览器的一条提示里（回写本身失败不影响画布） */
                        const report = (status: "completed" | "failed" | "awaiting_user", error?: string) => {
                            if (op.runId) void reportCreativeAgentImageTool(op.runId, { nodeId: op.nodeId, tool: op.tool, status, ...(error ? { error } : {}) }).catch(() => undefined);
                        };
                        const node = nodesRef.current.find((item) => item.id === op.nodeId);
                        if (!node) {
                            report("failed", "要处理的图片节点已不在画布上");
                            return message.warning("要处理的图片节点已不在画布上");
                        }
                        if ((op.tool === "remove_background" || op.tool === "split_layers") && !node.metadata?.content) {
                            report("failed", "图片节点还没有可处理的图片内容");
                            return message.warning("图片节点还没有可处理的图片内容");
                        }
                        const fail = (label: string) => (error: unknown) => {
                            const text = error instanceof Error ? error.message : `${label}失败`;
                            report("failed", text);
                            message.error(text);
                        };
                        if (op.tool === "mask_edit") {
                            setMaskEditNodeId(node.id);
                            report("awaiting_user");
                        }
                        else if (op.tool === "upscale") {
                            setUpscaleNodeId(node.id);
                            report("awaiting_user");
                        }
                        else if (op.tool === "multi_angle") {
                            setAngleNodeId(node.id);
                            report("awaiting_user");
                        }
                        else if (op.tool === "remove_background") void Promise.resolve(removeBackgroundImageNode(node)).then(() => report("completed"), fail("消除背景"));
                        else if (op.tool === "split_layers") void Promise.resolve(splitImageLayers(node)).then(() => report("completed"), fail("智能分层"));
                        else if (op.tool === "reverse_prompt") {
                            try {
                                createImageReversePromptNodes(node);
                                report("completed");
                            } catch (error) {
                                fail("反推提示词")(error);
                            }
                        }
                    }),
                );
            return result;
        },
        [applyAgentOps, createImageReversePromptNodes, message, nodesRef, removeBackgroundImageNode, setAngleNodeId, setMaskEditNodeId, setUpscaleNodeId, splitImageLayers],
    );

    /* 用户点中节点即视为已经找到目标，小地图自动收起，不用再手动关 */
    const previousSelectedNodeIdsRef = useRef<Set<string> | null>(null);
    useEffect(() => {
        const previous = previousSelectedNodeIdsRef.current;
        previousSelectedNodeIdsRef.current = selectedNodeIds;
        if (!previous || previous === selectedNodeIds) return;
        const pickedNewNode = Array.from(selectedNodeIds).some((id) => !previous.has(id));
        if (pickedNewNode && isMiniMapOpen) setIsMiniMapOpen(false);
    }, [selectedNodeIds, isMiniMapOpen, setIsMiniMapOpen]);

    useEffect(() => {
        if (!nodeCreatePosition && !pendingConnectionCreate) return;
        const dismiss = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest("[data-canvas-node-create-menu], [data-connection-create-menu]")) return;
            setNodeCreatePosition(null);
            setPendingConnectionCreate(null);
        };
        window.addEventListener("pointerdown", dismiss, true);
        return () => window.removeEventListener("pointerdown", dismiss, true);
    }, [nodeCreatePosition, pendingConnectionCreate, setPendingConnectionCreate]);
    useEffect(() => {
        const preventPageZoom = (event: WheelEvent) => {
            if (event.ctrlKey || event.metaKey) event.preventDefault();
        };
        document.addEventListener("wheel", preventPageZoom, { passive: false, capture: true });
        return () => document.removeEventListener("wheel", preventPageZoom, true);
    }, []);
    /* 从首页「Agent 画布」进来：画布加载完就展开 Agent 面板，并把首页写的需求自动发出去（只发一次） */
    const [agentSeed, setAgentSeed] = useState<{ prompt: string; skillId?: string; plannerModelId?: string } | null>(null);
    useEffect(() => {
        if (!projectLoaded) return;
        const seed = takeCanvasAgentSeed(projectId);
        if (!seed) return;
        if (seed.images?.length) {
            // 首页带来的参考图：先落成图片节点（左侧一列）并全部选中，再自动发送，Agent 这一轮就以它们为参考
            const ids = seed.images.map((_, index) => `seed-image-${projectId}-${index}`);
            applyAgentOps([
                ...seed.images.map((image, index) => ({
                    type: "add_node" as const,
                    id: ids[index],
                    nodeType: CanvasNodeType.Image,
                    title: image.title || `参考图 ${index + 1}`,
                    position: { x: 0, y: index * 380 },
                    metadata: { content: image.url, serverUrl: image.url, ...(image.storageKey ? { storageKey: image.storageKey } : {}), ...(image.mimeType ? { mimeType: image.mimeType } : {}), ...(image.width && image.height ? { naturalWidth: image.width, naturalHeight: image.height } : {}), status: "success" as const },
                })),
                { type: "select_nodes" as const, ids },
            ]);
        }
        setAgentSeed(seed);
        /* 从首页「Agent 画布」带着需求进来：自动展开面板，让用户立刻看到自己的需求已在输入框里并开始规划。
         * 面板挂载判断对 hasInitialPrompt 返回 keepOpen，不会因为上次手动收起而闪一下。 */
        openAgent();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在画布加载完成时读取一次
    }, [projectId, projectLoaded]);
    /* B1：关页期间结束的 Agent run，其结果 ops 只会在浏览器应用、没人补齐。画布加载后对仍在转圈的 Agent 节点做一次终态重放：
     * 与 Agent 面板是否打开无关；只补数据（跳过图像工具、生成、选中与视口），活跃 run 仍由面板的恢复逻辑接管。 */
    const replayedAgentProjectRef = useRef("");
    const agentReplayControllerRef = useRef<AbortController | null>(null);
    useEffect(() => {
        if (!projectLoaded || !projectId || replayedAgentProjectRef.current === projectId) return;
        replayedAgentProjectRef.current = projectId;
        agentReplayControllerRef.current?.abort();
        const replayController = new AbortController();
        agentReplayControllerRef.current = replayController;
        void replayFinishedCanvasAgentRuns({
            nodes: nodesRef.current,
            signal: replayController.signal,
            onApplyOps: (ops, runId) => {
                applyAgentOps(ops, { runId });
            },
        }).catch(() => undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个项目只在加载完成时重放一次
    }, [projectId, projectLoaded]);
    useEffect(() => {
        if (!projectLoaded) {
            setEntryReady(false);
            return;
        }
        let disposed = false;
        const startedAt = Date.now();
        let minTimer = 0;
        const finish = () => {
            if (disposed) return;
            disposed = true;
            setEntryReady(true);
        };
        const deadline = window.setTimeout(finish, 3000);
        const waitForVisibleImages = async () => {
            // Two frames let the canvas mount and lazy image nodes render.
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            if (disposed) return;
            const root = containerRef.current;
            const images = root
                ? Array.from(root.querySelectorAll<HTMLImageElement>("img[data-canvas-image]")).filter((image) => {
                      const rect = image.getBoundingClientRect();
                      return rect.width > 0 && rect.height > 0 && rect.left < window.innerWidth && rect.right > 0 && rect.top < window.innerHeight && rect.bottom > 0;
                  })
                : [];
            await Promise.all(
                images.map((image) => {
                    if (image.complete) return image.decode?.().catch(() => undefined) ?? Promise.resolve();
                    return new Promise<void>((resolve) => {
                        const done = () => resolve();
                        image.addEventListener("load", done, { once: true });
                        image.addEventListener("error", done, { once: true });
                    });
                }),
            );
            if (disposed) return;
            minTimer = window.setTimeout(finish, Math.max(0, 350 - (Date.now() - startedAt)));
        };
        void waitForVisibleImages();
        return () => {
            disposed = true;
            clearTimeout(deadline);
            clearTimeout(minTimer);
        };
    }, [projectId, projectLoaded, containerRef]);
    useEffect(() => {
        if (!userId) return;
        try {
            setInteractionMode(localStorage.getItem(`canvas:interaction:${userId}`) === "pan" ? "pan" : "select");
        } catch {
            /* Device preferences may be unavailable. */
        }
    }, [userId]);
    const scheduleHoveredNode = useCallback(
        (nodeId: string | null) => {
            queuedHoveredNodeIdRef.current = nodeId;
            if (hoverCommitHandleRef.current !== null) return;
            const commit = () => {
                hoverCommitHandleRef.current = null;
                setHoveredNodeId(queuedHoveredNodeIdRef.current);
            };
            const requestIdle = (window as Window & { requestIdleCallback?: (callback: () => void) => number }).requestIdleCallback;
            hoverCommitHandleRef.current = requestIdle ? requestIdle(commit) : requestAnimationFrame(commit);
        },
        [setHoveredNodeId],
    );
    useEffect(
        () => () => {
            if (hoverCommitHandleRef.current === null) return;
            const cancelIdle = (window as Window & { cancelIdleCallback?: (handle: number) => void }).cancelIdleCallback;
            if (cancelIdle) cancelIdle(hoverCommitHandleRef.current);
            else cancelAnimationFrame(hoverCommitHandleRef.current);
        },
        [],
    );
    const hiddenCanvasNodeIds = useMemo(() => new Set(nodes.filter((node) => isHiddenBatchChild(node, nodes, collapsingBatchIds)).map((node) => node.id)), [collapsingBatchIds, nodes]);
    const emptyMentionReferences = useMemo<CanvasResourceReference[]>(() => [], []);
    const handleHoverStart = useCallback(
        (nodeId: string) => {
            if (nodeDraggingRef.current) return;
            scheduleHoveredNode(nodeId);
        },
        [scheduleHoveredNode],
    );
    const handleHoverEnd = useCallback(
        (nodeId: string) => {
            if (queuedHoveredNodeIdRef.current === nodeId) scheduleHoveredNode(null);
        },
        [scheduleHoveredNode],
    );
    /* 「图生图 / 首帧」建议先给节点接上参考图（画布只有一张图直接连，多张弹出选择，没有就上传），见 use-canvas-image-reference-pick */
    const imageReferencePick = useCanvasImageReferencePick({ nodesRef, connectionsRef, setConnections, setSelectedNodeIds, setDialogNodeId, createImageFileNode, message });
    const requestImageReference = imageReferencePick.requestImageReference;
    const handlePromptSuggestion = useCallback(
        (nodeId: string, prompt: string, options?: PromptSuggestionOptions) => {
            handleNodePromptChange(nodeId, prompt);
            setSelectedNodeIds(new Set([nodeId]));
            quietPanelNodeIdRef.current = null;
            setDialogNodeId(nodeId);
            if (options?.needsImageReference) requestImageReference(nodeId);
        },
        [handleNodePromptChange, requestImageReference],
    );
    const canvasIsEmpty = useMemo(() => !nodes.some((node) => !isAgentInternalNode(node)), [nodes]);
    const handleNodeRetryAction = useCallback((node: CanvasNodeData) => (node.metadata?.uploadState ? retryFileUpload(node.id) : void handleRetryNode(node)), [handleRetryNode, retryFileUpload]);
    const handleOpenPanel = useCallback((node: CanvasNodeData, options?: { focus?: boolean }) => {
        /* 单击选中打开的面板不抢焦点（焦点留在画布，Delete/Ctrl+C 作用于节点）；双击等有输入意图的入口照常聚焦 */
        quietPanelNodeIdRef.current = options?.focus ? null : node.id;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setToolbarNodeId(node.id);
        setDialogNodeId(node.id);
    }, []);
    /* 画布内导出：用页面上的最新节点/连线（含还在防抖中没存上的改动），与列表页「导出画布」同一格式 */
    const [exportingProject, setExportingProject] = useState(false);
    const exportCurrentProject = useCallback(async () => {
        if (exportingProject || !currentProject) return;
        setExportingProject(true);
        try {
            await exportCanvasProjectsWithFeedback(message, () => [{ ...currentProject, nodes: nodesRef.current, connections: connectionsRef.current }], `canvas-export-${currentProject.id}`);
        } finally {
            setExportingProject(false);
        }
    }, [connectionsRef, currentProject, exportingProject, message, nodesRef]);
    const handleViewImage = useCallback((node: CanvasNodeData) => setPreviewNodeId(node.id), []);
    const handleRemoveReferences = useCallback((ids: string[]) => setConnections((current) => current.filter((connection) => !ids.includes(connection.id))), []);
    const handleGroupNodes = useCallback(
        (ids: string[]) => {
            if (ids.length < 2) return;
            const grouped = applyNodeGroup(nodesRef.current, ids, `group-${crypto.randomUUID()}`);
            /* 组框只框成员（D4）：压在新组框里的非成员在同一次修改里推到框外，撤销一步就回到打组前 */
            const nextNodes = applyPositionUpdates(grouped, clearNonMembersFromGroupFrame(grouped, ids));
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
        },
        [projectId, setNodes, updateProject, flushProjectSave],
    );
    const handleUngroupNodes = useCallback(
        (ids: string[]) => {
            // 从组内任一个成员触发解组时，必须解散整组，否则会留下「半组」和幽灵 groupId
            const targets = [...expandGroupSelection(nodesRef.current, ids)];
            const nextNodes = applyNodeGroup(nodesRef.current, targets, null);
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
        },
        [projectId, setNodes, updateProject, flushProjectSave],
    );

    /* 节点版本切换（Agent 重画留下的旧版本）：换上该版本的媒体字段，进撤销栈并立即保存 */
    const handleSwitchNodeVersion = useCallback(
        (nodeId: string, index: number) => {
            let changed = false;
            const nextNodes = nodesRef.current.map((node) => {
                if (node.id !== nodeId) return node;
                const next = switchCanvasNodeVersion(node, index);
                changed = next !== node;
                return next;
            });
            if (!changed) return;
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
        },
        [flushProjectSave, nodesRef, projectId, setNodes, updateProject],
    );

    /* 组改名（D3）：写到全部成员的 metadata.groupName；空名恢复「组 N」。一次 setNodes = 一步撤销 */
    const handleRenameGroup = useCallback(
        (groupId: string, name: string) => {
            const nextNodes = renameNodeGroup(nodesRef.current, groupId, name);
            if (nextNodes === nodesRef.current) return;
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
        },
        [flushProjectSave, nodesRef, projectId, setNodes, updateProject],
    );
    /* 节点改名（C1）：写 title + titleCustom（重新生成不再覆盖），进撤销栈并立即保存，刷新后保持 */
    const handleRenameNode = useCallback(
        (nodeId: string, title: string) => {
            const nextNodes = renameCanvasNode(nodesRef.current, nodeId, title);
            if (nextNodes === nodesRef.current) return;
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
        },
        [flushProjectSave, nodesRef, projectId, setNodes, updateProject],
    );
    /* F2 / 右键「重命名」：给目标节点一个新的 nonce，节点组件看到后进入标题编辑 */
    const [renameRequest, setRenameRequest] = useState<{ nodeId: string; nonce: number } | null>(null);
    const requestRenameNode = useCallback(
        (nodeId: string) => {
            setSelectedNodeIds(new Set([nodeId]));
            setDialogNodeId(null);
            setRenameRequest((current) => ({ nodeId, nonce: (current?.nonce || 0) + 1 }));
            /* 请求是一次性的：稍后清掉，节点被视口裁剪后重新挂载时不会又自己进入改名 */
            window.setTimeout(() => setRenameRequest((current) => (current?.nodeId === nodeId ? null : current)), 400);
        },
        [setDialogNodeId, setSelectedNodeIds],
    );

    /* 多选悬浮工具栏的动作 —— 与底部工具栏复用同一批页面层回调 */
    const handleSaveAssets = useCallback(
        (ids: string[]) => {
            const byId = new Map(nodesRef.current.map((node) => [node.id, node]));
            const targets = ids.map((id) => byId.get(id)).filter((node): node is CanvasNodeData => Boolean(node));
            void Promise.allSettled(targets.map((node) => saveNodeAsset(node))).then((results) => {
                const failed = results.filter((result) => result.status === "rejected").length;
                if (failed) message.warning(`${failed} 项保存失败，其余已加入素材`);
            });
        },
        [message, nodesRef, saveNodeAsset],
    );

    const handleDuplicateSelection = useCallback(
        (ids: string[]) => {
            const idSet = new Set(ids);
            const sources = nodesRef.current.filter((node) => idSet.has(node.id));
            if (!sources.length) return;
            const left = Math.min(...sources.map((node) => node.position.x));
            const right = Math.max(...sources.map((node) => node.position.x + node.width));
            const offsetX = right - left + 36;
            // 每个来源组各自生成一个新组：既不让副本与原组共用 groupId，也不把不同组揉成一组
            const clonedGroups = new Map<string, string>();
            const copies: CanvasNodeData[] = sources.map((node) => {
                const sourceGroupId = node.metadata?.groupId;
                let groupId: string | undefined;
                if (sourceGroupId) {
                    if (!clonedGroups.has(sourceGroupId)) clonedGroups.set(sourceGroupId, `group-${crypto.randomUUID()}`);
                    groupId = clonedGroups.get(sourceGroupId);
                }
                return {
                    ...node,
                    id: `${node.type}-${crypto.randomUUID()}`,
                    title: `${node.title} 副本`,
                    position: { x: node.position.x + offsetX, y: node.position.y },
                    metadata: {
                        ...node.metadata,
                        groupId,
                        imageTask: undefined,
                        videoTask: undefined,
                        videoTaskRequest: undefined,
                        audioTask: undefined,
                        textTask: undefined,
                        uploadState: undefined,
                        errorDetails: undefined,
                        status: node.metadata?.content ? ("success" as const) : ("idle" as const),
                        isBatchRoot: false,
                        batchChildIds: undefined,
                        batchRootId: undefined,
                        primaryImageId: undefined,
                        imageBatchExpanded: false,
                    },
                };
            });
            const nextNodes = [...nodesRef.current, ...copies];
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
            setSelectedNodeIds(new Set(copies.map((node) => node.id)));
            setToolbarNodeId(null);
        },
        [flushProjectSave, nodesRef, projectId, setNodes, setSelectedNodeIds, setToolbarNodeId, updateProject],
    );

    /* Ctrl/Cmd+D：创建副本（与多选工具条「创建副本」同一逻辑）。焦点在输入框里时不拦，交给浏览器/输入框。 */
    useEffect(() => {
        const handleDuplicateKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "d") return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input,textarea,select,[contenteditable='true'],[data-canvas-no-zoom]")) return;
            const ids = Array.from(selectedNodeIdsRef.current);
            if (!ids.length) return;
            event.preventDefault();
            handleDuplicateSelection(ids);
        };
        window.addEventListener("keydown", handleDuplicateKey);
        return () => window.removeEventListener("keydown", handleDuplicateKey);
    }, [handleDuplicateSelection, selectedNodeIdsRef]);

    const handleRunSelection = useCallback(
        (ids: string[]) => {
            const idSet = new Set(ids);
            const targets = nodesRef.current.filter((node) => idSet.has(node.id) && Boolean(node.metadata?.composerContent || node.metadata?.prompt));
            if (!targets.length) {
                message.info("所选节点没有可执行的提示词");
                return;
            }
            void Promise.allSettled(targets.map((node) => handleGenerateNode(node.id, node.metadata?.generationMode || "image", node.metadata?.composerContent ?? node.metadata?.prompt ?? ""))).then((results) => {
                const failed = results.filter((result) => result.status === "rejected").length;
                if (failed) message.warning(`${failed} 项执行失败`);
            });
        },
        [handleGenerateNode, message, nodesRef],
    );

    /* 排列 / 对齐 / 分布共用：一次 setNodes 写全部位置 = 一步撤销，并立即保存 */
    const commitPositionUpdates = useCallback(
        (updates: CanvasNodePositionUpdate[]) => {
            if (!updates.length) return;
            const nextNodes = applyPositionUpdates(nodesRef.current, updates);
            setNodes(nextNodes);
            updateProject(projectId, { nodes: nextNodes });
            void flushProjectSave(projectId);
        },
        [flushProjectSave, nodesRef, projectId, setNodes, updateProject],
    );
    const handleArrangeSelection = useCallback((ids: string[], mode: CanvasArrangeMode) => commitPositionUpdates(arrangeCanvasNodes(nodesRef.current, ids, mode)), [commitPositionUpdates, nodesRef]);
    const handleAlignSelection = useCallback((ids: string[], mode: CanvasAlignMode) => commitPositionUpdates(alignCanvasNodes(nodesRef.current, ids, mode)), [commitPositionUpdates, nodesRef]);
    const handleDistributeSelection = useCallback((ids: string[], mode: CanvasDistributeMode) => commitPositionUpdates(distributeCanvasNodes(nodesRef.current, ids, mode)), [commitPositionUpdates, nodesRef]);

    /* ⌘/Ctrl+G 打组、Shift+⌘/Ctrl+G 解组；F2 重命名单个选中节点。焦点在输入框里时不拦（浏览器/输入框自己的行为优先） */
    useEffect(() => {
        const handleIdentityKeys = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.altKey || event.isComposing) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input,textarea,select,[contenteditable='true'],[role='textbox'],[data-canvas-no-zoom]")) return;
            const ids = Array.from(selectedNodeIdsRef.current);
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g") {
                /* 画布上一律吞掉 ⌘G（浏览器默认是「查找下一个」），即使没有可打组的选区 */
                event.preventDefault();
                if (event.shiftKey) {
                    if (ids.some((id) => nodesRef.current.find((node) => node.id === id)?.metadata?.groupId)) handleUngroupNodes(ids);
                } else if (ids.length >= 2) handleGroupNodes(ids);
                return;
            }
            if (event.key === "F2" && !event.ctrlKey && !event.metaKey && !event.shiftKey && ids.length === 1) {
                event.preventDefault();
                requestRenameNode(ids[0]);
            }
        };
        window.addEventListener("keydown", handleIdentityKeys);
        return () => window.removeEventListener("keydown", handleIdentityKeys);
    }, [handleGroupNodes, handleUngroupNodes, nodesRef, requestRenameNode, selectedNodeIdsRef]);

    /* 从组工具栏点「添加素材」时记下目标组：新节点落在组框右侧并直接归组 */
    const assetInsertTargetRef = useRef<{ groupId?: string; position?: Position } | null>(null);
    const handleAddMaterial = useCallback(
        (ids: string[]) => {
            const groupId = commonGroupId(nodesRef.current, ids);
            const members = groupId ? nodesRef.current.filter((node) => node.metadata?.groupId === groupId) : [];
            assetInsertTargetRef.current = groupId && members.length
                ? { groupId, position: { x: Math.max(...members.map((node) => node.position.x + node.width)) + 40, y: Math.min(...members.map((node) => node.position.y)) } }
                : null;
            setAssetPickerOpen(true);
        },
        [setAssetPickerOpen],
    );

    const groupLabels = useMemo(() => buildGroupLabels(nodes), [nodes]);
    const selectionActions = useMemo(
        () => ({
            onSaveAssets: handleSaveAssets,
            onDuplicate: handleDuplicateSelection,
            onDownload: () => void downloadSelectedMedia(),
            onRun: handleRunSelection,
            onAddMaterial: handleAddMaterial,
            onDelete: (ids: string[]) => deleteNodes(new Set(ids)),
            onArrange: handleArrangeSelection,
            onAlign: handleAlignSelection,
            onDistribute: handleDistributeSelection,
        }),
        [deleteNodes, downloadSelectedMedia, handleAddMaterial, handleAlignSelection, handleArrangeSelection, handleDistributeSelection, handleDuplicateSelection, handleRunSelection, handleSaveAssets],
    );
    const handleImageSettingsOpenChange = useCallback((open: boolean) => {
        setNodeImageSettingsOpen(open);
        if (open) setToolbarNodeId(null);
    }, []);
    const renderCanvasConfigGenerate = useCallback(
        (nodeId: string) => {
            const target = nodesRef.current.find((item) => item.id === nodeId);
            void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
        },
        [handleGenerateNode],
    );
    const renderCanvasConfigComposer = useCallback(
        (panelNode: CanvasNodeData) => (
            <CanvasConfigComposer
                value={panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? ""}
                inputs={configInputsById.get(panelNode.id) || []}
                onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                onClose={() => setDialogNodeId(null)}
            />
        ),
        [configInputsById, handleConfigNodeChange],
    );
    const renderCanvasPromptPanel = useCallback(
        (panelNode: CanvasNodeData) => (
            <CanvasNodePromptPanel
                node={panelNode}
                isRunning={runningNodeId === panelNode.id}
                mentionReferences={mentionReferencesByNodeId.get(panelNode.id) || emptyMentionReferences}
                onLocateReference={locateCanvasNode}
                onRemoveReference={handleRemoveReferences}
                onPromptChange={handleNodePromptChange}
                onConfigChange={handleConfigNodeChange}
                onGenerate={handleGenerateNode}
                onStop={confirmStopGeneration}
                onImageSettingsOpenChange={handleImageSettingsOpenChange}
                autoFocus={shouldAutoFocusPromptPanel(panelNode.id, quietPanelNodeIdRef.current)}
            />
        ),
        [confirmStopGeneration, emptyMentionReferences, handleConfigNodeChange, handleGenerateNode, handleImageSettingsOpenChange, handleNodePromptChange, handleRemoveReferences, locateCanvasNode, mentionReferencesByNodeId, runningNodeId],
    );
    const renderCanvasPanel = useCallback((panelNode: CanvasNodeData) => (panelNode.type === CanvasNodeType.Config ? renderCanvasConfigComposer(panelNode) : renderCanvasPromptPanel(panelNode)), [renderCanvasConfigComposer, renderCanvasPromptPanel]);
    const renderCanvasNodePanel = useCallback(
        (contentNode: CanvasNodeData) => (
            <CanvasConfigNodePanel
                node={contentNode}
                isRunning={runningNodeId === contentNode.id}
                inputSummary={getInputSummary(configInputsById.get(contentNode.id) || [])}
                references={mentionReferencesByNodeId.get(contentNode.id) || emptyMentionReferences}
                onConfigChange={handleConfigNodeChange}
                onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
                onStop={confirmStopGeneration}
                onGenerate={renderCanvasConfigGenerate}
            />
        ),
        [configInputsById, confirmStopGeneration, emptyMentionReferences, handleConfigNodeChange, mentionReferencesByNodeId, renderCanvasConfigGenerate, runningNodeId],
    );
    const renderCanvasNodeContent = useCallback((contentNode: CanvasNodeData) => renderCanvasNodePanel(contentNode), [renderCanvasNodePanel]);

    /* 右键菜单的重命名 / 打组 / 解组（D1）：作用对象 = 右键的节点在选区里时用整个选区，否则只有它自己 */
    const contextMenuGroupActions = (nodeId: string) => {
        const selected = selectedNodeIdsRef.current;
        const ids = selected.has(nodeId) ? Array.from(selected) : [nodeId];
        const groupId = commonGroupId(nodes, ids);
        const anyGrouped = ids.some((id) => nodes.find((node) => node.id === id)?.metadata?.groupId);
        const close = (fn: () => void) => () => {
            setContextMenu(null);
            fn();
        };
        return {
            onRename: ids.length === 1 ? close(() => requestRenameNode(nodeId)) : undefined,
            onGroup: ids.length >= 2 && !groupId ? close(() => handleGroupNodes(ids)) : undefined,
            onUngroup: anyGrouped ? close(() => handleUngroupNodes(ids)) : undefined,
        };
    };

    const canvasNodeProps = useMemo(
        () => ({
            onHoverStart: handleHoverStart,
            onHoverEnd: handleHoverEnd,
            onContentChange: handleNodeContentChange,
            onPromptSuggestion: handlePromptSuggestion,
            onToggleBatch: toggleBatchExpanded,
            onSetBatchPrimary: setBatchPrimary,
            onRetry: handleNodeRetryAction,
            onGenerateImage: generateImageFromTextNode,
            onOpenPanel: handleOpenPanel,
            onImageDimensions: handleImageDimensions,
            onViewImage: handleViewImage,
            onRename: handleRenameNode,
            onSwitchVersion: handleSwitchNodeVersion,
        }),
        [handleRenameNode, handleSwitchNodeVersion, generateImageFromTextNode, handleHoverEnd, handleHoverStart, handleImageDimensions, handleNodeContentChange, handleNodeRetryAction, handleOpenPanel, handlePromptSuggestion, handleViewImage, setBatchPrimary, toggleBatchExpanded],
    );
    const getCanvasNodeViewProps = useCallback(
        (node: CanvasNodeData) => ({
            editRequestNonce: editingNodeId === node.id ? editRequestNonce : 0,
            renameRequestNonce: renameRequest?.nodeId === node.id ? renameRequest.nonce : 0,
            showPanel: dialogNodeId === node.id,
            batchCount: batchChildCountById.get(node.id) || 0,
            batchExpanded: Boolean(node.metadata?.imageBatchExpanded),
            batchClosing: Boolean(node.metadata?.batchRootId && collapsingBatchIds.has(node.metadata.batchRootId)),
            batchOpening: openingBatchIds.has(node.id),
            batchRecovering: collapsingBatchIds.has(node.id),
            batchMotion: batchMotionById.get(node.id),
            showImageInfo,
            mentionReferences: mentionReferencesByNodeId.get(node.id) || emptyMentionReferences,
        }),
        [batchChildCountById, batchMotionById, collapsingBatchIds, dialogNodeId, editingNodeId, editRequestNonce, emptyMentionReferences, mentionReferencesByNodeId, openingBatchIds, renameRequest, showImageInfo],
    );

    if (!projectLoaded)
        return projectLoadError ? (
            <div className="flex h-full flex-col items-center justify-center gap-3" style={{ background: theme.canvas.backdrop, color: theme.node.text }}>
                <span role="alert">项目加载失败：{projectLoadError}</span>
                <div className="flex gap-3">
                    <Button icon={<RotateCcw className="size-4" />} onClick={retryProjectLoad}>
                        重新加载
                    </Button>
                    <Button onClick={() => router.push("/canvas")}>返回画布列表</Button>
                </div>
            </div>
        ) : (
            <CanvasRefreshShell />
        );
    return (
        <main className="canvas-page flex h-full min-h-0 w-full min-w-0 max-w-full overflow-hidden" style={{ ...paletteStyle, background: theme.canvas.backdrop, color: theme.node.text }}>
            {!entryReady ? (
                <div role="status" aria-label="项目正在加载中" className="fixed inset-0 z-[1500] flex flex-col items-center justify-center gap-4" style={{ background: theme.canvas.backdrop, color: theme.node.text }}>
                    <LoaderCircle className="size-8 animate-spin" />
                    <span className="text-sm">项目正在加载中...</span>
                </div>
            ) : null}
            <CanvasAssetsPanel
                open={assetPickerOpen}
                projectId={projectId}
                projectTitle={currentProject?.title || "未命名画布"}
                nodes={nodes}
                onOpenProject={(id) => {
                    void loadProject(id).catch(() => undefined);
                    router.push(`/canvas/${id}`);
                }}
                onOpenProjects={() => router.push("/canvas")}
                onCreateProject={createAndOpenProject}
                onInsertAsset={(payload) => {
                    const target = assetInsertTargetRef.current;
                    assetInsertTargetRef.current = null;
                    handleAssetInsert(payload, target || undefined);
                }}
                onInsertPrompt={(text) => {
                    const target = assetInsertTargetRef.current;
                    assetInsertTargetRef.current = null;
                    insertAssistantText(text, target || undefined);
                }}
                onLocateNode={locateCanvasNode}
                onClose={() => {
                    assetInsertTargetRef.current = null;
                    setAssetPickerOpen(false);
                }}
            />
            <section className="relative min-w-0 max-w-full flex-1 overflow-hidden">
                <CanvasTopBar
                    title={currentProject?.title || "未命名画布"}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={() => setTitleEditing(false)}
                    saveState={projectSaveState}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    onWorkbench={() => router.push("/create")}
                    onDeleteProject={deleteCurrentProject}
                    onImportImage={() => handleUploadRequest()}
                    onExport={() => void exportCurrentProject()}
                    exporting={exportingProject}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    assetsOpen={assetPickerOpen}
                    onToggleAssets={() => setAssetPickerOpen((value) => !value)}
                />

                <CanvasSurface
                    onConnectStart={() => {
                        setDialogNodeId(null);
                        setToolbarNodeId(null);
                        setHoveredNodeId(null);
                        setNodeImageSettingsOpen(false);
                        setEditingNodeId(null);
                        setInfoNodeId(null);
                        setCropNodeId(null);
                        setMaskEditNodeId(null);
                        setSplitNodeId(null);
                        setUpscaleNodeId(null);
                        setAngleNodeId(null);
                        setEmotionNodeId(null);
                        setPreviewNodeId(null);
                        setAssetPickerOpen(false);
                        setContextMenu(null);
                        setNodeCreatePosition(null);
                        closeAgent();
                    }}
                    pendingConnectionCreate={pendingConnectionCreate}
                    containerRef={containerRef}
                    nodes={nodes}
                    hiddenNodeIds={hiddenCanvasNodeIds}
                    connections={connections}
                    viewport={viewport}
                    backgroundMode={backgroundMode}
                    interactionMode={interactionMode}
                    minimapOpen={isMiniMapOpen}
                    selectedNodeIds={selectedNodeIds}
                    selectedConnectionId={selectedConnectionId}
                    hoverStore={hoverStore}
                    resourceReferenceIndex={resourceReferenceIndex}
                    resourceContextNodeId={dialogNodeId}
                    nodeProps={canvasNodeProps}
                    getNodeViewProps={getCanvasNodeViewProps}
                    renderPanel={renderCanvasPanel}
                    renderNode={renderCanvasNodeContent}
                    onGroupNodes={handleGroupNodes}
                    onUngroupNodes={handleUngroupNodes}
                    onRenameGroup={handleRenameGroup}
                    followNodeRequest={followNodeRequest}
                    groupLabels={groupLabels}
                    selectionActions={selectionActions}
                    onNodesCommit={(updates) => {
                        const updatesById = new Map(updates.map((update) => [update.id, update]));
                        const nextNodes = nodesRef.current.map((node) => {
                            const update = updatesById.get(node.id);
                            return update
                                ? {
                                      ...node,
                                      position: update.position ?? node.position,
                                      width: update.width ?? node.width,
                                      height: update.height ?? node.height,
                                  }
                                : node;
                        });
                        setNodes(nextNodes);
                        updateProject(projectId, { nodes: nextNodes });
                        void flushProjectSave(projectId);
                    }}
                    onSelectionChange={(nodeIds, connectionId) => {
                        setSelectedNodeIds(nodeIds);
                        setSelectedConnectionId(connectionId);
                        setToolbarNodeId(nodeIds.size === 1 && !connectionId ? Array.from(nodeIds)[0] : null);
                        /* 多选时由多选工具条接管，收起单节点生成面板 */
                        if (nodeIds.size >= 2) setDialogNodeId(null);
                        setContextMenu(null);
                    }}
                    onViewportCommit={(next) => {
                        setViewport(next);
                        setContextMenu(null);
                        setNodeCreatePosition(null);
                    }}
                    onConnect={({ source, target }) => connectNodes({ nodeId: source, handleType: "source" }, target)}
                    onConnectBatch={connectNodesBatch}
                    onConnectionCreate={({ nodeId, handleType, position, sourceNodeIds }) => setPendingConnectionCreate({ connection: { nodeId, handleType }, position, sourceNodeIds })}
                    onPaneClick={() => {
                        setNodeCreatePosition(null);
                        setDialogNodeId(null);
                        deselectCanvas();
                        pauseCanvasVideos();
                    }}
                    onPaneDoubleClick={(position) => {
                        setContextMenu(null);
                        setDialogNodeId(null);
                        setNodeCreatePosition(position);
                    }}
                    onPaneContextMenu={(event) => preventCanvasContextMenu(event as React.MouseEvent)}
                    onNodeContextMenu={(event, id) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setDialogNodeId(null);
                        setEditingNodeId(null);
                        setToolbarNodeId(null);
                        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId: id });
                    }}
                    onEdgeContextMenu={(event, id) => {
                        setSelectedConnectionId(id);
                        setSelectedNodeIds(new Set());
                        setToolbarNodeId(null);
                        setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId: id });
                    }}
                    onEdgeCut={(id) => {
                        deleteConnection(id);
                        message.info("已切断参考，Ctrl+Z 可撤销");
                    }}
                    onDrop={(event) => handleDrop(event as React.DragEvent<HTMLDivElement>)}
                    onSizeChange={setSize}
                    onDragStateChange={(dragging) => {
                        nodeDraggingRef.current = dragging;
                        setIsNodeDragging(dragging);
                        if (dragging) {
                            setDialogNodeId(null);
                            setToolbarNodeId(null);
                            setNodeImageSettingsOpen(false);
                        }
                    }}
                    onViewportInteractionChange={(interacting) => {
                        nodeDraggingRef.current = interacting;
                    }}
                    overlay={
                        <>
                            {pendingConnectionCreate ? (
                                <CanvasConnectionMenuErrorBoundary onClose={cancelPendingConnectionCreate}>
                                    <ConnectionCreateMenu pending={pendingConnectionCreate} scale={viewport.k} onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)} onClose={cancelPendingConnectionCreate} />
                                </CanvasConnectionMenuErrorBoundary>
                            ) : null}
                            {nodeCreatePosition ? (
                                <NodeCreateMenu
                                    position={nodeCreatePosition}
                                    scale={viewport.k}
                                    onUpload={() => {
                                        handleUploadRequest(undefined, nodeCreatePosition);
                                        setNodeCreatePosition(null);
                                    }}
                                    onCreate={(type) => {
                                        createNode(type, nodeCreatePosition);
                                        setNodeCreatePosition(null);
                                    }}
                                    onClose={() => setNodeCreatePosition(null)}
                                />
                            ) : null}
                        </>
                    }
                />

                {projectLoaded && entryReady && canvasIsEmpty ? <CanvasEmptyGuide onAddNode={(type) => createNode(type)} /> : null}
                <CanvasReferencePickerDialog
                    open={Boolean(imageReferencePick.picker)}
                    sources={(imageReferencePick.picker?.sourceIds || []).flatMap((id) => nodes.find((node) => node.id === id) || [])}
                    onChoose={imageReferencePick.chooseReference}
                    onUpload={(file) => void imageReferencePick.uploadReference(file)}
                    onClose={imageReferencePick.closePicker}
                />

                <CanvasNodeHoverToolbar
                    node={isNodeDragging || nodeImageSettingsOpen ? null : toolbarNode}
                    viewport={viewport}
                    onKeep={keepNodeToolbar}
                    onInfo={(node) => setInfoNodeId(node.id)}
                    onEditText={openTextEditor}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                    onToggleDialog={(node) => {
                        quietPanelNodeIdRef.current = null;
                        setDialogNodeId((current) => (current === node.id ? null : node.id));
                    }}
                    onGenerateImage={generateImageFromTextNode}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onDownload={downloadNodeImage}
                    onSaveAsset={(node) => void saveNodeAsset(node).catch((error) => message.error(error instanceof Error ? error.message : "素材保存失败"))}
                    onMaskEdit={(node) => setMaskEditNodeId(node.id)}
                    onCrop={(node) => setCropNodeId(node.id)}
                    onSplit={(node) => setSplitNodeId(node.id)}
                    onSplitLayers={(node) => void splitImageLayers(node).catch((error) => message.error(error instanceof Error ? error.message : "智能分层失败"))}
                    onRemoveBackground={(node) => void removeBackgroundImageNode(node).catch((error) => message.error(error instanceof Error ? error.message : "消除背景失败"))}
                    onEmotion={(node) => setEmotionNodeId(node.id)}
                    onUpscale={(node) => setUpscaleNodeId(node.id)}
                    onSuperResolve={(node) => setUpscaleNodeId(node.id)}
                    onAngle={(node) => setAngleNodeId(node.id)}
                    onViewImage={(node) => setPreviewNodeId(node.id)}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onDelete={(node) => deleteNodes(new Set([node.id]))}
                />

                {/* 缩放条放在 Dock 之前：底部一行视觉上是「缩放条（左）→ Dock（中）→ Agent 球（右）」，Tab 顺序跟着走（第 16 条） */}
                <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={() => setIsMiniMapOpen((value) => !value)} />

                <CanvasToolbar
                    selectedCount={selectedNodeIds.size}
                    selectedMediaCount={selectedMediaCount}
                    selectedMediaDownloadPending={selectedMediaDownloadPending}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    agentOpen={assistantOpen}
                    backgroundMode={backgroundMode}
                    interactionMode={interactionMode}
                    showImageInfo={showImageInfo}
                    onAddImage={() => createNode(CanvasNodeType.Image)}
                    onAddPanorama={() => createNode(CanvasNodeType.Panorama)}
                    onAddVideo={() => createNode(CanvasNodeType.Video)}
                    onAddAudio={() => createNode(CanvasNodeType.Audio)}
                    onAddText={() => createNode(CanvasNodeType.Text)}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    onUpload={() => handleUploadRequest()}
                    onDownloadSelectedMedia={() => void downloadSelectedMedia()}
                    onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                    onClear={() => setClearConfirmOpen(true)}
                    onInteractionModeChange={(mode) => {
                        setInteractionMode(mode);
                        setDialogNodeId(null);
                        if (userId) {
                            try {
                                localStorage.setItem(`canvas:interaction:${userId}`, mode);
                            } catch {
                                /* Device preferences may be unavailable. */
                            }
                        }
                    }}
                    onBackgroundModeChange={setBackgroundMode}
                    onShowImageInfoChange={setShowImageInfo}
                    onOpenAssets={() => {
                        setAssetPickerOpen(true);
                    }}
                    onAutoLayout={autoLayout}
                    onToggleAgent={() => (assistantOpen ? closeAgent() : openAgent())}
                    onOpenShortcuts={() => setShortcutsOpen(true)}
                />

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        onClose={() => setContextMenu(null)}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        {...(contextMenu.type === "node" ? contextMenuGroupActions(contextMenu.nodeId) : {})}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                const selectedIds = selectedNodeIdsRef.current;
                                deleteNodes(selectedIds.has(contextMenu.nodeId) ? new Set(selectedIds) : new Set([contextMenu.nodeId]));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                <input ref={imageInputRef} type="file" accept="image/*,video/*,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" className="hidden" onChange={handleImageInputChange} />

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />

                {cropNode?.metadata?.content ? (
                    <CanvasNodeCropDialog
                        dataUrl={cropNode.metadata.content}
                        open={Boolean(cropNode)}
                        onClose={() => setCropNodeId(null)}
                        onConfirm={(crop) => void cropImageNode(cropNode!, crop).catch((error) => message.error(error instanceof Error ? error.message : "图片裁剪失败"))}
                    />
                ) : null}

                {maskEditNode?.metadata?.content ? (
                    <CanvasNodeMaskEditDialog dataUrl={maskEditNode.metadata.content} open={Boolean(maskEditNode)} onClose={() => setMaskEditNodeId(null)} onConfirm={(payload) => void maskEditImageNode(maskEditNode!, payload)} />
                ) : null}

                {splitNode?.metadata?.content ? (
                    <CanvasNodeSplitDialog
                        dataUrl={splitNode.metadata.content}
                        open={Boolean(splitNode)}
                        onClose={() => setSplitNodeId(null)}
                        onConfirm={(params) => void splitImageNode(splitNode!, params).catch((error) => message.error(error instanceof Error ? error.message : "图片切分失败"))}
                    />
                ) : null}

                {upscaleNode?.metadata?.content ? (
                    <CanvasNodeUpscaleDialog
                        dataUrl={upscaleNode.metadata.content}
                        open={Boolean(upscaleNode)}
                        onClose={() => setUpscaleNodeId(null)}
                        onConfirm={(params) => void upscaleImageNode(upscaleNode!, params).catch((error) => message.error(error instanceof Error ? error.message : "图片放大失败"))}
                    />
                ) : null}

                {angleNode?.metadata?.content ? <CanvasNodeAngleDialog dataUrl={angleNode.metadata.content} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void generateAngleNode(angleNode!, params)} /> : null}

                {emotionNode?.metadata?.content ? (
                    <CanvasNodeEmotionDialog dataUrl={emotionNode.metadata.content} open={Boolean(emotionNode)} onClose={() => setEmotionNodeId(null)} onConfirm={(payload) => void emotionEditImageNode(emotionNode!, payload)} />
                ) : null}

                <Modal
                    title="图片详情"
                    open={Boolean(previewNode?.metadata?.content)}
                    centered
                    onCancel={() => setPreviewNodeId(null)}
                    footer={null}
                    width="auto"
                    styles={{ body: { padding: 0, display: "flex", justifyContent: "center", alignItems: "center", maxHeight: "80vh" } }}
                >
                    {previewNode?.metadata?.content ? <CanvasPreview key={previewNode.id + previewNode.metadata.content} source={previewNode.metadata.content} alt={previewNode.title || "图片"} /> : null}
                </Modal>

                <Modal
                    title="清空画布？"
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>取消</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                清空
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">这会删除当前画布上的所有节点和连线。</p>
                </Modal>
            </section>
            {assistantMounted ? (
                <CanvasAssistantPanel
                    initialPrompt={agentSeed?.prompt}
                    initialSkillId={agentSeed?.skillId}
                    initialPlannerModelId={agentSeed?.plannerModelId}
                    onInitialPromptSent={() => setAgentSeed(null)}
                    nodes={nodes}
                    selectedNodeIds={selectedNodeIds}
                    snapshot={agentSnapshot}
                    sessions={chatSessions}
                    activeSessionId={activeChatId}
                    onSelectNodeIds={setSelectedNodeIds}
                    onSessionsChange={handleAssistantSessionsChange}
                    onApplyOps={applyAgentOpsWithImageTools}
                    onRestoreCanvas={restoreAgentCanvas}
                    onLocateNode={locateCanvasNode}
                    onPasteImage={pasteAssistantImage}
                    closing={assistantClosing}
                    onCollapse={closeAgent}
                    presentation={agentDocked ? "dock" : "float"}
                    docked={agentDocked}
                    onDock={() => setAgentDocked((value) => !value)}
                />
            ) : null}
            <CanvasShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </main>
    );
}

/**
 * Pauses every playing canvas video while keeping its current position, so clicking
 * empty space stops playback without forcing the user to hit the node again.
 */
function pauseCanvasVideos() {
    document.querySelectorAll<HTMLVideoElement>("[data-canvas-video]").forEach((video) => {
        if (!video.paused) video.pause();
    });
}

function CanvasPreview({ source, alt }: { source: string; alt: string }) {
    const [ready, setReady] = useState(false);
    const [fallback, setFallback] = useState(false);
    const large = fallback ? source : imagePreviewUrl(source, 1920);
    const small = imagePreviewUrl(source, 640);
    const style = { maxWidth: "100%", maxHeight: "80vh", objectFit: "contain" } as const;
    return <>
        {!ready && small !== large && <img src={small} alt="" style={style} />}
        <img src={large} fetchPriority="high" decoding="async" alt={alt} onError={() => setFallback(true)} onLoad={() => setReady(true)} style={{ ...style, position: !ready && small !== large ? "absolute" : "relative" }} />
    </>;
}
