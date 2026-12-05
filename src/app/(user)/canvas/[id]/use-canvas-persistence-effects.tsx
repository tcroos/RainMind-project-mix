"use client";

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from "react";

import { GenerationTaskNeedsReviewError, isGenerationTaskNeedsReviewError } from "@/services/api/generation-task-state";
import { isDefinitiveGenerationTaskRequestFailure } from "@/services/api/generation-task-request-error";
import { isImageGenerationTaskDeferredError } from "@/services/api/image";
import { findServerVideoGenerationTask } from "@/services/api/video";
import { CanvasNodeType, isCanvasImageNodeType } from "../types";
import { CANVAS_MIN_ZOOM } from "../utils/canvas-zoom";
import { classifyCanvasVideoTaskFailure, hasExhaustedVideoRequestLookups, hasRecoverableCanvasVideoTaskRequest, shouldResumeCanvasVideoTask } from "./canvas-video-task-recovery";
import { withDerivedCanvasTaskStates } from "./canvas-node-task-state";

import { NODE_STATUS_ERROR, NODE_STATUS_LOADING } from "./canvas-page-elements";
import { buildGenerationConfig, isGenerationCanceled, normalizeCanvasConfigNodeLayout, prepareAssistantImages, prepareCanvasImages } from "./canvas-page-utils";
import { pauseCanvasGenerationReview } from "./canvas-generation-review";

import { canvasDraftConflictCount, canvasDraftHasChanges, canvasDraftRestorePromptText, clearCanvasProjectDraft, readCanvasProjectDraft, readCanvasViewport, useCanvasStore, writeCanvasViewport } from "../stores/use-canvas-store";

import type { CanvasPageState } from "./use-canvas-page-state";
import type { CanvasTaskRuntime } from "./use-canvas-task-runtime";
import { commitCanvasHistory } from "../utils/canvas-history-rebase";
import { describeCanvasError } from "../utils/canvas-user-error";

export function useCanvasPersistenceEffects({ state, tasks }: { state: CanvasPageState; tasks: CanvasTaskRuntime }) {
    const skipInitialProjectSyncRef = useRef(false);
    const videoRetryTimersRef = useRef(new Map<string, number>());
    const videoRequestLookupsRef = useRef(new Set<string>());
    const videoRequestLookupAttemptsRef = useRef(new Map<string, number>());
    const [videoRetryNonce, triggerVideoRetry] = useReducer((value: number) => value + 1, 0);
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
        hydrate,
        loadProject,
        createProject,
        updateProject,
        flushProjectSave,
        restoreProjectDraft,
        projectRevision,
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
        viewport,
        setViewport,
        size,
        setSize,
        selectedNodeIds,
        setSelectedNodeIds,
        selectedConnectionId,
        setSelectedConnectionId,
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
        showImageInfo,
        setShowImageInfo,
        clearConfirmOpen,
        setClearConfirmOpen,
        assetPickerOpen,
        setAssetPickerOpen,
        projectLoaded,
        setProjectLoaded,
        setProjectLoadError,
        projectLoadAttempt,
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
        nodesRef,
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
    } = state;
    const { createHistoryEntry, startGenerationRequest, finishGenerationRequest, stopGenerationByRunningId, confirmStopGeneration, completeVideoTask, completeImageTask, startAndCompleteImageTask, completeTextTask, completeAudioTask, captureCanvasTaskIdentity, canvasTaskCommitGuard } = tasks;
    const clearCanvasLayerProgress = (nodeId: string) => {
        const sourceNodeId = nodesRef.current.find((node) => node.id === nodeId)?.metadata?.sourceLayerNodeId || nodeId;
        message.destroy(`canvas-layers-${sourceNodeId}`);
        message.destroy(`canvas-subject-${sourceNodeId}`);
    };
    const deferReviewedTask = (nodeId: string, errorDetails: string) => {
        clearCanvasLayerProgress(nodeId);
        setNodes((prev) => pauseCanvasGenerationReview(prev, [nodeId], errorDetails));
    };
    const deferVideoTask = useCallback(
        (nodeId: string) => {
            setNodes((prev) => prev.map((item) => (item.id === nodeId && (item.metadata?.videoTask || item.metadata?.videoTaskRequest) ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
            const existing = videoRetryTimersRef.current.get(nodeId);
            if (existing) window.clearTimeout(existing);
            const timer = window.setTimeout(() => {
                videoRetryTimersRef.current.delete(nodeId);
                triggerVideoRetry();
            }, 15_000);
            videoRetryTimersRef.current.set(nodeId, timer);
        },
        [setNodes],
    );

    /* 上次离开时没同步到服务端的改动（失败/冲突/卸载时写下的本地草稿）：
     * 与服务端版本一致就静默清掉（说明 keepalive 其实成功了），否则提示恢复。 */
    const draftPromptOpenRef = useRef(false);
    const offerDraftRestore = (project: Parameters<typeof canvasDraftHasChanges>[1]) => {
        if (!userId || draftPromptOpenRef.current) return;
        const draft = readCanvasProjectDraft(userId, project.id);
        if (!draft) return;
        if (!canvasDraftHasChanges(draft, project)) {
            clearCanvasProjectDraft(userId, project.id);
            return;
        }
        draftPromptOpenRef.current = true;
        const savedAt = new Date(draft.savedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
        modal.confirm({
            title: "发现未保存到服务器的改动",
            content: canvasDraftRestorePromptText(savedAt, canvasDraftConflictCount(draft, project)),
            okText: "恢复改动",
            cancelText: "丢弃",
            closable: false,
            maskClosable: false,
            onOk: () => {
                draftPromptOpenRef.current = false;
                restoreProjectDraft(project.id, draft);
            },
            onCancel: () => {
                draftPromptOpenRef.current = false;
                clearCanvasProjectDraft(userId, project.id);
            },
        });
    };

    useEffect(
        () => () => {
            videoRetryTimersRef.current.forEach((timer) => window.clearTimeout(timer));
            videoRetryTimersRef.current.clear();
        },
        [],
    );

    useEffect(() => {
        if (userId) void hydrate();
    }, [hydrate, userId]);

    useEffect(() => {
        if (!userId) return;
        let cancelled = false;
        setProjectLoaded(false);
        setProjectLoadError(null);
        void loadProject(projectId)
            .then((project) => {
                const restoredNodes = prepareCanvasImages(project.nodes)
                    .map(normalizeCanvasConfigNodeLayout)
                    .map((node) => (node.metadata?.uploadState === "uploading" ? { ...node, metadata: { ...node.metadata, status: "error" as const, uploadState: "failed" as const, errorDetails: "上传已中断，请重新选择文件" } } : node));
                const restoredSessions = prepareAssistantImages(project.chatSessions || []);
                if (cancelled) return;
                skipInitialProjectSyncRef.current = true;
                setNodes(restoredNodes);
                setConnections(project.connections);
                setChatSessions(restoredSessions);
                setActiveChatId(project.activeChatId || null);
                /* 进入画布默认点阵：旧项目存的 lines（方格线）统一按 dots 显示；blank（纯色）是明确选择，保留 */
                const restoredBackgroundMode = project.backgroundMode === "lines" ? "dots" : project.backgroundMode;
                setBackgroundMode(restoredBackgroundMode);
                setShowImageInfo(project.showImageInfo || false);
                /* 视口只存本地（按画布 id）；本地没有时回退到服务端里的旧值（兼容改造前保存的画布） */
                const localViewport = readCanvasViewport(projectId);
                const restoredViewport = localViewport || project.viewport;
                setViewport({ ...restoredViewport, k: Math.max(restoredViewport.k, CANVAS_MIN_ZOOM) });
                didInitialCenterRef.current = Boolean(localViewport || restoredNodes.length || project.connections.length || project.viewport.x || project.viewport.y || project.viewport.k !== 1 || project.createdAt !== project.updatedAt);
                historyRef.current = { past: [], future: [] };
                if (historyCommitTimerRef.current) {
                    clearTimeout(historyCommitTimerRef.current);
                    historyCommitTimerRef.current = null;
                }
                lastHistoryRef.current = {
                    nodes: restoredNodes,
                    connections: project.connections,
                    chatSessions: restoredSessions,
                    activeChatId: project.activeChatId || null,
                    backgroundMode: restoredBackgroundMode,
                    showImageInfo: project.showImageInfo || false,
                };
                setHistoryState({ canUndo: false, canRedo: false });
                setProjectLoaded(true);
                offerDraftRestore(project);
            })
            .catch((error) => {
                if (cancelled) return;
                const text = error instanceof Error ? error.message : "画布项目加载失败";
                if (text.includes("不存在")) router.replace("/canvas");
                else setProjectLoadError(text);
            });
        return () => {
            cancelled = true;
        };
    }, [loadProject, projectId, router, userId, projectLoadAttempt, projectRevision, setProjectLoadError]);

    useEffect(() => {
        if (!projectLoaded) return;
        const resumable = nodes.filter((node) => isCanvasImageNodeType(node.type) && node.metadata?.status === NODE_STATUS_LOADING && node.metadata.imageTask && !generationRequestsRef.current.has(node.id));
        resumable.forEach((node) => {
            const task = node.metadata?.imageTask;
            if (!task || resumingImageTaskIdsRef.current.has(node.id)) return;
            resumingImageTaskIdsRef.current.add(node.id);
            const identity = captureCanvasTaskIdentity(node.id, node.id, task.id);
            const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), task.id, identity);
            const generationConfig = buildGenerationConfig(effectiveConfig, node, "image");
            setRunningNodeId((current) => current || node.id);
            void completeImageTask(node.id, generationConfig, task, controller, node.metadata?.prompt, undefined, identity)
                .catch((error) => {
                    if (isGenerationCanceled(error)) return;
                    const errorDetails = error instanceof Error ? error.message : "图片生成失败";
                    clearCanvasLayerProgress(node.id);
                    if (isImageGenerationTaskDeferredError(error)) {
                        message.info(errorDetails);
                        setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails } } : item)));
                        return;
                    }
                    if (isGenerationTaskNeedsReviewError(error)) {
                        deferReviewedTask(node.id, errorDetails);
                        return;
                    }
                    message.error({ key: `canvas-generation-failed-${node.id}`, content: describeCanvasError(errorDetails).message });
                     if (canvasTaskCommitGuard(identity)) setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, imageTask: undefined } } : item)));
                })
                .finally(() => {
                    resumingImageTaskIdsRef.current.delete(node.id);
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                });
        });
    }, [canvasTaskCommitGuard, completeImageTask, effectiveConfig, finishGenerationRequest, message, nodes, projectLoaded, startGenerationRequest]);

    useEffect(() => {
        if (!projectLoaded) return;
        const resumable = nodes.filter((node) => {
            const clientRequestId = node.metadata?.videoTaskRequest?.clientRequestId;
            if (clientRequestId) {
                const lookupKey = `${projectId}:${node.id}:${clientRequestId}`;
                if (hasExhaustedVideoRequestLookups(videoRequestLookupAttemptsRef.current.get(lookupKey))) return false;
            }
            return shouldResumeCanvasVideoTask(node, projectId, videoRequestLookupsRef.current) &&
                (node.metadata?.videoTask || hasRecoverableCanvasVideoTaskRequest(node)) &&
                !generationRequestsRef.current.has(node.id) &&
                !videoRetryTimersRef.current.has(node.id);
        });
        resumable.forEach((node) => {
            if (resumingVideoTaskIdsRef.current.has(node.id)) return;
            resumingVideoTaskIdsRef.current.add(node.id);
             const identity = captureCanvasTaskIdentity(node.id, node.id, node.metadata?.videoTask?.id);
             const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), node.metadata?.videoTask?.id, identity);
            const generationConfig = buildGenerationConfig(effectiveConfig, node, "video");
            // 结果待确认（needs_review）的节点只是后台继续核对原任务，不是用户可停止的在途生成：不占 runningNodeId，提示词面板保持「生成」而不是「停止」。
            if (node.metadata?.status !== "needs_review") setRunningNodeId((current) => current || node.id);
            void (async () => {
                let task = node.metadata?.videoTask;
                if (!task && node.metadata?.videoTaskRequest) {
                    const lookupKey = `${projectId}:${node.id}:${node.metadata.videoTaskRequest.clientRequestId}`;
                    videoRequestLookupsRef.current.add(lookupKey);
                    try {
                        task = (await findServerVideoGenerationTask(projectId, node.metadata.videoTaskRequest, { signal: controller.signal })) || undefined;
                    } finally {
                        videoRequestLookupsRef.current.delete(lookupKey);
                    }
                    if (!task) {
                        const attempts = (videoRequestLookupAttemptsRef.current.get(lookupKey) || 0) + 1;
                        videoRequestLookupAttemptsRef.current.set(lookupKey, attempts);
                        if (attempts < 5) {
                            deferVideoTask(node.id);
                            return;
                        }
                        throw new GenerationTaskNeedsReviewError("尚未找到本次视频任务，原请求可能仍在创建中，请稍后检查状态；系统不会重新生成");
                    }
                    videoRequestLookupAttemptsRef.current.delete(lookupKey);
                    const recoveredTask = task;
                    if (!canvasTaskCommitGuard(identity)) throw new GenerationTaskNeedsReviewError("视频任务已切换项目或目标节点已删除，结果保留在任务记录中");
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, videoTask: recoveredTask } } : item)));
                }
                 if (task) await completeVideoTask(node.id, generationConfig, task, controller, node.metadata?.prompt, identity);
            })()
                .catch((error) => {
                    if (isGenerationCanceled(error)) return;
                    const errorDetails = error instanceof Error ? error.message : "视频生成失败";
                    const failureKind = isDefinitiveGenerationTaskRequestFailure(error) ? "upstream_failed" : classifyCanvasVideoTaskFailure(error);
                    if (failureKind === "needs_review") {
                        deferReviewedTask(node.id, errorDetails);
                        return;
                    }
                    if (failureKind === "query_pending") {
                        message.info("视频仍在后台生成，系统会继续查询原任务");
                        deferVideoTask(node.id);
                        return;
                    }
                    message.error({ key: `canvas-generation-failed-${node.id}`, content: describeCanvasError(errorDetails).message });
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, videoTask: undefined, videoTaskRequest: undefined } } : item)));
                })
                .finally(() => {
                    resumingVideoTaskIdsRef.current.delete(node.id);
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                });
        });
    }, [completeVideoTask, deferVideoTask, effectiveConfig, finishGenerationRequest, message, nodes, projectId, projectLoaded, startGenerationRequest, videoRetryNonce]);

    useEffect(() => {
        if (!projectLoaded) return;
        const resumable = nodes.filter((node) => node.type === CanvasNodeType.Text && node.metadata?.status === NODE_STATUS_LOADING && node.metadata.textTask && !generationRequestsRef.current.has(node.id));
        resumable.forEach((node) => {
            const task = node.metadata?.textTask;
            if (!task || resumingTextTaskIdsRef.current.has(node.id)) return;
            resumingTextTaskIdsRef.current.add(node.id);
             const identity = captureCanvasTaskIdentity(node.id, node.id, task.id);
             const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), task.id, identity);
            const generationConfig = buildGenerationConfig(effectiveConfig, node, "text");
            setRunningNodeId((current) => current || node.id);
             void completeTextTask(node.id, generationConfig, task, controller, node.metadata?.prompt, identity)
                .catch((error) => {
                    if (isGenerationCanceled(error)) return;
                    const errorDetails = error instanceof Error ? error.message : "文本生成失败";
                    if (isGenerationTaskNeedsReviewError(error)) {
                        deferReviewedTask(node.id, errorDetails);
                        return;
                    }
                    message.error({ key: `canvas-generation-failed-${node.id}`, content: describeCanvasError(errorDetails).message });
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, textTask: undefined } } : item)));
                })
                .finally(() => {
                    resumingTextTaskIdsRef.current.delete(node.id);
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                });
        });
    }, [completeTextTask, effectiveConfig, finishGenerationRequest, message, nodes, projectLoaded, startGenerationRequest]);

    useEffect(() => {
        if (!projectLoaded) return;
        const resumable = nodes.filter((node) => node.type === CanvasNodeType.Audio && node.metadata?.status === NODE_STATUS_LOADING && node.metadata.audioTask && !generationRequestsRef.current.has(node.id));
        resumable.forEach((node) => {
            const task = node.metadata?.audioTask;
            if (!task || resumingAudioTaskIdsRef.current.has(node.id)) return;
            resumingAudioTaskIdsRef.current.add(node.id);
             const identity = captureCanvasTaskIdentity(node.id, node.id, task.id);
             const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), task.id, identity);
            const generationConfig = buildGenerationConfig(effectiveConfig, node, "audio");
            setRunningNodeId((current) => current || node.id);
             void completeAudioTask(node.id, generationConfig, task, controller, node.metadata?.prompt, identity)
                .catch((error) => {
                    if (isGenerationCanceled(error)) return;
                    const errorDetails = error instanceof Error ? error.message : "音频生成失败";
                    if (isGenerationTaskNeedsReviewError(error)) {
                        deferReviewedTask(node.id, errorDetails);
                        return;
                    }
                    message.error({ key: `canvas-generation-failed-${node.id}`, content: describeCanvasError(errorDetails).message });
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, audioTask: undefined } } : item)));
                })
                .finally(() => {
                    resumingAudioTaskIdsRef.current.delete(node.id);
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                });
        });
    }, [completeAudioTask, effectiveConfig, finishGenerationRequest, message, nodes, projectLoaded, startGenerationRequest]);

    useEffect(() => {
        if (!projectLoaded || applyingHistoryRef.current) return;
        const next = createHistoryEntry();
        const previous = lastHistoryRef.current;
        if (
            previous?.nodes === next.nodes &&
            previous.connections === next.connections &&
            previous.chatSessions === next.chatSessions &&
            previous.activeChatId === next.activeChatId &&
            previous.backgroundMode === next.backgroundMode &&
            previous.showImageInfo === next.showImageInfo
        )
            return;

        if (historyCommitTimerRef.current) clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = setTimeout(() => {
            const current = createHistoryEntry();
            const last = lastHistoryRef.current;
            if (!last) return;
            /* 生成/上传结果回写不成一步撤销，并补写进已有快照（见 utils/canvas-history-rebase.ts），撤销只退用户自己的编辑 */
            const committed = commitCanvasHistory(historyRef.current, last, current);
            historyRef.current = committed.stack;
            setHistoryState({ canUndo: committed.stack.past.length > 0, canRedo: committed.stack.future.length > 0 });
            lastHistoryRef.current = committed.last;
            historyCommitTimerRef.current = null;
        }, 180);

        return () => {
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
        };
    }, [activeChatId, backgroundMode, chatSessions, connections, createHistoryEntry, nodes, projectLoaded, showImageInfo]);

    useEffect(
        () => () => {
            if (agentCloseTimerRef.current) clearTimeout(agentCloseTimerRef.current);
        },
        [],
    );

    useEffect(() => {
        if (!projectLoaded) return;
        if (skipInitialProjectSyncRef.current) {
            skipInitialProjectSyncRef.current = false;
            return;
        }
        updateProject(projectId, { nodes: withDerivedCanvasTaskStates(nodes), connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
    }, [activeChatId, backgroundMode, chatSessions, connections, nodes, projectId, projectLoaded, showImageInfo, updateProject]);

    /* 视口（平移/缩放）只写 localStorage，不再触发服务端保存：
     * 否则只是看一看画布也会推进 updatedAt，多标签/多设备同时打开时互相 409。 */
    useEffect(() => {
        if (!projectLoaded) return;
        const timer = window.setTimeout(() => writeCanvasViewport(projectId, viewport), 300);
        return () => window.clearTimeout(timer);
    }, [projectId, projectLoaded, viewport]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (!projectLoaded) return;
        const syncLatest = () => {
            writeCanvasViewport(projectId, viewportRef.current);
            updateProject(projectId, {
                nodes: withDerivedCanvasTaskStates(nodesRef.current),
                connections: connectionsRef.current,
                chatSessions,
                activeChatId,
                backgroundMode,
                showImageInfo,
            });
        };
        const canSaveNow = () => {
            const status = useCanvasStore.getState().saveStateByProject[projectId]?.status;
            return status !== "conflict";
        };
        /* 真正离开页面：keepalive 发送（store 内部会先写本地草稿，并在超过 64KB 时降级为普通 fetch） */
        const handlePageHide = () => {
            syncLatest();
            if (canSaveNow()) void flushProjectSave(projectId, true);
        };
        /* 仅切到别的标签页：用普通 fetch（带重试）即可，没必要占 keepalive 配额 */
        const handleVisibilityChange = () => {
            if (document.visibilityState !== "hidden") return;
            syncLatest();
            if (canSaveNow() && useCanvasStore.getState().hasPendingProjectSave(projectId)) void flushProjectSave(projectId, false);
        };
        /* 还有没落到服务端的改动时拦截关闭/刷新 */
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            writeCanvasViewport(projectId, viewportRef.current);
            if (!useCanvasStore.getState().hasPendingProjectSave(projectId)) return;
            event.preventDefault();
            event.returnValue = "";
        };
        /* 网络恢复后立即重试失败的保存 */
        const handleOnline = () => {
            if (useCanvasStore.getState().saveStateByProject[projectId]?.status === "error") useCanvasStore.getState().retryProjectSave(projectId);
        };
        window.addEventListener("pagehide", handlePageHide);
        window.addEventListener("beforeunload", handleBeforeUnload);
        window.addEventListener("online", handleOnline);
        document.addEventListener("visibilitychange", handleVisibilityChange);
        return () => {
            window.removeEventListener("pagehide", handlePageHide);
            window.removeEventListener("beforeunload", handleBeforeUnload);
            window.removeEventListener("online", handleOnline);
            document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
    }, [activeChatId, backgroundMode, chatSessions, flushProjectSave, projectId, projectLoaded, showImageInfo, updateProject]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [nodes, connections, selectedNodeIds, viewport, pendingConnectionCreate]);

    useLayoutEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
            if (!didInitialCenterRef.current) {
                didInitialCenterRef.current = true;
                setViewport({ x: rect.width / 2, y: rect.height / 2, k: 1 });
            }
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, []);
}
