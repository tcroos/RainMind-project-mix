"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { BriefcaseBusiness, ChevronRight, CircleCheck, Image as ImageIcon, ListChecks, Music2, Palette, RefreshCw, Star, Video } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { canvasNodeAccessibleLabel } from "../utils/canvas-keyboard-nav";
import { CanvasNodeType, isCanvasImageNodeType, type CanvasNodeData, type Position } from "../types";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";
import { isCanvasVideoControlPoint } from "../utils/canvas-surface-geometry";
import { shouldStartCanvasNodeResize } from "../utils/canvas-node-resize";
import { useCanvasLiveScale } from "../utils/canvas-live-scale";
import { canvasNodeDisplayName, CANVAS_NODE_TITLE_MAX_LENGTH } from "../utils/canvas-node-identity";
import { computePromptPanelPosition, promptPanelWidth, PROMPT_PANEL_MIN_WIDTH, type PromptPanelPlacement, type PromptPanelRect } from "../utils/canvas-prompt-panel-position";

/** 生成面板需要避开的屏幕层控件：底部工具栏、Agent 球、缩放控件、顶栏两侧、悬浮 Agent 对话框 */
const PROMPT_PANEL_OBSTACLE_SELECTOR = ".canvas-toolbar-dock, .canvas-agent-orb-shell, .canvas-zoom-dock, .canvas-topbar-left, .canvas-topbar-actions, .canvas-agent-popover";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
/** 选中色令牌缺失时的回落值（浅色，对所有浅色色盘 ≥3.35:1）；正式值见 global-canvas-overrides.css 的 --canvas-selection */
const CANVAS_SELECTION_FALLBACK = "#075985";

/** 世界坐标里画一条「屏幕上恒为 px 像素」的线：缩放 0.3 时 2px 描边不再缩成 0.6px */
function canvasScreenPx(px: number, scale: number) {
    const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
    return Number((px / k).toFixed(3));
}

function isInteractiveTarget(target: EventTarget | null, event?: Pick<MouseEvent, "clientY">) {
    if (!(target instanceof Element)) return false;
    const video = target.closest("video");
    if (video) {
        if (!(video as HTMLVideoElement).controls) return false;
        const rect = video.getBoundingClientRect();
        if (event && !isCanvasVideoControlPoint(rect, event.clientY)) return false;
        return true;
    }
    return Boolean(target.closest("button,input,textarea,select,audio,[data-canvas-no-drag]"));
}

export type CanvasNodeProps = {
    data: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    isNear?: boolean;
    /** roving tabindex：画布里只有一个节点是 Tab 停靠点（tabIndex=0），其余 -1，见 utils/canvas-keyboard-nav.ts */
    tabStop?: boolean;
    connectingHandleSide?: "left" | "right" | null;
    animateSize?: boolean;
    editRequestNonce?: number;
    /** F2 / 右键「重命名」：nonce 变化时进入标题编辑 */
    renameRequestNonce?: number;
    showPanel: boolean;
    showImageInfo: boolean;
    resourceLabel?: CanvasResourceReference;
    mentionReferences?: CanvasResourceReference[];
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    batchCount?: number;
    batchExpanded?: boolean;
    batchClosing?: boolean;
    batchOpening?: boolean;
    batchRecovering?: boolean;
    batchMotion?: { x: number; y: number; index: number };
    loadImage?: boolean;
    onMouseDown: (event: React.MouseEvent | React.PointerEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent | React.PointerEvent, nodeId: string, handleType: "source" | "target") => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeEnd?: (nodeId: string, width: number, height: number, position?: Position) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onPromptSuggestion?: (nodeId: string, prompt: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onGenerateImage?: (node: CanvasNodeData) => void;
    /** focus=true 表示有输入意图（双击），面板打开后聚焦提示词框；单击只选中，不抢焦点 */
    onOpenPanel?: (node: CanvasNodeData, options?: { focus?: boolean }) => void;
    onImageDimensions?: (nodeId: string, naturalWidth: number, naturalHeight: number) => void;
    onViewImage?: (node: CanvasNodeData) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
    /** 改名提交（已去空白；空名不会调用）。页面层写回 title 并标记 titleCustom，进撤销栈 */
    onRename?: (nodeId: string, title: string) => void;
};

import {
    NodeContent,
    nodeContentRenderers,
    BriefNodeContent,
    TaskNodeContent,
    BrandKitNodeContent,
    LoadingContent,
    ErrorContent,
    UnknownNodeContent,
    TextContent,
    ResourceLabelBadge,
    ImageNodeContent,
    EmptyImageContent,
    VideoNodeContent,
    AudioNodeContent,
    ImageContent,
    ImageInfoBar,
    BatchFrame,
    ResizeHandle,
    ConnectionHandleDot,
} from "./canvas-node-content";
import type { NodeContentRendererProps } from "./canvas-node-content";

/** 节点数据除 position 外都相同：拖动时只有 position 在变，内容子树不需要跟着重渲染 */
export function sameCanvasNodeIgnoringPosition(a: CanvasNodeData, b: CanvasNodeData) {
    if (a === b) return true;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof CanvasNodeData>;
    for (const key of keys) {
        if (key === "position") continue;
        if (a[key] !== b[key]) return false;
    }
    return true;
}

/** NodeContent 的 memo 比较：除 node 之外逐个 prop 引用相等，node 忽略 position（性能第 13 条：拖动只更新被拖节点的外壳） */
export function sameNodeContentProps(prev: NodeContentRendererProps, next: NodeContentRendererProps) {
    const keys = new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof NodeContentRendererProps>;
    for (const key of keys) {
        if (key === "node") continue;
        if (prev[key] !== next[key]) return false;
    }
    return sameCanvasNodeIgnoringPosition(prev.node, next.node);
}

const MemoNodeContent = React.memo(NodeContent, sameNodeContentProps);
const MemoResizeHandle = React.memo(ResizeHandle);
const MemoConnectionHandleDot = React.memo(ConnectionHandleDot);

export const CanvasNode = React.memo(function CanvasNode({
    data,
    scale: scaleProp,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isConnecting,
    isNear = false,
    tabStop = false,
    connectingHandleSide = null,
    animateSize = true,
    editRequestNonce = 0,
    renameRequestNonce = 0,
    showPanel,
    showImageInfo,
    resourceLabel,
    mentionReferences = [],
    renderPanel,
    renderNodeContent,
    batchCount = 0,
    batchExpanded = false,
    batchClosing = false,
    batchOpening = false,
    batchRecovering = false,
    batchMotion,
    loadImage = true,
    onMouseDown,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onPromptSuggestion,
    onToggleBatch,
    onSetBatchPrimary,
    onRetry,
    onGenerateImage,
    onOpenPanel,
    onImageDimensions,
    onViewImage,
    onContextMenu,
    onRename,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [hovered, setHovered] = useState(false);
    /* 未激活的节点拿到的是 LOD 档位缩放；悬停时改为订阅精确缩放，手柄/连接点尺寸才准（见 canvas-live-scale.ts） */
    const scale = useCanvasLiveScale(hovered, scaleProp);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isRenaming, setIsRenaming] = useState(false);
    const [panelMounted, setPanelMounted] = useState(false);
    const nodeRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const panelPlacementRef = useRef<PromptPanelPlacement | null>(null);
    const hasImageContent = isCanvasImageNodeType(data.type) && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content);
    const isConfig = data.type === CanvasNodeType.Config;
    const statusHidesContent = data.metadata?.status === "loading" || data.metadata?.status === "error" || data.metadata?.status === "needs_review" || data.metadata?.status === "cancelled";
    /* 非配置节点不再填实色：底色交给 .rm-node-glass 的 --rm-node-bg（纯中性玻璃），
     * 这样节点透出的是画布色盘，而不是一块固定的浅蓝白/深灰。 */
    const nodeBackground = isConfig ? theme.node.panel : undefined;
    const isGenerating = data.metadata?.status === "loading" || data.metadata?.uploadState === "uploading";
    const isBatchRoot = data.type === CanvasNodeType.Image && Boolean(data.metadata?.isBatchRoot) && batchCount > 1;
    const isBatchChild = data.type === CanvasNodeType.Image && Boolean(data.metadata?.batchRootId);
    /* 选中与悬停/关联分开画（第 15 条）：选中 = 2px 选中色实线（--canvas-selection，对所有色盘 ≥3:1）；
     * 悬停 / 与选中节点相连 = 1px 中性环（--canvas-hover-ring），一眼能分出来。两者都按屏幕像素恒定（除以缩放）。 */
    const isActive = isConnectionTarget || isSelected;
    const isSoftActive = !isActive && (isFocusRelated || isRelated) && !isBatchChild;
    /* 缩放手柄只在鼠标已经落在这个节点上、或节点被选中时才接管指针 */
    const resizeEnabled = hovered || isSelected;
    /* 状态描边从 border 迁移到 box-shadow：保留 border-2 占位不动盒模型，
     * 锚点/连线坐标因此零偏移，菲涅尔描边由伪元素单独绘制。 */
    const glassShadow = isConnectionTarget
        ? "0 0 0 2px #ffffff, 0 0 0 4px rgba(56, 189, 248, 0.5), 0 0 24px rgba(255, 255, 255, 0.7)"
        : [
              "var(--rm-node-shadow, 0 18px 38px -10px rgba(15,23,42,.14))",
              isActive ? `0 0 0 ${canvasScreenPx(2, scale)}px var(--canvas-selection, ${CANVAS_SELECTION_FALLBACK})` : "",
              isSoftActive ? `0 0 0 ${canvasScreenPx(1, scale)}px var(--canvas-hover-ring, rgba(15,23,42,.38))` : "",
          ]
              .filter(Boolean)
              .join(", ");
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const clickStartRef = useRef<{ x: number; y: number } | null>(null);
    /* 给子组件的回调保持引用稳定（读最新 data 走 ref），否则 memo 过的内容/手柄每次都会失效 */
    const dataRef = useRef(data);
    dataRef.current = data;
    const handleStopEditing = useCallback(() => setIsEditingContent(false), []);
    const handleToggleBatch = useCallback(() => onToggleBatch?.(dataRef.current.id), [onToggleBatch]);
    const handleSetBatchPrimary = useCallback(() => onSetBatchPrimary?.(dataRef.current), [onSetBatchPrimary]);
    const handleTargetConnectStart = useCallback((event: React.MouseEvent | React.PointerEvent) => onConnectStart(event, dataRef.current.id, "target"), [onConnectStart]);
    const handleSourceConnectStart = useCallback((event: React.MouseEvent | React.PointerEvent) => onConnectStart(event, dataRef.current.id, "source"), [onConnectStart]);
    const resizeRef = useRef({
        isResizing: false,
        started: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
        currentWidth: 0,
        currentHeight: 0,
        currentPosition: { x: 0, y: 0 },
    });

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!editRequestNonce || data.type !== CanvasNodeType.Text) return;
        setIsEditingContent(true);
    }, [data.type, editRequestNonce]);

    useEffect(() => {
        if (!renameRequestNonce || !onRename) return;
        setIsRenaming(true);
    }, [onRename, renameRequestNonce]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            /* 按下后要先真正拖动一小段才算缩放；单击、手抖、以及点在角上的普通操作不会改尺寸。
             * 跨过阈值时把起点挪到当前位置，尺寸从 0 开始平滑变化，不出现突然一跳。 */
            if (!resizeRef.current.started) {
                if (!shouldStartCanvasNodeResize(event.clientX - resizeRef.current.startX, event.clientY - resizeRef.current.startY)) return;
                resizeRef.current.started = true;
                resizeRef.current.startX = event.clientX;
                resizeRef.current.startY = event.clientY;
            }

            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const minWidth = 220;
            const minHeight = 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            const position = {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            };
            resizeRef.current.currentWidth = width;
            resizeRef.current.currentHeight = height;
            resizeRef.current.currentPosition = position;
            onResize(data.id, width, height, position);
        },
        [data.id, onResize, scale],
    );

    const handleResizeUp = useCallback(() => {
        if (!resizeRef.current.isResizing) return;
        const started = resizeRef.current.started;
        resizeRef.current.isResizing = false;
        resizeRef.current.started = false;
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
        /* 从未跨过阈值就不提交，避免单击也写一次持久化 */
        if (!started) return;
        onResizeEnd?.(data.id, resizeRef.current.currentWidth, resizeRef.current.currentHeight, resizeRef.current.currentPosition);
    }, [data.id, handleResizeMove, onResizeEnd]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        resizeRef.current = {
            isResizing: true,
            started: false,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (isCanvasImageNodeType(data.type) && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video,
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
            currentWidth: data.width,
            currentHeight: data.height,
            currentPosition: data.position,
        };
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };
    const handleResizeMouseDownRef = useRef(handleResizeMouseDown);
    handleResizeMouseDownRef.current = handleResizeMouseDown;
    const stableResizeMouseDown = useCallback((event: React.MouseEvent, corner: ResizeCorner) => handleResizeMouseDownRef.current(event, corner), []);

    const handleNodeDoubleClick = (event: React.MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("button,input,textarea,select,video,audio,[data-canvas-no-drag]")) return;
        if (isBatchRoot) {
            event.stopPropagation();
            onToggleBatch?.(data.id);
            return;
        }
        if (data.type === CanvasNodeType.Image && hasImageContent) {
            event.stopPropagation();
            onViewImage?.(data);
            return;
        }
        if (data.type === CanvasNodeType.Text) {
            event.stopPropagation();
            setIsEditingContent(true);
            return;
        }
        if (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Panorama || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio || data.type === CanvasNodeType.Config) {
            event.stopPropagation();
            onOpenPanel?.(data, { focus: true });
        }
    };

    const rememberNodePointer = (event: React.MouseEvent | React.PointerEvent) => {
        if (isInteractiveTarget(event.target, event)) return;
        clickStartRef.current = { x: event.clientX, y: event.clientY };
    };

    const handleNodeClick = (event: React.MouseEvent) => {
        const start = clickStartRef.current;
        clickStartRef.current = null;
        if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
        if (event.shiftKey || event.ctrlKey || event.metaKey) return;
        if (isInteractiveTarget(event.target, event)) return;
        /* 单击只选中：文字节点不再直接进入编辑（双击或选中后按 Enter 才编辑），其它节点打开生成面板但不抢焦点 */
        if (data.type === CanvasNodeType.Text) return;
        if (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Panorama || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio || data.type === CanvasNodeType.Config) {
            onOpenPanel?.(data);
        }
    };

    const applyPanelFrame = useCallback(() => {
        const nodeElement = nodeRef.current;
        const panelElement = panelRef.current;
        const surfaceElement = nodeElement?.closest<HTMLElement>("[data-canvas-surface]");
        if (!showPanel || !nodeElement || !panelElement || !surfaceElement) return;
        const nodeRect = nodeElement.getBoundingClientRect();
        const surfaceRect = surfaceElement.getBoundingClientRect();
        const toSurface = (rect: DOMRect): PromptPanelRect => ({ left: rect.left - surfaceRect.left, top: rect.top - surfaceRect.top, right: rect.right - surfaceRect.left, bottom: rect.bottom - surfaceRect.top });
        const anchor = toSurface(nodeRect);
        // 节点上方的悬浮工具栏属于节点本身：翻到上方时要整体让开它，而不是盖住它
        const hoverToolbar = document.querySelector<HTMLElement>("[data-canvas-hover-toolbar]");
        if (hoverToolbar) {
            const toolbarRect = toSurface(hoverToolbar.getBoundingClientRect());
            if (toolbarRect.right > anchor.left && toolbarRect.left < anchor.right && toolbarRect.bottom <= anchor.top + 4 && anchor.top - toolbarRect.bottom < 48) anchor.top = Math.min(anchor.top, toolbarRect.top);
        }
        const obstacles: PromptPanelRect[] = [];
        document.querySelectorAll<HTMLElement>(PROMPT_PANEL_OBSTACLE_SELECTOR).forEach((element) => {
            const rect = element.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) obstacles.push(toSurface(rect));
        });
        const style = panelElement.style;
        const width = promptPanelWidth(nodeRect.width, surfaceRect.width);
        const widthValue = `${Math.round(width)}px`;
        if (style.width !== widthValue) style.width = widthValue;
        // scrollHeight 是内容自然高度，不受上一帧 maxHeight 压缩影响，避免高度和摆放互相拉扯
        const naturalHeight = Math.max(panelElement.scrollHeight, panelElement.getBoundingClientRect().height);
        const next = computePromptPanelPosition({
            container: { width: surfaceRect.width, height: surfaceRect.height },
            anchor,
            panel: { width, height: naturalHeight },
            obstacles,
            previous: panelPlacementRef.current,
        });
        panelPlacementRef.current = next.placement;
        const maxHeightValue = `${next.maxHeight}px`;
        if (style.maxHeight !== maxHeightValue) style.maxHeight = maxHeightValue;
        const minHeightValue = `${Math.min(238, next.maxHeight)}px`;
        if (style.minHeight !== minHeightValue) style.minHeight = minHeightValue;
        if (panelElement.dataset.canvasNodePanelPlacement !== next.placement) panelElement.dataset.canvasNodePanelPlacement = next.placement;
        const transform = `translate3d(${next.left}px, ${next.top}px, 0)`;
        if (style.transform !== transform) style.transform = transform;
    }, [showPanel]);

    useLayoutEffect(() => {
        if (!showPanel) {
            panelPlacementRef.current = null;
            setPanelMounted(false);
            return;
        }
        setPanelMounted(true);
    }, [showPanel]);

    useLayoutEffect(() => {
        if (!showPanel || !panelMounted) return;
        let frame = 0;
        let running = true;
        const tick = () => {
            if (!running) return;
            applyPanelFrame();
            frame = requestAnimationFrame(tick);
        };
        applyPanelFrame();
        frame = requestAnimationFrame(tick);
        const resizeObserver = new ResizeObserver(() => applyPanelFrame());
        if (panelRef.current) resizeObserver.observe(panelRef.current);
        return () => {
            running = false;
            cancelAnimationFrame(frame);
            resizeObserver.disconnect();
        };
    }, [showPanel, panelMounted, applyPanelFrame]);

    useEffect(() => {
        return () => {
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
        };
    }, [handleResizeMove, handleResizeUp]);

    return (
        <div
            ref={nodeRef}
            data-node-id={data.id}
            tabIndex={tabStop ? 0 : -1}
            role="group"
            aria-roledescription="画布节点"
            aria-label={canvasNodeAccessibleLabel(data, isSelected)}
            className={`node-element pointer-events-auto absolute flex select-none flex-col transition-shadow duration-200 ${isSelected ? "z-50" : "z-10"}`}
            style={{
                /* 焦点环按屏幕像素恒定：CSS 里 outline 宽度/偏移乘以 1/k（见 global-canvas-overrides.css 第五批区块） */
                ["--rm-inv-k" as string]: canvasScreenPx(1, scale),
                transform: `translate(${data.position.x}px, ${data.position.y}px)`,
                width: data.width,
                height: data.height,
                transition: animateSize ? "box-shadow 200ms ease, width 320ms cubic-bezier(0.16, 1, 0.3, 1), height 320ms cubic-bezier(0.16, 1, 0.3, 1)" : "box-shadow 200ms ease",
                contain: "layout style",
            }}
            onMouseEnter={(event) => {
                /* 按着键（平移/拖动/框选中）掠过的节点不进入悬停：否则每掠过一个节点就多一次 commit */
                if (event.buttons !== 0) return;
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseMove={(event) => {
                // 松手后指针还停在节点上：补一次悬停（enter 在按键期间被跳过了）
                if (hovered || event.buttons !== 0) return;
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onClick={handleNodeClick}
            onDoubleClick={handleNodeDoubleClick}
            onContextMenu={(event) => onContextMenu(event, data.id)}
        >
            <div
                className={`rm-node-glass rm-node-fresnel relative h-full w-full overflow-visible rounded-[22px] border-2`}
                data-selected={isActive ? "true" : "false"}
                data-soft-active={isSoftActive ? "true" : "false"}
                data-generating={isGenerating ? "true" : "false"}
                style={{
                    background: nodeBackground,
                    borderColor: "transparent",
                    boxShadow: glassShadow,
                }}
                onMouseDown={(event) => {
                    rememberNodePointer(event);
                    onMouseDown(event, data.id);
                }}
                onPointerDown={(event) => {
                    rememberNodePointer(event);
                    if (event.pointerType !== "mouse") onMouseDown(event, data.id);
                }}
            >
                {/* 斜向液态丝绸光波：只在实际生成时挂载，成图后自动卸载 */}
                {isGenerating ? <span className="rm-node-silk-wave" aria-hidden="true" /> : null}
                <div
                    className={`relative z-[3] flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: nodeBackground,
                            "--batch-from-x": `${batchMotion?.x || 0}px`,
                            "--batch-from-y": `${batchMotion?.y || 0}px`,
                            "--batch-from-rotate": `${6 + (batchMotion?.index || 0) * 4}deg`,
                            animation: data.metadata?.batchRootId ? (batchClosing ? "canvas-batch-child-out 260ms cubic-bezier(.4,0,.2,1) both" : "canvas-batch-child-in 340ms cubic-bezier(.2,.85,.18,1) both") : undefined,
                            animationDelay: data.metadata?.batchRootId ? `${batchClosing ? 0 : 45 + (batchMotion?.index || 0) * 24}ms` : undefined,
                        } as React.CSSProperties
                    }
                >
                    <MemoNodeContent
                        node={data}
                        isSelected={isSelected}
                        theme={theme}
                        /* 只有图片类内容按缩放选图档；其它节点内容不随缩放提交重渲染 */
                        scale={isCanvasImageNodeType(data.type) ? scaleProp : 1}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        batchOpening={batchOpening}
                        batchRecovering={batchRecovering}
                        /* 只有配置节点用页面渲染器画内容；其它节点不接它，页面重渲染时内容 memo 不失效 */
                        renderNodeContent={isConfig ? renderNodeContent : undefined}
                        loadImage={loadImage}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onPromptSuggestion={onPromptSuggestion}
                        onStopEditing={handleStopEditing}
                        onRetry={onRetry}
                        onGenerateImage={onGenerateImage}
                        onImageDimensions={onImageDimensions}
                        onToggleBatch={handleToggleBatch}
                        onSetBatchPrimary={handleSetBatchPrimary}
                    />
                </div>

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}
                {resourceLabel ? <ResourceLabelBadge reference={resourceLabel} /> : null}
                <CanvasNodeTitle
                    name={canvasNodeDisplayName(data)}
                    editing={isRenaming}
                    selected={isSelected}
                    reserveRight={Boolean(resourceLabel)}
                    color={theme.node.text}
                    canRename={Boolean(onRename)}
                    onStartEdit={() => setIsRenaming(true)}
                    onCommit={(value) => {
                        setIsRenaming(false);
                        onRename?.(data.id, value);
                    }}
                    onCancel={() => setIsRenaming(false)}
                />

                {/* 原有的底部 48px 渐隐遮罩已移除：
                 * 它用 theme.canvas.background 做底，在渐变画布上会变成一条黑带，
                 * 而空态 UI 本就居中、底部没有需要提对比的文字。 */}

                <MemoResizeHandle corner="top-left" onMouseDown={stableResizeMouseDown} scale={scale} enabled={resizeEnabled} />
                <MemoResizeHandle corner="top-right" onMouseDown={stableResizeMouseDown} scale={scale} enabled={resizeEnabled} />
                <MemoResizeHandle corner="bottom-left" onMouseDown={stableResizeMouseDown} scale={scale} enabled={resizeEnabled} />
                <MemoResizeHandle corner="bottom-right" onMouseDown={stableResizeMouseDown} scale={scale} enabled={resizeEnabled} />
            </div>

            <MemoConnectionHandleDot
                side="left"
                scale={scale}
                visible={connectingHandleSide !== "left" && (hovered || isNear || isSelected || isConnecting || isConnectionTarget)}
                highlight={isConnectionTarget}
                onConnectStart={handleTargetConnectStart}
            />
            <MemoConnectionHandleDot
                side="right"
                scale={scale}
                visible={connectingHandleSide !== "right" && data.type !== CanvasNodeType.Config && (hovered || isNear || isSelected || isConnecting)}
                onConnectStart={handleSourceConnectStart}
            />

            {showPanel && renderPanel && panelMounted
                ? createPortal(
                      <div
                          ref={panelRef}
                          data-canvas-no-drag
                          data-canvas-node-panel
                          data-canvas-node-panel-placement="bottom"
                          onClick={(event) => event.stopPropagation()}
                          onDoubleClick={(event) => event.stopPropagation()}
                          onContextMenu={(event) => event.stopPropagation()}
                          className="canvas-node-prompt-panel-frame pointer-events-auto absolute left-0 top-0 z-[40] flex max-w-[calc(100vw-2rem)] flex-col overflow-y-auto overscroll-contain rounded-[20px] will-change-transform"
                          style={{
                              /* 初始值；实际宽度/高度上限/位置由 applyPanelFrame 按视口逐帧收敛（见 utils/canvas-prompt-panel-position.ts） */
                              width: `${PROMPT_PANEL_MIN_WIDTH}px`,
                              minHeight: "238px",
                              maxHeight: "calc(100% - 2rem)",
                              maxWidth: "calc(100% - 2rem)",
                          }}
                      >
                          {renderPanel(data)}
                      </div>,
                      nodeRef.current!.closest<HTMLElement>("[data-canvas-surface]")!,
                  )
                : null}
        </div>
    );
});

/**
 * 节点常驻标题（第六批 C1）：节点左上角上方的一行纯文字（无底色、无边框），与右上角「@图片1」参考胶囊明显区分。
 * - 单击/拖动标题 = 点在节点上（事件冒泡给节点外壳：选中、拖动）；双击标题文字进入改名（双击图片本体仍是「图片详情」）。
 * - 编辑：Enter / 失焦提交，Esc 放弃；按键不冒泡到画布（Delete、Ctrl+Z、Esc 不作用于节点）。
 * - 尺寸在世界坐标里（和参考角标一样随缩放），占用高度不超过 NODE_LABEL_WORLD_EXTENT，悬停工具条的避让照旧成立。
 */
function CanvasNodeTitle({
    name,
    editing,
    selected,
    reserveRight,
    color,
    canRename,
    onStartEdit,
    onCommit,
    onCancel,
}: {
    name: string;
    editing: boolean;
    selected: boolean;
    reserveRight: boolean;
    color: string;
    canRename: boolean;
    onStartEdit: () => void;
    onCommit: (value: string) => void;
    onCancel: () => void;
}) {
    const inputRef = useRef<HTMLInputElement>(null);
    const doneRef = useRef(false);
    useLayoutEffect(() => {
        if (!editing) return;
        doneRef.current = false;
        const input = inputRef.current;
        input?.focus({ preventScroll: true });
        input?.select();
    }, [editing]);
    const finish = (commit: boolean) => {
        if (doneRef.current) return;
        doneRef.current = true;
        const value = inputRef.current?.value.trim() || "";
        if (commit && value && value !== name) onCommit(value);
        else onCancel();
    };
    const boxStyle: React.CSSProperties = {
        maxWidth: reserveRight ? "calc(100% - 84px)" : "100%",
        color,
        fontSize: 12,
        lineHeight: "18px",
    };
    if (editing) {
        return (
            <input
                ref={inputRef}
                data-canvas-no-drag
                data-canvas-node-title-input
                aria-label="节点名称"
                defaultValue={name}
                maxLength={CANVAS_NODE_TITLE_MAX_LENGTH}
                className="pointer-events-auto absolute left-1 top-0 z-[81] h-[22px] min-w-[120px] -translate-y-[calc(100%+4px)] rounded-md border px-1.5 font-medium outline-none"
                style={{ ...boxStyle, width: 220, background: "var(--rm-node-bg, #fff)", borderColor: "var(--canvas-selection, #075985)" }}
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                        event.preventDefault();
                        finish(true);
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        finish(false);
                    }
                }}
                onBlur={() => finish(true)}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
            />
        );
    }
    return (
        <span
            data-canvas-node-title
            title={canRename ? `${name}（双击或按 F2 重命名）` : name}
            className={`pointer-events-auto absolute left-1 top-0 z-[81] block -translate-y-[calc(100%+6px)] cursor-default select-none truncate whitespace-nowrap ${selected ? "font-semibold" : "font-medium opacity-80"}`}
            style={boxStyle}
            /* 按下/拖动冒泡给节点外壳：和点在节点上一样选中、拖动 */
            onDoubleClick={(event) => {
                if (!canRename) return;
                event.stopPropagation();
                event.preventDefault();
                onStartEdit();
            }}
        >
            {name}
        </span>
    );
}
