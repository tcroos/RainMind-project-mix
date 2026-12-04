"use client";

import { useCallback, useEffect, useRef } from "react";

import { uploadMediaFile } from "@/services/file-storage";
import { NODE_DEFAULT_SIZE } from "../constants";
import { CanvasNodeType, type CanvasNodeMetadata, type Position } from "../types";
import { isAgentInternalNode } from "../utils/canvas-auto-layout";
import { CANVAS_FOREIGN_NODES_PASTE_MESSAGE, CANVAS_NODES_MIME, canvasClipboardMarkerText, canvasFileKind, canvasUnsupportedFilesMessage, clipboardFiles, readCanvasClipboardToken, resolveCanvasPasteSource } from "../utils/canvas-clipboard";
import { findFreePlacement, nodeRect, rectsOverlap, CANVAS_PLACEMENT_GAP } from "../utils/canvas-node-placement";
import { nodeSizeFromAspect, videoNodeSizeFromNatural } from "../utils/canvas-node-size";
import { canvasEnterAction, focusNodePromptInput, isPlainEnter } from "../utils/canvas-keyboard-focus";
import { canvasZoomShortcut } from "../utils/canvas-zoom";

import { NODE_STATUS_SUCCESS, createCanvasNode } from "./canvas-page-elements";
import { audioMetadata, imageMetadata, uploadCanvasImage, videoMetadata } from "./canvas-page-utils";

import type { CanvasInteractions } from "./use-canvas-interactions";
import type { CanvasPageState } from "./use-canvas-page-state";

export function useCanvasFileActions({ state, interactions }: { state: CanvasPageState; interactions: CanvasInteractions }) {
    const {
        message,
        setNodes,
        size,
        setSelectedNodeIds,
        selectedConnectionId,
        setSelectedConnectionId,
        setHoveredNodeId,
        setPendingConnectionCreate,
        setContextMenu,
        setToolbarNodeId,
        setDialogNodeId,
        setEditingNodeId,
        setEditRequestNonce,
        quietPanelNodeIdRef,
        dialogNodeId,
        setInfoNodeId,
        setCropNodeId,
        setMaskEditNodeId,
        setEmotionNodeId,
        nodesRef,
        selectedNodeIds,
    } = state;
    const { getCanvasCenter, deleteNodes, deleteConnection, copySelectedNodes, getClipboardToken, pasteCopiedNodes, placeCanvasNode, revealCanvasRect, fitCanvasToContent, fitCanvasToSelection, stepZoom, resetZoom, undoCanvas, redoCanvas } = interactions;

    const pendingUploadsRef = useRef(new Map<string, { file: File; type: CanvasNodeType }>());
    const uploadFileNode = useCallback(
        async (id: string, file: File, type: CanvasNodeType) => {
            setNodes((prev) => prev.map((node) => (node.id === id ? { ...node, metadata: { ...node.metadata, status: "loading", uploadState: "uploading", errorDetails: undefined } } : node)));
            try {
                let metadata: CanvasNodeMetadata;
                let nextSize = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                if (type === CanvasNodeType.Image) {
                    const image = await uploadCanvasImage(file);
                    metadata = imageMetadata(image);
                    nextSize = { ...nextSize, ...nodeSizeFromAspect(image.width, image.height) };
                } else {
                    const media = await uploadMediaFile(file, type === CanvasNodeType.Video ? "video" : "audio");
                    metadata = type === CanvasNodeType.Video ? videoMetadata(media) : audioMetadata(media);
                    if (type === CanvasNodeType.Video) nextSize = { ...nextSize, ...videoNodeSizeFromNatural(media.width || 1280, media.height || 720) };
                }
                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id !== id) return node;
                        const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                        const resizedRect = { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2, width: nextSize.width, height: nextSize.height };
                        /* 上传完成后按真实比例改尺寸，若因此压到了别的节点，就在附近重新找空位 */
                        const others = prev.filter((item) => item.id !== id && !isAgentInternalNode(item)).map(nodeRect);
                        const position = others.some((rect) => rectsOverlap(resizedRect, rect, CANVAS_PLACEMENT_GAP / 2))
                            ? findFreePlacement({ center, width: nextSize.width, height: nextSize.height, obstacles: others })
                            : { x: resizedRect.x, y: resizedRect.y };
                        return { ...node, position, width: nextSize.width, height: nextSize.height, metadata };
                    }),
                );
                pendingUploadsRef.current.delete(id);
                return id;
            } catch (error) {
                setNodes((prev) => prev.map((node) => (node.id === id ? { ...node, metadata: { ...node.metadata, status: "error", uploadState: "failed", errorDetails: error instanceof Error ? error.message : "文件上传失败" } } : node)));
                throw error;
            }
        },
        [setNodes],
    );
    /* 同一轮里连续创建的文件节点（多选上传、一次拖入/粘贴多张）共用第一张的落点作为螺旋中心，依次错开排布 */
    const batchAnchorRef = useRef<Position | null>(null);
    const createFileNode = useCallback(
        (file: File, type: CanvasNodeType, position: Position, preserveSelection: boolean, openDialog: boolean) => {
            if (!batchAnchorRef.current) {
                batchAnchorRef.current = position;
                queueMicrotask(() => {
                    batchAnchorRef.current = null;
                });
            }
            const anchor = batchAnchorRef.current;
            const created = { ...createCanvasNode(type, anchor, { status: "loading", uploadState: "uploading" }), title: file.name };
            const node = { ...created, position: placeCanvasNode(created.id, created.width, created.height, anchor) };
            pendingUploadsRef.current.set(node.id, { file, type });
            setNodes((prev) => [...prev, node]);
            revealCanvasRect(nodeRect(node));
            setSelectedNodeIds((current) => (preserveSelection ? new Set([...current, node.id]) : new Set([node.id])));
            setSelectedConnectionId(null);
            if (openDialog) setDialogNodeId(node.id);
            return uploadFileNode(node.id, file, type);
        },
        [setNodes, setSelectedNodeIds, setSelectedConnectionId, setDialogNodeId, uploadFileNode, placeCanvasNode, revealCanvasRect],
    );
    const createImageFileNode = useCallback((file: File, position: Position, preserveSelection = false, openDialog = true) => createFileNode(file, CanvasNodeType.Image, position, preserveSelection, openDialog), [createFileNode]);
    const createVideoFileNode = useCallback((file: File, position: Position, preserveSelection = false, openDialog = true) => createFileNode(file, CanvasNodeType.Video, position, preserveSelection, openDialog), [createFileNode]);
    const createAudioFileNode = useCallback((file: File, position: Position, preserveSelection = false) => createFileNode(file, CanvasNodeType.Audio, position, preserveSelection, false), [createFileNode]);
    const retryFileUpload = useCallback(
        (nodeId: string) => {
            const pending = pendingUploadsRef.current.get(nodeId);
            if (pending) void uploadFileNode(nodeId, pending.file, pending.type).catch(() => undefined);
            else {
                state.uploadTargetRef.current = { nodeId };
                state.imageInputRef.current?.click();
            }
        },
        [state.uploadTargetRef, state.imageInputRef, uploadFileNode],
    );

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const created = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || "剪切板文本",
            };
            const node = { ...created, position: placeCanvasNode(created.id, created.width, created.height) };

            setNodes((prev) => [...prev, node]);
            revealCanvasRect(nodeRect(node));
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter, placeCanvasNode, revealCanvasRect],
    );

    /* keydown 不再拦截 Ctrl/Cmd+V，统一在 paste 事件里看系统剪贴板实际内容；
     * 少数浏览器不在非输入区域派发 paste 时，由 keydown 的兜底计时器粘贴内部节点。 */
    const pasteEventSeenRef = useRef(false);
    const pendingCopyMarkerRef = useRef(false);

    useEffect(() => {
        const isEditableTarget = (eventTarget: EventTarget | null) => {
            const target = eventTarget instanceof Element ? eventTarget : null;
            return eventTarget instanceof HTMLInputElement || eventTarget instanceof HTMLTextAreaElement || eventTarget instanceof HTMLSelectElement || Boolean(target?.closest("[contenteditable='true'],[data-canvas-no-zoom]"));
        };
        const handleCopy = (event: ClipboardEvent) => {
            if (isEditableTarget(event.target)) return;
            const token = getClipboardToken();
            const count = state.clipboardRef.current?.nodes.length || 0;
            if (!pendingCopyMarkerRef.current || !token || !count || !event.clipboardData) return;
            pendingCopyMarkerRef.current = false;
            event.clipboardData.setData(CANVAS_NODES_MIME, token);
            event.clipboardData.setData("text/plain", canvasClipboardMarkerText(token, count));
            event.preventDefault();
        };
        window.addEventListener("copy", handleCopy);
        return () => window.removeEventListener("copy", handleCopy);
    }, [getClipboardToken, state.clipboardRef]);

    useEffect(() => {
        const handlePaste = (event: ClipboardEvent) => {
            pasteEventSeenRef.current = true;
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true'],[data-canvas-no-zoom]")) return;
            if (!event.clipboardData) return;
            const files = clipboardFiles(event.clipboardData);
            const text = event.clipboardData.getData("text/plain") || "";
            const source = resolveCanvasPasteSource({
                fileCount: files.length,
                clipboardToken: readCanvasClipboardToken(event.clipboardData.getData(CANVAS_NODES_MIME), text),
                text,
                internalToken: getClipboardToken(),
            });
            if (source === "none") return;
            event.preventDefault();
            if (source === "nodes") {
                pasteCopiedNodes();
                return;
            }
            if (source === "foreign-nodes") {
                message.warning({ key: "canvas-paste-foreign", content: CANVAS_FOREIGN_NODES_PASTE_MESSAGE, duration: 6 });
                return;
            }
            if (source === "text") {
                if (createTextNodeFromClipboard(text)) message.success("已从剪切板添加文本");
                return;
            }
            const supported = files.filter((file) => canvasFileKind(file));
            const unsupported = files.filter((file) => !canvasFileKind(file));
            if (unsupported.length) message.warning({ key: "canvas-paste-unsupported", content: canvasUnsupportedFilesMessage(unsupported, { partial: supported.length > 0 }), duration: 6 });
            if (!supported.length) return;
            setSelectedNodeIds(new Set());
            const center = getCanvasCenter();
            void Promise.allSettled(
                supported.map((file) => {
                    const kind = canvasFileKind(file);
                    if (kind === "video") return createVideoFileNode(file, center, true, false);
                    if (kind === "audio") return createAudioFileNode(file, center, true);
                    return createImageFileNode(file, center, true, false);
                }),
            ).then((results) => {
                const failures = results.filter((result) => result.status === "rejected");
                if (failures.length) message.error(failures.length === supported.length ? "剪切板文件添加失败" : `有 ${failures.length} 个剪切板文件添加失败`);
                if (failures.length < supported.length) message.success(`已从剪切板添加 ${supported.length - failures.length} 个文件`);
            });
        };

        window.addEventListener("paste", handlePaste);
        return () => window.removeEventListener("paste", handlePaste);
    }, [createAudioFileNode, createImageFileNode, createTextNodeFromClipboard, createVideoFileNode, getCanvasCenter, getClipboardToken, message, pasteCopiedNodes, setSelectedNodeIds]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (event.defaultPrevented) return;
            if (event.key === "Escape") {
                if (document.querySelector(".ant-modal-wrap:not([style*='display: none']),.ant-popover:not(.ant-popover-hidden),[data-canvas-resource-mention-menu]")) return;
                setDialogNodeId(null);
            }
            /* Ctrl/Cmd + = / - / 0：缩放画布并拦下浏览器的整页缩放（Figma 惯例）。输入框里这几个组合没有文字含义，
               所以放在「焦点在输入框就不处理」之前；弹窗打开时交给弹窗，不动画布。 */
            const zoomKey = canvasZoomShortcut(event);
            if (zoomKey) {
                event.preventDefault();
                if (document.querySelector(".ant-modal-wrap:not([style*='display: none'])")) return;
                if (zoomKey === "in") stepZoom(1);
                else if (zoomKey === "out") stepZoom(-1);
                else resetZoom();
                return;
            }
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true'],[data-canvas-no-zoom]")) return;

            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                /* 全选 ≥2 个节点由多选工具条接管，收起单节点面板 */
                if (nodesRef.current.length >= 2) {
                    setDialogNodeId(null);
                    setToolbarNodeId(null);
                }
                return;
            }

            if (isModifierShortcut && !event.altKey && !event.shiftKey && key === "c") {
                /* 页面里有选中文字时交给浏览器复制文字；否则复制节点，并在随后的 copy 事件里把标记写进系统剪贴板 */
                if (window.getSelection()?.toString()) return;
                const copied = copySelectedNodes();
                if (!copied) return;
                pendingCopyMarkerRef.current = true;
                setTimeout(() => {
                    if (!pendingCopyMarkerRef.current) return;
                    pendingCopyMarkerRef.current = false;
                    void navigator.clipboard?.writeText(canvasClipboardMarkerText(copied.token, copied.count)).catch(() => undefined);
                }, 0);
                return;
            }

            if (isModifierShortcut && !event.altKey && !event.shiftKey && key === "v") {
                pasteEventSeenRef.current = false;
                setTimeout(() => {
                    if (!pasteEventSeenRef.current && getClipboardToken()) pasteCopiedNodes();
                }, 80);
                return;
            }

            if (!isModifierShortcut && !event.altKey && event.shiftKey && (event.code === "Digit1" || event.code === "Digit2" || event.code === "Digit0")) {
                event.preventDefault();
                if (event.code === "Digit1") fitCanvasToContent();
                else if (event.code === "Digit2") fitCanvasToSelection();
                else resetZoom();
                return;
            }

            /* Enter：选中单个节点时进入输入——文字节点进入内容编辑，其它节点聚焦生成面板的提示词框（面板没开就带焦点打开）。
               焦点在按钮/链接上时 Enter 归按钮自己，不抢。 */
            if (isPlainEnter(event) && selectedNodeIds.size === 1 && !target?.closest("button,a,[role='button'],[role='menuitem'],[role='option']")) {
                const nodeId = Array.from(selectedNodeIds)[0];
                const action = canvasEnterAction(nodesRef.current.find((node) => node.id === nodeId));
                if (action === "edit-text") {
                    event.preventDefault();
                    setEditingNodeId(nodeId);
                    setEditRequestNonce((value) => value + 1);
                    return;
                }
                if (action === "focus-prompt") {
                    event.preventDefault();
                    if (dialogNodeId === nodeId && focusNodePromptInput()) return;
                    quietPanelNodeIdRef.current = null;
                    setDialogNodeId(nodeId);
                    return;
                }
            }

            if (event.key === "Delete" || event.key === "Backspace") {
                if (selectedNodeIds.size || selectedConnectionId) event.preventDefault();
                if (selectedNodeIds.size) {
                    deleteNodes(new Set(selectedNodeIds));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (event.key === "Escape") {
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setHoveredNodeId(null);
                setToolbarNodeId(null);
                setDialogNodeId(null);
                setEditingNodeId(null);
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setEmotionNodeId(null);
                setPendingConnectionCreate(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [copySelectedNodes, deleteConnection, deleteNodes, dialogNodeId, fitCanvasToContent, fitCanvasToSelection, getClipboardToken, pasteCopiedNodes, quietPanelNodeIdRef, redoCanvas, resetZoom, selectedConnectionId, selectedNodeIds, stepZoom, undoCanvas]);
    return {
        createImageFileNode,
        createVideoFileNode,
        createAudioFileNode,
        createTextNodeFromClipboard,
        retryFileUpload,
    };
}

export type CanvasFileActions = ReturnType<typeof useCanvasFileActions>;
