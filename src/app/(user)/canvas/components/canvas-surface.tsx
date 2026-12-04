"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, DragEvent as ReactDragEvent, FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, MutableRefObject, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from "react";

import { Plus, Scissors } from "lucide-react";

import { canvasThemes, type CanvasBackgroundMode, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNode, type CanvasNodeProps } from "./canvas-node";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position, type ViewportTransform } from "../types";
import { edgePath, expandCanvasDragNodeIds, findConnectionTarget, isBlockedConnectionDrop, isCanvasVideoControlPoint, isPointOnFrameEdge, nodeAnchor, previewPath, samePosition, selectNodesInBounds, worldFromScreen } from "../utils/canvas-surface-geometry";
import { buildCanvasSpatialIndex, canvasNodeBounds, canvasNodesBounds, type CanvasBounds } from "../utils/canvas-spatial-index";
import { groupMemberIds, commonGroupId, expandGroupSelection, groupFrameBounds, GROUP_NAME_MAX_LENGTH } from "../utils/canvas-node-group";
import { CANVAS_FOLLOW_INSETS, centerRectViewport, followRectViewport, interpolateViewport, searchCanvasNodes, stepSearchIndex, type CanvasSafeInsets } from "../utils/canvas-node-identity";
import { CanvasSearchBar } from "./canvas-search-bar";
import { groupLabelScreenAnchor, toolbarScreenAnchor } from "../utils/canvas-toolbar-position";
import { CanvasSelectionToolbar, type CanvasSelectionActions } from "./canvas-selection-toolbar";
import { canvasMediaLoadBudget, selectCanvasMediaLoadIds } from "../utils/canvas-media-load-budget";
import { canvasKeyboardOrder, canvasNudgeDelta, canvasTabStep, tabbableOutside, tabbableWithin, type CanvasTabStep } from "../utils/canvas-keyboard-nav";
import { revealRectViewport } from "../utils/canvas-node-placement";
import { CANVAS_WHEEL_GESTURE_GAP_MS, clampCanvasZoom, resolveCanvasWheelIntent, type CanvasWheelDevice } from "../utils/canvas-zoom";
import { canvasActiveNodeId, canvasRelatedHighlight, useCanvasHoveredNodeId, type CanvasHoverStore } from "../utils/canvas-hover-store";
import type { CanvasResourceReference, CanvasResourceReferenceIndex } from "../utils/canvas-resource-references";
import { CanvasLiveScaleContext, canvasNodeLodScale } from "../utils/canvas-live-scale";
import { createCanvasValueStore } from "../utils/canvas-hover-store";

type CanvasPointerEvent = ReactMouseEvent | ReactPointerEvent;
type CanvasNodeUpdate = { id: string; position?: Position; width?: number; height?: number };
type CanvasNodeTransform = { position: Position; width: number; height: number };
export type CanvasInteractionMode = "pan" | "select";
type ConnectionDraft = { nodeId: string; handleType: "source" | "target"; world: Position; targetNodeId: string | null; pointerId: number | null };
type BatchConnectionDraft = { pointerId: number; start: Position; current: Position; sourceIds: string[]; targetNodeId: string | null };
type BoxSelection = { start: Position; current: Position; nodeIds: Set<string> };
type GroupFrame = { groupId: string; label: string; memberIds: string[]; bounds: CanvasBounds };
type ScreenAnchorData = { frames: GroupFrame[]; toolbarBounds: CanvasBounds | null; toolbarGap: number; surfaceSize: { width: number; height: number } };
type Interaction =
    | { kind: "pan"; pointerId: number | null; start: Position; viewport: ViewportTransform; moved: boolean; fromNode?: boolean }
    | { kind: "drag"; pointerId: number | null; start: Position; nodeIds: string[]; positions: Map<string, Position>; moved: boolean }
    | { kind: "box"; pointerId: number; start: Position; current: Position; initialNodeIds: Set<string>; moved: boolean };
type PinchState = { startDistance: number; startZoom: number; world: Position };
/** 一帧内累计的 wheel 输入：缩放按乘积累计，平移按位移累计（第 14 条：触控板双指平移、捏合缩放） */
type WheelFrame = { clientX: number; clientY: number; zoomFactor: number; panX: number; panY: number };

const CANVAS_EDGE_LOD_THRESHOLD = 512;
const EDGE_FLOW_WIDTH = 3;
const EDGE_FLOW_LAYERS = [
    { dash: "36 64", opacity: 0.15 },
    { dash: "0 6 30 64", opacity: 0.17647058823529413 },
    { dash: "0 12 24 64", opacity: 0.21428571428571427 },
    { dash: "0 18 18 64", opacity: 0.2727272727272727 },
    { dash: "0 24 12 64", opacity: 0.37499999999999994 },
    { dash: "0 30 6 64", opacity: 0.6 },
] as const;
const EDGE_ACTIVE_COLOR = "#ffffff";
const MULTI_SELECTION_PADDING_PX = 28;
/** 组框/选区虚线框边框线的命中半宽（屏幕像素），框内空白不算命中 */
const FRAME_EDGE_HIT_PX = 8;
const CANVAS_NODE_OVERSCAN_PX = 900;
const CANVAS_IMAGE_OVERSCAN_PX = 420;
/** 滚轮/触控板缩放：最后一个 wheel 事件之后静止这么久才提交 viewport（一次手势只提交一次） */
export const CANVAS_WHEEL_COMMIT_DELAY_MS = 140;

/**
 * 滚轮提交的防抖判定：定时器到点时，如果距最后一个 wheel 事件还不够 delay（主线程忙导致定时器和 wheel
 * 交错触发），返回还需要再等多久；返回 0 表示手势已经结束，可以提交。
 */
export function canvasWheelCommitRemaining(now: number, lastWheelAt: number, delay = CANVAS_WHEEL_COMMIT_DELAY_MS) {
    const idle = now - lastWheelAt;
    return idle >= delay ? 0 : Math.max(1, Math.ceil(delay - idle));
}

/** 定时器比预定晚到这么多，说明主线程刚被长任务占住，队列里可能还压着没派发的 wheel 事件 */
const CANVAS_WHEEL_LATE_SLACK_MS = 60;
const CANVAS_WHEEL_LATE_RETRY_MS = 32;
const CANVAS_WHEEL_MAX_LATE_RETRIES = 3;

/**
 * 滚轮手势结束判定：
 * - 距最后一个 wheel 不足 delay → 继续等；
 * - 定时器本身严重迟到（主线程忙）→ 先让出一小段，给排队的 wheel 输入一个机会，最多让 3 次，避免一直不提交；
 * - 否则提交。
 */
export function canvasWheelCommitDecision(input: { now: number; lastWheelAt: number; firedLateBy: number; lateRetries: number; delay?: number }) {
    const remaining = canvasWheelCommitRemaining(input.now, input.lastWheelAt, input.delay);
    if (remaining > 0) return { commit: false, wait: remaining, lateRetries: input.lateRetries };
    if (input.firedLateBy > CANVAS_WHEEL_LATE_SLACK_MS && input.lateRetries < CANVAS_WHEEL_MAX_LATE_RETRIES) return { commit: false, wait: CANVAS_WHEEL_LATE_RETRY_MS, lateRetries: input.lateRetries + 1 };
    return { commit: true, wait: 0, lateRetries: 0 };
}

type CanvasSurfaceProps = {
    containerRef?: RefObject<HTMLDivElement | null>;
    nodes: CanvasNodeData[];
    hiddenNodeIds?: ReadonlySet<string>;
    connections: CanvasConnection[];
    viewport: ViewportTransform;
    backgroundMode: CanvasBackgroundMode;
    interactionMode: CanvasInteractionMode;
    minimapOpen: boolean;
    selectedNodeIds: Set<string>;
    selectedConnectionId: string | null;
    /** 悬停节点 store：关联高亮/资源角标在画布内部按它派生，悬停不再触发整页重渲染 */
    hoverStore?: CanvasHoverStore | null;
    /** 资源引用索引 + 当前打开面板的节点：生成「图1/视频1」角标（悬停节点优先级低于打开的面板） */
    resourceReferenceIndex?: CanvasResourceReferenceIndex | null;
    resourceContextNodeId?: string | null;
    renderNode: (node: CanvasNodeData) => ReactNode;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    nodeProps: Omit<
        CanvasNodeProps,
        | "data"
        | "scale"
        | "isSelected"
        | "isRelated"
        | "isFocusRelated"
        | "isConnectionTarget"
        | "isConnecting"
        | "isNear"
        | "connectingHandleSide"
        | "editRequestNonce"
        | "renameRequestNonce"
        | "showPanel"
        | "showImageInfo"
        | "resourceLabel"
        | "mentionReferences"
        | "batchCount"
        | "batchExpanded"
        | "batchClosing"
        | "batchOpening"
        | "batchRecovering"
        | "batchMotion"
        | "loadImage"
        | "renderPanel"
        | "renderNodeContent"
        | "onMouseDown"
        | "onConnectStart"
        | "onResize"
        | "onContextMenu"
    >;
    getNodeViewProps: (
        node: CanvasNodeData,
    ) => Pick<CanvasNodeProps, "editRequestNonce" | "renameRequestNonce" | "showPanel" | "showImageInfo" | "resourceLabel" | "mentionReferences" | "batchCount" | "batchExpanded" | "batchClosing" | "batchOpening" | "batchRecovering" | "batchMotion">;
    onNodesCommit: (updates: CanvasNodeUpdate[]) => void;
    onGroupNodes: (nodeIds: string[]) => void;
    onUngroupNodes: (nodeIds: string[]) => void;
    /** 双击组标题改名（D3）；空名 = 恢复默认「组 N」 */
    onRenameGroup?: (groupId: string, name: string) => void;
    /** 链式生成 / 连线新建后让视口平滑跟到这些节点（C4）；nonce 变化即触发一次 */
    followNodeRequest?: { nodeIds: string[]; nonce: number } | null;
    /** 编组显示名：groupId -> 组 N（或用户改的名），由页面层按创建顺序生成 */
    groupLabels?: ReadonlyMap<string, string>;
    /** 多选悬浮工具栏的其余操作 */
    selectionActions: CanvasSelectionActions;
    onSelectionChange: (nodeIds: Set<string>, connectionId: string | null) => void;
    onViewportCommit: (viewport: ViewportTransform) => void;
    onConnect: (connection: { source: string; target: string }) => void;
    onConnectBatch: (sourceIds: string[], targetId: string) => void;
    onConnectStart?: () => void;
    onConnectionCreate: (connection: { nodeId: string; handleType: "source" | "target"; position: Position; sourceNodeIds?: string[] }) => void;
    onPaneClick: () => void;
    onPaneDoubleClick: (position: Position) => void;
    onPaneContextMenu: (event: MouseEvent | ReactMouseEvent) => void;
    onNodeContextMenu: (event: ReactMouseEvent, nodeId: string) => void;
    onEdgeContextMenu: (event: ReactMouseEvent, connectionId: string) => void;
    onEdgeCut: (connectionId: string) => void;
    onDrop: (event: ReactDragEvent<Element>) => void;
    onSizeChange?: (size: { width: number; height: number }) => void;
    onDragStateChange?: (dragging: boolean) => void;
    onViewportInteractionChange?: (interacting: boolean) => void;
    overlay?: ReactNode;
    pendingConnectionCreate?: { connection: { nodeId: string; handleType: "source" | "target" }; position: Position; sourceNodeIds?: string[] } | null;
};

function isPointerControlTarget(target: EventTarget | null, event?: Pick<MouseEvent, "clientY">) {
    if (!(target instanceof Element)) return false;
    const video = target.closest("video");
    if (video) {
        if (!(video as HTMLVideoElement).controls) return false;
        const rect = video.getBoundingClientRect();
        if (event && !isCanvasVideoControlPoint(rect, event.clientY)) return false;
        return true;
    }
    return Boolean(target.closest("button,input,textarea,select,audio,[data-canvas-no-drag],[data-canvas-minimap],[data-connection-create-menu],[data-canvas-node-create-menu]"));
}

function isWheelControlTarget(target: EventTarget | null, event?: Pick<MouseEvent, "clientY">) {
    return target instanceof Element && (Boolean(target.closest("[data-canvas-no-zoom]")) || isPointerControlTarget(target, event));
}

function isEditableKeyboardTarget(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.closest("button,input,textarea,select,[contenteditable='true'],[role='textbox']"));
}

function sameViewport(a: ViewportTransform, b: ViewportTransform) {
    return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.k - b.k) < 0.0001;
}

/**
 * 引用恒定、调用时转到最新实现的回调。页面层传进来的 onSelectionChange / onNodesCommit 等是内联函数，
 * 每次页面渲染都换引用；直接下传会让所有 memo 过的 CanvasNode 一起失效（拖动开始/结束、悬停、选中时整屏节点重渲染）。
 * 只用于事件回调（不在渲染期调用）。
 */
function useStableCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
    const ref = useRef(callback);
    useLayoutEffect(() => {
        ref.current = callback;
    });
    return useCallback((...args: Args) => ref.current(...args), []);
}

export function reconcilePendingViewport(previousProp: ViewportTransform, incoming: ViewportTransform, pending: ViewportTransform[]) {
    if (!pending.length) return { pending: [], acceptIncoming: true };
    const matchingCommitIndex = pending.findIndex((value) => sameViewport(value, incoming));
    if (matchingCommitIndex >= 0) return { pending: matchingCommitIndex === pending.length - 1 ? [] : pending.slice(matchingCommitIndex + 1), acceptIncoming: matchingCommitIndex === pending.length - 1 };
    if (sameViewport(previousProp, incoming)) return { pending, acceptIncoming: false };
    return { pending: [], acceptIncoming: true };
}

export function CanvasSurface({
    containerRef,
    nodes,
    hiddenNodeIds = EMPTY_NODE_IDS,
    connections,
    viewport,
    backgroundMode,
    interactionMode,
    minimapOpen,
    selectedNodeIds,
    selectedConnectionId,
    hoverStore,
    resourceReferenceIndex,
    resourceContextNodeId = null,
    renderNode,
    renderPanel,
    nodeProps,
    getNodeViewProps,
    onNodesCommit,
    onGroupNodes,
    onUngroupNodes,
    onRenameGroup,
    followNodeRequest = null,
    groupLabels,
    selectionActions,
    onSelectionChange,
    onViewportCommit,
    onConnect,
    onConnectBatch,
    onConnectStart,
    onConnectionCreate,
    onPaneClick,
    onPaneDoubleClick,
    onPaneContextMenu,
    onNodeContextMenu,
    onEdgeContextMenu,
    onEdgeCut,
    onDrop,
    onSizeChange,
    onDragStateChange,
    onViewportInteractionChange,
    overlay,
    pendingConnectionCreate,
}: CanvasSurfaceProps) {
    const themeName = useThemeStore((state) => state.theme);
    const theme = canvasThemes[themeName];
    const edgeFlowWidth = EDGE_FLOW_WIDTH;
    const edgeFlowOpacity = themeName === "light" ? 0.55 : 1;
    /* 悬停只在画布内部派生：关联节点/连线高亮 + 资源角标（性能第 13 条） */
    const hoveredNodeId = useCanvasHoveredNodeId(hoverStore);
    const activeNodeId = canvasActiveNodeId(hoveredNodeId, selectedNodeIds);
    const relatedHighlight = useMemo(() => canvasRelatedHighlight(activeNodeId, connections), [activeNodeId, connections]);
    const relatedNodeIds = relatedHighlight.nodeIds;
    const relatedConnectionIds = relatedHighlight.connectionIds;
    const resourceLabelContextNodeId = resourceContextNodeId || activeNodeId;
    const resourceReferenceByNodeId = useMemo(
        () => (resourceReferenceIndex ? new Map(resourceReferenceIndex.all(resourceLabelContextNodeId).map((reference) => [reference.nodeId, reference])) : EMPTY_RESOURCE_LABELS),
        [resourceLabelContextNodeId, resourceReferenceIndex],
    );
    const surfaceRef = useRef<HTMLDivElement>(null);
    const backgroundLayerRef = useRef<HTMLDivElement>(null);
    const worldLayerRef = useRef<HTMLDivElement>(null);
    const connectionPointerRef = useRef<{ x: number; y: number } | null>(null);
    const nodesRef = useRef(nodes);
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const multiSelectionBoundsRef = useRef<CanvasBounds | null>(null);
    /** 选区虚线框当前是否画出来了：只有看得见的边框才允许按住拖动整块 */
    const selectionDashedFrameVisibleRef = useRef(false);
    const selectedConnectionIdRef = useRef(selectedConnectionId);
    const interactionRef = useRef<Interaction | null>(null);
    const connectionRef = useRef<ConnectionDraft | null>(null);
    const touchPointersRef = useRef(new Map<number, Position>());
    const pinchRef = useRef<PinchState | null>(null);
    const localTransformsRef = useRef<Record<string, CanvasNodeTransform>>({});
    const resizingNodeIdRef = useRef<string | null>(null);
    const displayViewportRef = useRef(viewport);
    const viewportDirtyRef = useRef(false);
    const previousViewportPropRef = useRef(viewport);
    const animationFrameRef = useRef<number | null>(null);
    const frameActionsRef = useRef(new Map<string, () => void>());
    const wheelFrameRef = useRef<WheelFrame | null>(null);
    const wheelCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingViewportCommitRef = useRef<ViewportTransform[]>([]);
    const boxSelectionRef = useRef<BoxSelection | null>(null);
    const temporaryPanRef = useRef(false);
    const [localTransforms, setLocalTransforms] = useState<Record<string, CanvasNodeTransform>>({});
    const [displayViewport, setDisplayViewport] = useState(viewport);
    /* 已提交的精确缩放，给悬停中的节点订阅；其余节点只拿 LOD 档位（canvasNodeLodScale） */
    const [liveScaleStore] = useState(() => createCanvasValueStore(viewport.k));
    useLayoutEffect(() => {
        liveScaleStore.set(displayViewport.k);
    }, [displayViewport.k, liveScaleStore]);
    const [connection, setConnection] = useState<ConnectionDraft | null>(null);
    const [boxSelection, setBoxSelection] = useState<BoxSelection | null>(null);
    /**
     * 悬浮工具栏的激活开关。只有「鼠标框选松手」和「点击组框顶部菜单 / 在组框内按下」会打开；
     * 点击单个节点、点空白、切换连线都不会打开 —— 避免点一下组内节点就弹出整组工具栏。
     */
    const [toolbarActive, setToolbarActive] = useState(false);
    /** 供 pointerdown 命中组框使用，每次渲染同步当前组框的世界坐标范围 */
    const groupFrameHitRef = useRef<{ groupId: string; memberIds: string[]; bounds: CanvasBounds }[]>([]);
    /* 屏幕层的组名/工具栏：位置直接写 DOM，和 world 层的 transform 同一帧更新。
     * displayViewport 这个 state 只在滚轮停下或拖拽松手时 commit，靠它定位会慢一拍。 */
    const groupLabelElsRef = useRef(new Map<string, HTMLElement>());
    /** 正在内联改名的组（双击组标题进入，D3） */
    const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
    const groupLabelPressRef = useRef<{ groupId: string; at: number; x: number; y: number } | null>(null);
    const toolbarAnchorElRef = useRef<HTMLDivElement | null>(null);
    const screenAnchorDataRef = useRef<ScreenAnchorData>({ frames: [], toolbarBounds: null, toolbarGap: 12, surfaceSize: { width: 1280, height: 760 } });
    const [temporaryPan, setTemporaryPan] = useState(false);
    /** 拖动平移时自动浮出的小地图。与页面上的手动开关（minimapOpen）取并集：
     *  手动开的常驻，自动开的只要出现「拖动以外的操作」就收回。 */
    const [panMinimap, setPanMinimap] = useState(false);
    /** 小地图注册进来的逐帧回调：平移时直接搬橙色视口框，不等 setState */
    const minimapSyncRef = useRef<((viewport: ViewportTransform) => void) | null>(null);
    const [surfaceInteracting, setSurfaceInteractingState] = useState(false);
    /* 交互标记只在真正切换时 setState：每个 wheel / pointerdown 都 set 一次会让整张画布反复重渲染 */
    const surfaceInteractingRef = useRef(false);
    const setSurfaceInteracting = useCallback((value: boolean) => {
        if (surfaceInteractingRef.current === value) return;
        surfaceInteractingRef.current = value;
        setSurfaceInteractingState(value);
    }, []);
    /** 平移手势（中键 / 空格 / 小手模式）期间切抓手光标：直接写 DOM，不触发整张画布重渲染 */
    const setPanCursor = useCallback((active: boolean) => {
        const element = surfaceRef.current;
        if (!element) return;
        if (active) element.dataset.canvasPanning = "true";
        else delete element.dataset.canvasPanning;
    }, []);
    const lastWheelAtRef = useRef(0);
    /** 同一次滚动手势里沿用的设备判定（鼠标滚轮 / 触控板），见 utils/canvas-zoom.ts detectCanvasWheelDevice */
    const wheelDeviceRef = useRef<CanvasWheelDevice | null>(null);
    const [hoveredConnectionId, setHoveredConnectionId] = useState<string | null>(null);
    const [edgeCut, setEdgeCut] = useState<{ connectionId: string; left: number; top: number } | null>(null);
    const [batchConnection, setBatchConnection] = useState<BatchConnectionDraft | null>(null);
    const [batchHandleHidden, setBatchHandleHidden] = useState(false);
    const batchConnectionRef = useRef<BatchConnectionDraft | null>(null);
    const batchConnectionPointerRef = useRef<Position | null>(null);

    useEffect(() => {
        setBatchHandleHidden(false);
    }, [selectedNodeIds]);
    const [batchHandleOffset, setBatchHandleOffset] = useState({ x: 0, y: 0 });
    const [nearNodeId, setNearNodeId] = useState<string | null>(null);
    const [surfaceSize, setSurfaceSize] = useState({ width: 1280, height: 760 });
    const setSurfaceRef = useCallback(
        (element: HTMLDivElement | null) => {
            surfaceRef.current = element;
            if (containerRef) containerRef.current = element;
        },
        [containerRef],
    );

    nodesRef.current = nodes;
    selectedNodeIdsRef.current = selectedNodeIds;
    selectedConnectionIdRef.current = selectedConnectionId;

    const displayNodesRef = useRef(nodes);
    displayNodesRef.current = nodes;
    const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const getDisplayNode = useCallback(
        (nodeId: string) => {
            const node = nodesById.get(nodeId);
            const transform = localTransforms[nodeId];
            return node && transform ? { ...node, ...transform } : node;
        },
        [localTransforms, nodesById],
    );
    const visibleNodes = useMemo(() => nodes.filter((node) => !hiddenNodeIds.has(node.id)), [hiddenNodeIds, nodes]);
    const connectedNodeIds = useMemo(() => {
        const ids = new Set<string>();
        connections.forEach((item) => {
            ids.add(item.fromNodeId);
            ids.add(item.toNodeId);
        });
        return ids;
    }, [connections]);
    const nodeSpatialIndex = useMemo(() => buildCanvasSpatialIndex(visibleNodes, (node) => canvasNodeBounds(node)), [visibleNodes]);
    const nodeSpatialIndexRef = useRef(nodeSpatialIndex);
    nodeSpatialIndexRef.current = nodeSpatialIndex;
    const lastFrameNodeIdsRef = useRef<Set<string>>(new Set());
    const viewBounds = useMemo(() => {
        const paddingX = CANVAS_NODE_OVERSCAN_PX / Math.max(displayViewport.k, 0.01);
        const paddingY = CANVAS_NODE_OVERSCAN_PX / Math.max(displayViewport.k, 0.01);
        return {
            left: -displayViewport.x / displayViewport.k - paddingX,
            top: -displayViewport.y / displayViewport.k - paddingY,
            right: (surfaceSize.width - displayViewport.x) / displayViewport.k + paddingX,
            bottom: (surfaceSize.height - displayViewport.y) / displayViewport.k + paddingY,
        };
    }, [displayViewport, surfaceSize.height, surfaceSize.width]);
    const imageViewBounds = useMemo(() => {
        const paddingX = CANVAS_IMAGE_OVERSCAN_PX / Math.max(displayViewport.k, 0.01);
        const paddingY = CANVAS_IMAGE_OVERSCAN_PX / Math.max(displayViewport.k, 0.01);
        return {
            left: -displayViewport.x / displayViewport.k - paddingX,
            top: -displayViewport.y / displayViewport.k - paddingY,
            right: (surfaceSize.width - displayViewport.x) / displayViewport.k + paddingX,
            bottom: (surfaceSize.height - displayViewport.y) / displayViewport.k + paddingY,
        };
    }, [displayViewport, surfaceSize.height, surfaceSize.width]);
    const forcedImageNodeIds = useMemo(() => {
        const ids = new Set(selectedNodeIds);
        nodes.forEach((node) => {
            if (getNodeViewProps(node).showPanel) ids.add(node.id);
        });
        if (connection?.nodeId) ids.add(connection.nodeId);
        if (connection?.targetNodeId) ids.add(connection.targetNodeId);
        return ids;
    }, [connection?.nodeId, connection?.targetNodeId, getNodeViewProps, nodes, selectedNodeIds]);
    const renderedNodes = useMemo(() => {
        const indexed = nodeSpatialIndex.query(viewBounds);
        const indexedIds = new Set(indexed.map((node) => node.id));
        forcedImageNodeIds.forEach((id) => {
            const node = nodesById.get(id);
            if (node && !indexedIds.has(id) && !hiddenNodeIds.has(id)) indexed.push(node);
        });
        const rawCurrentIds = new Set(indexed.map((node) => node.id));
        if (surfaceInteracting) {
            lastFrameNodeIdsRef.current.forEach((id) => {
                if (rawCurrentIds.has(id)) return;
                const node = nodesById.get(id);
                if (node && !hiddenNodeIds.has(id)) indexed.push(node);
            });
        }
        lastFrameNodeIdsRef.current = rawCurrentIds;
        return indexed.map((node) => getDisplayNode(node.id) || node);
    }, [forcedImageNodeIds, getDisplayNode, hiddenNodeIds, nodeSpatialIndex, nodesById, surfaceInteracting, viewBounds]);
    const renderedNodeIds = useMemo(() => new Set(renderedNodes.map((node) => node.id)), [renderedNodes]);
    const mediaLoadIds = useMemo(() => {
        const budget = canvasMediaLoadBudget(displayViewport.k);
        if (budget <= 0) return new Set<string>();
        const centerX = (imageViewBounds.left + imageViewBounds.right) / 2;
        const centerY = (imageViewBounds.top + imageViewBounds.bottom) / 2;
        const candidates = renderedNodes
            .filter((node) => node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video)
            .filter((node) => {
                if (forcedImageNodeIds.has(node.id)) return true;
                const bounds = canvasNodeBounds(node);
                return bounds.left <= imageViewBounds.right && bounds.right >= imageViewBounds.left && bounds.top <= imageViewBounds.bottom && bounds.bottom >= imageViewBounds.top;
            })
            .map((node) => {
                const bounds = canvasNodeBounds(node);
                return {
                    id: node.id,
                    forced: forcedImageNodeIds.has(node.id),
                    distance: Math.hypot((bounds.left + bounds.right) / 2 - centerX, (bounds.top + bounds.bottom) / 2 - centerY),
                };
            });
        return selectCanvasMediaLoadIds(displayViewport.k, candidates);
    }, [displayViewport.k, forcedImageNodeIds, imageViewBounds, renderedNodes]);
    // Below 44% the generic media budget can skip videos that are still visible.
    // Load every rendered video in that range so their first frame remains visible.
    const lowZoomVideoLoadIds = useMemo(() => {
        if (displayViewport.k >= 0.44) return new Set<string>();
        return new Set(renderedNodes.filter((node) => node.type === CanvasNodeType.Video).map((node) => node.id));
    }, [displayViewport.k, renderedNodes]);
    const denseEdgeLod = connections.length > CANVAS_EDGE_LOD_THRESHOLD;
    const flowConnections = useMemo(() => {
        if (denseEdgeLod) {
            return connections.filter((item) => renderedNodeIds.has(item.fromNodeId) && renderedNodeIds.has(item.toNodeId));
        }
        return connections.filter((item) => {
            const from = nodesById.get(item.fromNodeId);
            const to = nodesById.get(item.toNodeId);
            if (!from || !to || hiddenNodeIds.has(from.id) || hiddenNodeIds.has(to.id)) return false;
            const start = nodeAnchor(from, "source");
            const end = nodeAnchor(to, "target");
            return Math.min(start.x, end.x) < viewBounds.right && Math.max(start.x, end.x) > viewBounds.left && Math.min(start.y, end.y) < viewBounds.bottom && Math.max(start.y, end.y) > viewBounds.top;
        });
    }, [connections, denseEdgeLod, hiddenNodeIds, nodesById, renderedNodeIds, viewBounds]);
    const connectionPaths = useMemo(() => {
        const paths = new Map<string, string>();
        flowConnections.forEach((item) => {
            const from = getDisplayNode(item.fromNodeId);
            const to = getDisplayNode(item.toNodeId);
            if (!from || !to) return;
            paths.set(item.id, edgePath(from, to));
        });
        return paths;
    }, [flowConnections, getDisplayNode]);
    const aggregateIdleConnectionPath = useMemo(() => {
        return flowConnections
            .filter((item) => item.id !== selectedConnectionId && item.id !== hoveredConnectionId)
            .map((item) => connectionPaths.get(item.id))
            .filter((path): path is string => Boolean(path))
            .join(" ");
    }, [connectionPaths, flowConnections, hoveredConnectionId, selectedConnectionId]);

    useEffect(() => {
        const finish = () => {
            /* 滚轮手势还没结束（定时器未到）时不要被一次 pointerup 提前收尾 */
            if (wheelCommitTimerRef.current) return;
            setSurfaceInteracting(false);
        };
        window.addEventListener("pointerup", finish, true);
        window.addEventListener("pointercancel", finish, true);
        window.addEventListener("mouseup", finish, true);
        return () => {
            window.removeEventListener("pointerup", finish, true);
            window.removeEventListener("pointercancel", finish, true);
            window.removeEventListener("mouseup", finish, true);
        };
    }, [setSurfaceInteracting]);

    useEffect(() => {
        if (interactionRef.current?.kind === "drag" || resizingNodeIdRef.current) return;
        if (!Object.keys(localTransformsRef.current).length) return;
        localTransformsRef.current = {};
        setLocalTransforms({});
    }, [nodes]);

    useEffect(() => {
        const propChanged = !sameViewport(previousViewportPropRef.current, viewport);
        const previousViewportProp = previousViewportPropRef.current;
        previousViewportPropRef.current = viewport;
        if (!propChanged && !pendingViewportCommitRef.current.length) return;
        const reconciliation = reconcilePendingViewport(previousViewportProp, viewport, pendingViewportCommitRef.current);
        pendingViewportCommitRef.current = reconciliation.pending;
        if (!reconciliation.acceptIncoming) return;
        if (!propChanged || sameViewport(displayViewportRef.current, viewport)) return;
        if (wheelCommitTimerRef.current) clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
        viewportDirtyRef.current = false;
        displayViewportRef.current = viewport;
        setDisplayViewport(viewport);
    }, [viewport]);

    /** 把屏幕层锚点搬到当前 viewport 对应的位置；只写 transform，不触发 React 渲染 */
    const syncScreenAnchors = useCallback((next: ViewportTransform) => {
        const data = screenAnchorDataRef.current;
        groupLabelElsRef.current.forEach((element, groupId) => {
            const frame = data.frames.find((item) => item.groupId === groupId);
            if (!frame) return;
            const { left, top } = groupLabelScreenAnchor(frame.bounds, next, data.surfaceSize);
            element.style.transform = `translate(${left}px, ${top}px)`;
        });
        if (toolbarAnchorElRef.current && data.toolbarBounds) {
            const position = toolbarScreenAnchor(data.toolbarBounds, next, data.surfaceSize, data.toolbarGap);
            toolbarAnchorElRef.current.style.transform = `translate(${position.left}px, ${position.top}px)`;
        }
    }, []);

    const applyViewportStyles = useCallback(
        (next: ViewportTransform) => {
            if (worldLayerRef.current) worldLayerRef.current.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.k})`;
            /* 组名与工具栏跟节点一起逐帧移动，不等 commitViewport 的 setState */
            syncScreenAnchors(next);
            const grid = backgroundLayerRef.current;
            if (!grid) return;
            /* 点阵层是独立合成层：平移只改 transform（合成器直接搬），不再逐帧改 background-position 触发整屏重绘。
             * 图案/尺寸/透明度只在缩放档变化时才写（值相同不写，避免无谓的样式失效）。 */
            /* 缩放时把网格档位量化（0.05 一档）：否则 backgroundSize/Image/opacity 会随 scale 每帧变化，
             * 触发整屏点阵逐帧重绘，缩放就会卡。平移时 k 不变、档位不变，只有 transform 变（走合成器，不重绘）。 */
            const gridScale = next.k >= 0.5 ? Math.round(next.k * 20) / 20 : next.k;
            const gridSize = canvasGridSize(backgroundMode, gridScale);
            const image = canvasGridImage(backgroundMode, theme, gridScale);
            const size = `${gridSize}px ${gridSize}px`;
            const opacity = String(canvasGridOpacity(gridScale));
            if (grid.style.backgroundImage !== image) grid.style.backgroundImage = image;
            if (grid.style.backgroundSize !== size) grid.style.backgroundSize = size;
            if (grid.style.opacity !== opacity) grid.style.opacity = opacity;
            grid.style.transform = canvasGridTransform(next.x, next.y, gridSize);
        },
        [backgroundMode, syncScreenAnchors, theme],
    );

    useEffect(() => applyViewportStyles(displayViewport), [applyViewportStyles, displayViewport]);

    const flushFrame = useCallback(() => {
        if (animationFrameRef.current !== null) cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
        const actions = [...frameActionsRef.current.values()];
        frameActionsRef.current.clear();
        actions.forEach((action) => action());
    }, []);

    const scheduleFrame = useCallback((key: string, action: () => void) => {
        frameActionsRef.current.set(key, action);
        if (animationFrameRef.current !== null) return;
        animationFrameRef.current = requestAnimationFrame(() => {
            animationFrameRef.current = null;
            const actions = [...frameActionsRef.current.values()];
            frameActionsRef.current.clear();
            actions.forEach((next) => next());
        });
    }, []);

    const previewViewport = useCallback(
        (next: ViewportTransform) => {
            viewportDirtyRef.current = true;
            displayViewportRef.current = next;
            applyViewportStyles(next);
            // 小地图的视口框同步跟手：只写 4 个 style，不触发 React 渲染
            minimapSyncRef.current?.(next);
        },
        [applyViewportStyles],
    );

    const commitViewport = useCallback(() => {
        if (wheelCommitTimerRef.current) clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
        if (!viewportDirtyRef.current) return;
        viewportDirtyRef.current = false;
        const next = displayViewportRef.current;
        pendingViewportCommitRef.current = [...pendingViewportCommitRef.current, next].slice(-8);
        setDisplayViewport((current) => (sameViewport(current, next) ? current : next));
        onViewportCommit(next);
    }, [onViewportCommit]);

    useEffect(
        () => () => {
            if (animationFrameRef.current !== null) cancelAnimationFrame(animationFrameRef.current);
            if (wheelCommitTimerRef.current) clearTimeout(wheelCommitTimerRef.current);
        },
        [],
    );

    useEffect(() => {
        const element = surfaceRef.current;
        if (!element) return;
        const resize = () => {
            const next = { width: element.clientWidth, height: element.clientHeight };
            setSurfaceSize((current) => (current.width === next.width && current.height === next.height ? current : next));
            onSizeChange?.(next);
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(element);
        return () => observer.disconnect();
    }, [onSizeChange]);

    const screenToWorld = useCallback((clientX: number, clientY: number) => {
        const rect = surfaceRef.current?.getBoundingClientRect();
        return rect ? worldFromScreen(clientX, clientY, displayViewportRef.current, rect) : { x: 0, y: 0 };
    }, []);

    /** 画布自己（点选/框选/点组框）发出的最近一次选区，用来区分「外部改的选区」（Ctrl+A、创建副本、粘贴多个） */
    const internalSelectionRef = useRef<Set<string> | null>(null);
    const setSelection = useCallback(
        (nodeIds: Set<string>, connectionId: string | null = null) => {
            // 只有「框选」和「点组框」才主动扩展到整组；点击节点保持单选，不弹整组工具栏。
            internalSelectionRef.current = nodeIds;
            onSelectionChange(nodeIds, connectionId);
        },
        [onSelectionChange],
    );
    /* 外部改出 ≥2 个节点的选区（Ctrl+A 全选、多选创建副本、粘贴多个节点）同样弹出多选工具条；外部清空/改成单选则收起 */
    useEffect(() => {
        if (internalSelectionRef.current === selectedNodeIds) return;
        internalSelectionRef.current = selectedNodeIds;
        setToolbarActive(selectedNodeIds.size >= 2);
    }, [selectedNodeIds]);

    const endConnection = useCallback(
        (clientX: number, clientY: number) => {
            const draft = connectionRef.current;
            if (!draft) return;
            const world = screenToWorld(clientX, clientY);
            const candidates = nodeSpatialIndexRef.current.queryPoint(world, 52 / Math.max(displayViewportRef.current.k, 0.1));
            const targetId = findConnectionTarget(world, draft, candidates, displayViewportRef.current.k);
            if (targetId) {
                onConnect(draft.handleType === "source" ? { source: draft.nodeId, target: targetId } : { source: targetId, target: draft.nodeId });
            } else {
                const origin = getDisplayNode(draft.nodeId);
                const blockedCandidates = origin && !candidates.some((node) => node.id === origin.id) ? [...candidates, origin] : candidates;
                if (!isBlockedConnectionDrop(world, draft, blockedCandidates, displayViewportRef.current.k)) onConnectionCreate({ nodeId: draft.nodeId, handleType: draft.handleType, position: world });
            }
            connectionRef.current = null;
            connectionPointerRef.current = null;
            setConnection(null);
        },
        [getDisplayNode, onConnect, onConnectionCreate, screenToWorld],
    );

    const handleConnectStart = useCallback(
        (event: CanvasPointerEvent, nodeId: string, handleType: "source" | "target") => {
            event.preventDefault();
            event.stopPropagation();
            const pointerId = "pointerId" in event ? event.pointerId : null;
            onConnectStart?.();
            const next = { nodeId, handleType, world: screenToWorld(event.clientX, event.clientY), targetNodeId: null, pointerId } satisfies ConnectionDraft;
            connectionRef.current = next;
            connectionPointerRef.current = { x: event.clientX, y: event.clientY };
            setConnection(next);
        },
        [screenToWorld, onConnectStart],
    );

    const commitDrag = useCallback(() => {
        const interaction = interactionRef.current;
        if (!interaction || interaction.kind !== "drag") return;
        const updates: CanvasNodeUpdate[] = [];
        interaction.nodeIds.forEach((id) => {
            const original = interaction.positions.get(id);
            const current = localTransformsRef.current[id]?.position;
            if (original && current && !samePosition(original, current)) updates.push({ id, position: current });
        });
        if (updates.length) onNodesCommit(updates);
        interactionRef.current = null;
        onDragStateChange?.(false);
    }, [onDragStateChange, onNodesCommit]);

    const cancelTransientInteraction = useCallback(() => {
        flushFrame();
        connectionRef.current = null;
        connectionPointerRef.current = null;
        setConnection(null);
        boxSelectionRef.current = null;
        setBoxSelection(null);
        pinchRef.current = null;
        touchPointersRef.current.clear();
        wheelFrameRef.current = null;
        const interaction = interactionRef.current;
        interactionRef.current = null;
        setPanCursor(false);
        if (interaction?.kind === "drag") {
            localTransformsRef.current = {};
            setLocalTransforms({});
            onDragStateChange?.(false);
        }
        commitViewport();
        onViewportInteractionChange?.(false);
    }, [commitViewport, flushFrame, onDragStateChange, onViewportInteractionChange, setPanCursor]);

    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, nodeId: string) => onNodeContextMenu(event, nodeId), [onNodeContextMenu]);

    const handleNodeMouseDown = useCallback(
        (event: CanvasPointerEvent, nodeId: string) => {
            /* 中键按在节点上：和空白处一样平移画布（Figma/Miro 惯例），不选中、不拖节点 */
            if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
                setPanMinimap(true);
                interactionRef.current = {
                    kind: "pan",
                    pointerId: "pointerId" in event ? event.pointerId : null,
                    start: { x: event.clientX, y: event.clientY },
                    viewport: displayViewportRef.current,
                    moved: false,
                    fromNode: true,
                };
                setPanCursor(true);
                onViewportInteractionChange?.(true);
                return;
            }
            if (isPointerControlTarget(event.target, event)) return;
            if (displayNodesRef.current.find((node) => node.id === nodeId)?.type !== CanvasNodeType.Text) event.preventDefault();
            const additive = event.shiftKey || event.ctrlKey || event.metaKey;
            const nextSelection = new Set(selectedNodeIdsRef.current);
            if (additive) {
                if (nextSelection.has(nodeId)) nextSelection.delete(nodeId);
                else nextSelection.add(nodeId);
            } else if (!nextSelection.has(nodeId)) {
                nextSelection.clear();
                nextSelection.add(nodeId);
            }
            setSelection(nextSelection, null);
            // 普通点节点只选中节点本身：不弹整组工具栏、不画选区虚线框。
            // Shift/Ctrl/Cmd 追加选择凑满 ≥2 个时，和框选一样弹出多选工具条。
            setToolbarActive(additive && nextSelection.size >= 2);
            const dragIds = nextSelection.has(nodeId) ? expandCanvasDragNodeIds(displayNodesRef.current, nextSelection) : [];
            if (!dragIds.length) return;
            const positions = new Map(dragIds.map((id) => [id, displayNodesRef.current.find((node) => node.id === id)?.position || { x: 0, y: 0 }]));
            interactionRef.current = { kind: "drag", pointerId: "pointerId" in event ? event.pointerId : null, start: { x: event.clientX, y: event.clientY }, nodeIds: dragIds, positions, moved: false };
        },
        [onDragStateChange, onViewportInteractionChange, setPanCursor, setSelection],
    );

    /** 命中组框的边框线（框内空白不算）：嵌套时取面积最小的那层，保证内层组优先响应 */
    const hitTestGroupFrame = useCallback((world: Position) => {
        let best: { groupId: string; memberIds: string[]; bounds: CanvasBounds } | null = null;
        let bestArea = Number.POSITIVE_INFINITY;
        const tolerance = FRAME_EDGE_HIT_PX / Math.max(displayViewportRef.current.k, 0.01);
        for (const frame of groupFrameHitRef.current) {
            const { left, top, right, bottom } = frame.bounds;
            if (!isPointOnFrameEdge(world, frame.bounds, tolerance)) continue;
            const area = Math.max(0, right - left) * Math.max(0, bottom - top);
            if (area < bestArea) {
                bestArea = area;
                best = frame;
            }
        }
        return best;
    }, []);

    /** 组框顶上的 Group N 菜单：按下即选中整组并弹出工具栏，直接拖动能整组移动 */
    const handleGroupLabelPointerDown = useCallback(
        (event: ReactPointerEvent<HTMLButtonElement>, frame: { groupId: string; memberIds: string[] }) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            const ids = frame.memberIds;
            setSelection(new Set(ids), null);
            setToolbarActive(ids.length >= 2);
            const positions = new Map(ids.map((id) => [id, displayNodesRef.current.find((node) => node.id === id)?.position || { x: 0, y: 0 }]));
            interactionRef.current = { kind: "drag", pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, nodeIds: ids, positions, moved: false };
            surfaceRef.current?.setPointerCapture?.(event.pointerId);
        },
        [setSelection],
    );

    const handlePointerDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            const target = event.target instanceof Element ? event.target : null;
            // 在小地图里拖动视口，本身就属于「看全局」，不能把它当成其它操作收起小地图
            if (target?.closest("[data-canvas-minimap]")) return;
            if (target?.closest("[data-node-id],[data-connection-id],[data-connection-create-menu],[data-canvas-node-create-menu]")) {
                setPanMinimap(false);
                return;
            }
            if (event.pointerType === "touch") {
                event.currentTarget.setPointerCapture?.(event.pointerId);
                touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                const points = [...touchPointersRef.current.values()];
                if (points.length >= 2) {
                    setPanMinimap(false);
                    const [first, second] = points;
                    const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
                    pinchRef.current = { startDistance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)), startZoom: displayViewportRef.current.k, world: screenToWorld(midpoint.x, midpoint.y) };
                    onViewportInteractionChange?.(true);
                    interactionRef.current = null;
                } else {
                    setPanMinimap(true);
                    interactionRef.current = { kind: "pan", pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, viewport: displayViewportRef.current, moved: false };
                }
                return;
            }
            if (event.button === 1 || event.button === 0) {
                const world = screenToWorld(event.clientX, event.clientY);
                const additive = event.shiftKey || event.ctrlKey || event.metaKey;
                const canGrabGroup = event.button === 0 && !additive && interactionMode !== "pan" && !isPointerControlTarget(target, event);
                // 对照 Figma：只有按在组框/可见选区虚线框的「边框线」上才整体拖动（组名按钮另有处理）；
                // 框内的空白看不出能拖，按下仍走框选，单击则取消选择。成员节点自己的按下由 handleNodeMouseDown 处理。
                const groupHit = canGrabGroup ? hitTestGroupFrame(world) : null;
                const selectionFrame = !groupHit && selectionDashedFrameVisibleRef.current ? multiSelectionBoundsRef.current : null;
                const onSelectionFrameEdge = Boolean(
                    canGrabGroup && selectionFrame && isPointOnFrameEdge(world, selectionFrame, FRAME_EDGE_HIT_PX / Math.max(displayViewportRef.current.k, 0.01)),
                );
                if (groupHit || onSelectionFrameEdge) {
                    const nodeIds = groupHit ? groupHit.memberIds : Array.from(selectedNodeIdsRef.current);
                    const positions = new Map(nodeIds.map((id) => [id, displayNodesRef.current.find((node) => node.id === id)?.position || { x: 0, y: 0 }]));
                    if (positions.size) {
                        if (groupHit) {
                            setSelection(new Set(nodeIds), null);
                            setToolbarActive(nodeIds.length >= 2);
                        }
                        setPanMinimap(false);
                        interactionRef.current = { kind: "drag", pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, nodeIds, positions, moved: false };
                        event.currentTarget.setPointerCapture?.(event.pointerId);
                        return;
                    }
                }
                const kind = event.button === 1 || (interactionMode === "pan" && !additive) ? "pan" : "box";
                const initialNodeIds = kind === "box" && additive ? new Set(selectedNodeIdsRef.current) : new Set<string>();
                interactionRef.current =
                    kind === "box"
                        ? { kind, pointerId: event.pointerId, start: world, current: world, initialNodeIds, moved: false }
                        : { kind, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, viewport: displayViewportRef.current, moved: false };
                if (kind === "pan") {
                    onViewportInteractionChange?.(true);
                    setPanMinimap(true);
                    setPanCursor(true);
                } else {
                    // 框选、点空白、按住 shift 追加选择 —— 都属于「拖动以外的操作」
                    setPanMinimap(false);
                }
                if (kind === "box") {
                    const next = { start: world, current: world, nodeIds: initialNodeIds };
                    boxSelectionRef.current = next;
                    setBoxSelection(next);
                }
                event.currentTarget.setPointerCapture?.(event.pointerId);
            }
        },
        [hitTestGroupFrame, interactionMode, onViewportInteractionChange, screenToWorld, setPanCursor, setSelection],
    );

    const handlePointerDownCapture = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            if (event.button === 0 && !isPointerControlTarget(event.target, event)) event.currentTarget.focus({ preventScroll: true });
            if (!temporaryPanRef.current || event.button !== 0 || event.pointerType === "touch") return;
            event.preventDefault();
            event.stopPropagation();
            setPanMinimap(true);
            interactionRef.current = { kind: "pan", pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, viewport: displayViewportRef.current, moved: false };
            setPanCursor(true);
            onViewportInteractionChange?.(true);
            event.currentTarget.setPointerCapture?.(event.pointerId);
        },
        [onViewportInteractionChange, setPanCursor],
    );

    useEffect(() => {
        const handlePointerMove = (event: PointerEvent) => {
            // Native media controls can consume pointerup. Never keep dragging
            // after the mouse has returned with no buttons pressed.
            if (event.pointerType === "mouse" && event.buttons === 0 && (interactionRef.current || connectionRef.current)) {
                flushFrame();
                commitDrag();
                cancelTransientInteraction();
                return;
            }
            if (event.pointerType === "touch" && touchPointersRef.current.has(event.pointerId)) {
                touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                const points = [...touchPointersRef.current.values()];
                if (points.length >= 2 && pinchRef.current) {
                    const [first, second] = points;
                    const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
                    const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
                    const pinch = pinchRef.current;
                    const rect = surfaceRef.current?.getBoundingClientRect();
                    if (rect) {
                        scheduleFrame("pinch", () => {
                            if (pinchRef.current !== pinch) return;
                            const zoom = clampCanvasZoom(pinch.startZoom * (distance / pinch.startDistance));
                            previewViewport({ x: midpoint.x - rect.left - pinch.world.x * zoom, y: midpoint.y - rect.top - pinch.world.y * zoom, k: zoom });
                        });
                    }
                    return;
                }
            }
            const draft = connectionRef.current;
            if (draft && (draft.pointerId === null || draft.pointerId === event.pointerId)) {
                connectionPointerRef.current = { x: event.clientX, y: event.clientY };
                const clientX = event.clientX;
                const clientY = event.clientY;
                scheduleFrame("connection", () => {
                    if (connectionRef.current !== draft) return;
                    const world = screenToWorld(clientX, clientY);
                    const candidates = nodeSpatialIndexRef.current.queryPoint(world, 52 / Math.max(displayViewportRef.current.k, 0.1));
                    const next = { ...draft, world, targetNodeId: findConnectionTarget(world, draft, candidates, displayViewportRef.current.k) };
                    connectionRef.current = next;
                    const origin = nodesRef.current.find((node) => node.id === next.nodeId);
                    if (origin) {
                        const nextPath = previewPath(nodeAnchor(origin, next.handleType), world, next.handleType);
                        surfaceRef.current?.querySelectorAll<SVGPathElement>("[data-canvas-connection-preview]").forEach((preview) => preview.setAttribute("d", nextPath));
                    }
                    const surface = surfaceRef.current;
                    const knob = surface?.querySelector<HTMLElement>("[data-canvas-connection-knob]");
                    if (surface && knob) {
                        const rect = surface.getBoundingClientRect();
                        knob.style.left = `${clientX - rect.left}px`;
                        knob.style.top = `${clientY - rect.top}px`;
                    }
                    if (next.targetNodeId !== draft.targetNodeId) setConnection(next);
                });
                return;
            }
            const interaction = interactionRef.current;
            if (!interaction || (interaction.pointerId !== null && interaction.pointerId !== event.pointerId)) return;
            if (interaction.kind === "drag") {
                const clientX = event.clientX;
                const clientY = event.clientY;
                scheduleFrame("drag", () => {
                    if (interactionRef.current !== interaction) return;
                    const dx = (clientX - interaction.start.x) / displayViewportRef.current.k;
                    const dy = (clientY - interaction.start.y) / displayViewportRef.current.k;
                    if (!interaction.moved && Math.hypot(clientX - interaction.start.x, clientY - interaction.start.y) > 6) {
                        interaction.moved = true;
                        onDragStateChange?.(true);
                    }
                    if (!interaction.moved) return;
                    const next = { ...localTransformsRef.current };
                    interaction.nodeIds.forEach((id) => {
                        const start = interaction.positions.get(id);
                        const current = next[id] || displayNodesRef.current.find((node) => node.id === id);
                        if (start && current) next[id] = { position: { x: start.x + dx, y: start.y + dy }, width: current.width, height: current.height };
                    });
                    localTransformsRef.current = next;
                    setLocalTransforms(next);
                });
                return;
            }
            if (interaction.kind === "pan") {
                const clientX = event.clientX;
                const clientY = event.clientY;
                scheduleFrame("pan", () => {
                    if (interactionRef.current !== interaction) return;
                    const dx = clientX - interaction.start.x;
                    const dy = clientY - interaction.start.y;
                    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) interaction.moved = true;
                    previewViewport({ x: interaction.viewport.x + dx, y: interaction.viewport.y + dy, k: interaction.viewport.k });
                });
                return;
            }
            const clientX = event.clientX;
            const clientY = event.clientY;
            scheduleFrame("box", () => {
                if (interactionRef.current !== interaction) return;
                const current = screenToWorld(clientX, clientY);
                interaction.current = current;
                if (Math.abs(current.x - interaction.start.x) > 2 || Math.abs(current.y - interaction.start.y) > 2) interaction.moved = true;
                const next = {
                    start: interaction.start,
                    current,
                    nodeIds: selectNodesInBounds(
                        nodeSpatialIndexRef.current.query({
                            left: Math.min(interaction.start.x, current.x),
                            top: Math.min(interaction.start.y, current.y),
                            right: Math.max(interaction.start.x, current.x),
                            bottom: Math.max(interaction.start.y, current.y),
                        }),
                        interaction.start,
                        current,
                        interaction.initialNodeIds,
                    ),
                };
                boxSelectionRef.current = next;
                setBoxSelection(next);
            });
        };
        const handlePointerUp = (event: PointerEvent) => {
            flushFrame();
            let finishedPinch = false;
            if (event.pointerType === "touch") {
                touchPointersRef.current.delete(event.pointerId);
                if (touchPointersRef.current.size < 2 && pinchRef.current) {
                    pinchRef.current = null;
                    finishedPinch = true;
                }
            }
            if (connectionRef.current && (connectionRef.current.pointerId === null || connectionRef.current.pointerId === event.pointerId)) {
                endConnection(event.clientX, event.clientY);
                commitViewport();
                return;
            }
            if (finishedPinch) {
                commitViewport();
                onViewportInteractionChange?.(false);
                return;
            }
            const interaction = interactionRef.current;
            if (!interaction || (interaction.pointerId !== null && interaction.pointerId !== event.pointerId)) return;
            if (interaction.kind === "drag") commitDrag();
            else if (interaction.kind === "box") {
                interactionRef.current = null;
                const rawIds = boxSelectionRef.current?.nodeIds || new Set<string>();
                // 框选命中组内任一成员时把整组纳入，选区始终以「组」为单位
                const ids = interaction.moved ? expandGroupSelection(displayNodesRef.current, rawIds) : rawIds;
                setSelection(ids, null);
                setToolbarActive(interaction.moved && ids.size >= 2);
                boxSelectionRef.current = null;
                setBoxSelection(null);
                if (!interaction.moved) onPaneClick();
            } else {
                /* 中键按在节点上没拖动：什么也不做（不当成点空白去取消选择） */
                if (!interaction.moved && !interaction.fromNode) onPaneClick();
                else if (interaction.moved) commitViewport();
                if (interaction.kind === "pan") onViewportInteractionChange?.(false);
                setPanCursor(false);
                interactionRef.current = null;
            }
        };
        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp, true);
        window.addEventListener("pointercancel", cancelTransientInteraction, true);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp, true);
            window.removeEventListener("pointercancel", cancelTransientInteraction, true);
        };
    }, [cancelTransientInteraction, commitDrag, commitViewport, endConnection, flushFrame, onDragStateChange, onPaneClick, onViewportInteractionChange, previewViewport, scheduleFrame, screenToWorld, setPanCursor, setSelection]);

    useEffect(() => {
        if (!connection) return;
        let frame = 0;
        let previousTime = 0;
        const panAtEdge = (time: number) => {
            const pointer = connectionPointerRef.current;
            const draft = connectionRef.current;
            const rect = surfaceRef.current?.getBoundingClientRect();
            if (!pointer || !draft || !rect) return;
            const margin = 52;
            const velocity = (position: number, min: number, max: number) => (position < min + margin ? Math.min(1, (min + margin - position) / margin) : position > max - margin ? -Math.min(1, (position - max + margin) / margin) : 0);
            const elapsed = previousTime ? (time - previousTime) / 1000 : 0;
            previousTime = time;
            const dx = velocity(pointer.x, rect.left, rect.right) * margin * 6 * elapsed;
            const dy = velocity(pointer.y, rect.top, rect.bottom) * margin * 6 * elapsed;
            if (dx || dy) {
                const viewport = displayViewportRef.current;
                const nextViewport = { ...viewport, x: viewport.x + dx, y: viewport.y + dy };
                previewViewport(nextViewport);
                const world = screenToWorld(pointer.x, pointer.y);
                const candidates = nodeSpatialIndexRef.current.queryPoint(world, margin / Math.max(viewport.k, 0.1));
                const next = { ...draft, world, targetNodeId: findConnectionTarget(world, draft, candidates, viewport.k) };
                connectionRef.current = next;
                setConnection(next);
            }
            frame = requestAnimationFrame(panAtEdge);
        };
        frame = requestAnimationFrame(panAtEdge);
        return () => cancelAnimationFrame(frame);
    }, [Boolean(connection), previewViewport, screenToWorld]);

    /* ───────────── 键盘：节点 roving tabindex、Tab 顺序、方向键微移（第 16 条） ───────────── */
    /** 键盘顺序：从上到下、从左到右（utils/canvas-keyboard-nav.ts canvasKeyboardOrder），只在节点增删/移动后重算 */
    const keyboardOrder = useMemo(
        () => canvasKeyboardOrder(visibleNodes.map((node) => ({ id: node.id, x: node.position.x, y: node.position.y, width: node.width, height: node.height }))).map((node) => node.id),
        [visibleNodes],
    );
    const keyboardOrderRef = useRef(keyboardOrder);
    keyboardOrderRef.current = keyboardOrder;
    /** 最近一次用键盘聚焦的节点：Tab 离开画布再回来时回到它 */
    const [keyboardNodeId, setKeyboardNodeId] = useState<string | null>(null);
    const keyboardNodeIdRef = useRef<string | null>(null);
    /** 画布里唯一的 Tab 停靠节点：最近键盘聚焦的 > 第一个选中的 > 第一个节点；必须是已渲染（未被视口裁剪）的节点，否则 Tab 会直接跳过画布 */
    const tabStopNodeId = useMemo(() => {
        const rendered = (id: string | null | undefined) => (id && renderedNodeIds.has(id) ? id : null);
        const selected = keyboardOrder.find((id) => selectedNodeIds.has(id) && renderedNodeIds.has(id));
        return rendered(keyboardNodeId) || selected || keyboardOrder.find((id) => renderedNodeIds.has(id)) || null;
    }, [keyboardNodeId, keyboardOrder, renderedNodeIds, selectedNodeIds]);
    const tabStopNodeIdRef = useRef(tabStopNodeId);
    tabStopNodeIdRef.current = tabStopNodeId;
    /** 最近一次 Tab 按下的时间：区分「Tab 从画布外进来」和鼠标点进来 */
    const lastTabKeyAtRef = useRef(0);
    useEffect(() => {
        const mark = (event: KeyboardEvent) => {
            if (event.key === "Tab") lastTabKeyAtRef.current = performance.now();
        };
        window.addEventListener("keydown", mark, true);
        return () => window.removeEventListener("keydown", mark, true);
    }, []);

    /** 节点不在视口里（或被裁剪没渲染）时，把视口平移过去，缩放不变 */
    const revealNodeById = useCallback(
        (nodeId: string) => {
            const node = nodesById.get(nodeId);
            const element = surfaceRef.current;
            if (!node || !element) return;
            const size = { width: element.clientWidth || surfaceSize.width, height: element.clientHeight || surfaceSize.height };
            const next = revealRectViewport(displayViewportRef.current, size, { x: node.position.x, y: node.position.y, width: node.width, height: node.height }, 64);
            if (!next) return;
            previewViewport(next);
            commitViewport();
        },
        [commitViewport, nodesById, previewViewport, surfaceSize.height, surfaceSize.width],
    );

    /* —— 平滑平移（C2 搜索定位 / C4 链式生成跟随）：rAF 逐帧 previewViewport，结束时 commit 一次；
     *    prefers-reduced-motion 直接跳到终点；用户在动画中按下/滚轮立即停在当前位置交还控制 —— */
    const followAnimationRef = useRef<number | null>(null);
    const stopFollowAnimation = useCallback(() => {
        if (followAnimationRef.current === null) return;
        cancelAnimationFrame(followAnimationRef.current);
        followAnimationRef.current = null;
        commitViewport();
    }, [commitViewport]);
    const animateViewportTo = useCallback(
        (target: ViewportTransform) => {
            if (followAnimationRef.current !== null) cancelAnimationFrame(followAnimationRef.current);
            followAnimationRef.current = null;
            const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
            if (reduceMotion) {
                previewViewport(target);
                commitViewport();
                return;
            }
            const from = displayViewportRef.current;
            const startedAt = performance.now();
            const duration = 360;
            const step = (now: number) => {
                const t = Math.min(1, (now - startedAt) / duration);
                previewViewport(interpolateViewport(from, target, t));
                if (t < 1) {
                    followAnimationRef.current = requestAnimationFrame(step);
                    return;
                }
                followAnimationRef.current = null;
                commitViewport();
            };
            followAnimationRef.current = requestAnimationFrame(step);
        },
        [commitViewport, previewViewport],
    );
    /* 监听器用稳定引用：commitViewport 随页面回调换引用，若把它放进依赖，每次重渲染的 cleanup 都会掐掉进行中的动画 */
    const stableStopFollowAnimation = useStableCallback(stopFollowAnimation);
    useEffect(() => {
        const element = surfaceRef.current;
        if (!element) return;
        element.addEventListener("pointerdown", stableStopFollowAnimation, true);
        element.addEventListener("wheel", stableStopFollowAnimation, { capture: true, passive: true });
        return () => {
            element.removeEventListener("pointerdown", stableStopFollowAnimation, true);
            element.removeEventListener("wheel", stableStopFollowAnimation, true);
        };
    }, [stableStopFollowAnimation]);
    useEffect(
        () => () => {
            if (followAnimationRef.current !== null) cancelAnimationFrame(followAnimationRef.current);
        },
        [],
    );
    /** 安全区：固定的顶栏/Dock 留白 + 右侧停靠的 Agent 面板（展开时把它的宽度让出来，否则节点会落在面板后面） */
    const measureFollowInsets = useCallback((): CanvasSafeInsets => {
        const element = surfaceRef.current;
        const insets = { ...CANVAS_FOLLOW_INSETS };
        if (!element || typeof document === "undefined") return insets;
        const surfaceRect = element.getBoundingClientRect();
        const panel = document.querySelector<HTMLElement>('[aria-label="Canvas Agent 对话面板"]');
        const panelRect = panel?.getBoundingClientRect();
        if (panelRect && panelRect.width > 0 && panelRect.height > 0 && panelRect.left > surfaceRect.left + surfaceRect.width / 2 && panelRect.left < surfaceRect.right) {
            insets.right = Math.max(insets.right, surfaceRect.right - panelRect.left + 24);
        }
        return insets;
    }, []);
    /** 让一组节点（外接矩形）进入「安全区」（缩放不变）：reveal = 已在里面不动、否则最小平移（链式生成）；center = 移到安全区中心（搜索定位） */
    const followNodes = useCallback(
        (nodeIds: readonly string[], mode: "reveal" | "center" = "reveal") => {
            const targets = nodeIds.map((id) => nodesById.get(id)).filter((node): node is CanvasNodeData => Boolean(node));
            const element = surfaceRef.current;
            if (!targets.length || !element) return false;
            const bounds = canvasNodesBounds(targets, 0, 0);
            const size = { width: element.clientWidth || surfaceSize.width, height: element.clientHeight || surfaceSize.height };
            const rect = { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
            const insets = measureFollowInsets();
            const next = mode === "center" ? centerRectViewport(displayViewportRef.current, size, rect, insets) : followRectViewport(displayViewportRef.current, size, rect, insets);
            if (next) animateViewportTo(next);
            return true;
        },
        [animateViewportTo, measureFollowInsets, nodesById, surfaceSize.height, surfaceSize.width],
    );
    /* 链式生成跟随：请求可能先于新节点进 props 一帧到达，节点到齐（或 2 秒超时）再跟；拖拽/框选进行中不抢视口 */
    const pendingFollowRef = useRef<{ nodeIds: string[]; nonce: number; at: number } | null>(null);
    const handledFollowNonceRef = useRef(0);
    useEffect(() => {
        if (!followNodeRequest || followNodeRequest.nonce === handledFollowNonceRef.current) return;
        handledFollowNonceRef.current = followNodeRequest.nonce;
        pendingFollowRef.current = { ...followNodeRequest, at: performance.now() };
    }, [followNodeRequest]);
    useEffect(() => {
        const pending = pendingFollowRef.current;
        if (!pending) return;
        if (performance.now() - pending.at > 2000) {
            pendingFollowRef.current = null;
            return;
        }
        if (!pending.nodeIds.every((id) => nodesById.has(id))) return;
        pendingFollowRef.current = null;
        if (interactionRef.current) return;
        followNodes(pending.nodeIds);
    }, [followNodeRequest, followNodes, nodesById]);

    /* —— 画布内搜索（C2）：Ctrl/⌘+F 打开；焦点在输入框/可编辑区时不拦截，交给浏览器或输入框 —— */
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [searchIndex, setSearchIndex] = useState(-1);
    const [searchFocusNonce, setSearchFocusNonce] = useState(0);
    const searchMatches = useMemo(() => (searchOpen ? searchCanvasNodes(visibleNodes, searchQuery) : []), [searchOpen, searchQuery, visibleNodes]);
    useEffect(() => {
        const openSearch = (event: KeyboardEvent) => {
            if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f") return;
            if (isEditableKeyboardTarget(event.target) && !(event.target instanceof HTMLButtonElement)) return;
            const target = event.target instanceof Element ? event.target : null;
            /* 弹窗（图片详情、快捷键说明等）里按 ⌘F 仍是浏览器查找 */
            if (target?.closest(".ant-modal-root,[role='dialog']")) return;
            event.preventDefault();
            setSearchOpen(true);
            setSearchFocusNonce((value) => value + 1);
        };
        window.addEventListener("keydown", openSearch);
        return () => window.removeEventListener("keydown", openSearch);
    }, []);
    const stepSearch = useCallback(
        (direction: 1 | -1) => {
            if (!searchMatches.length) return;
            const nextIndex = stepSearchIndex(searchIndex, searchMatches.length, direction);
            setSearchIndex(nextIndex);
            const nodeId = searchMatches[nextIndex].nodeId;
            setSelection(new Set([nodeId]), null);
            followNodes([nodeId], "center");
        },
        [followNodes, searchIndex, searchMatches, setSelection],
    );
    const closeSearch = useCallback(() => {
        setSearchOpen(false);
        setSearchIndex(-1);
        surfaceRef.current?.focus({ preventScroll: true });
    }, []);

    const focusNodeById = useCallback(
        (nodeId: string, edge: "first" | "last" = "first") => {
            const attempt = (tries: number) => {
                const surface = surfaceRef.current;
                const element = surface?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`);
                if (element) {
                    const target = edge === "last" ? tabbableWithin(element, element).at(-1) || element : element;
                    target.focus({ preventScroll: true });
                    revealNodeById(nodeId);
                    return;
                }
                if (tries === 0) revealNodeById(nodeId);
                if (tries < 12) requestAnimationFrame(() => attempt(tries + 1));
            };
            attempt(0);
        },
        [revealNodeById],
    );

    const applyTabStep = useCallback(
        (step: CanvasTabStep, surface: HTMLElement) => {
            if (step.kind === "element") step.element.focus({ preventScroll: true });
            else if (step.kind === "node") focusNodeById(step.nodeId, step.edge);
            else tabbableOutside(surface, step.direction)?.focus({ preventScroll: true });
        },
        [focusNodeById],
    );

    const handleSurfaceKeyDown = useCallback(
        (event: ReactKeyboardEvent<HTMLDivElement>) => {
            if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
            const surface = event.currentTarget;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (!target) return;
            if (event.key === "Tab") {
                /* 生成面板、选区工具条等屏幕层控件按浏览器默认顺序走；只接管节点和画布容器本身 */
                const direction = event.shiftKey ? -1 : 1;
                const nodeElement = target.closest<HTMLElement>("[data-node-id]");
                if (nodeElement && surface.contains(nodeElement)) {
                    const step = canvasTabStep({ nodeElement, current: target, order: keyboardOrderRef.current, direction });
                    if (step.kind === "leave" && !tabbableOutside(surface, step.direction)) return;
                    event.preventDefault();
                    applyTabStep(step, surface);
                    return;
                }
                if (target === surface) {
                    const first = tabStopNodeIdRef.current || keyboardOrderRef.current[0];
                    if (direction > 0 && first) {
                        event.preventDefault();
                        focusNodeById(first);
                        return;
                    }
                    const outside = tabbableOutside(surface, direction);
                    if (outside) {
                        event.preventDefault();
                        outside.focus({ preventScroll: true });
                    }
                }
                return;
            }
            /* 方向键微移选中节点（焦点在节点或画布容器上时）：8px，Shift 40px，与拖动走同一个提交通道（撤销/保存一致） */
            const delta = canvasNudgeDelta(event.key, event.shiftKey);
            if (!delta || !(target === surface || target.hasAttribute("data-node-id"))) return;
            const selected = selectedNodeIdsRef.current;
            if (!selected.size) return;
            event.preventDefault();
            const ids = expandCanvasDragNodeIds(displayNodesRef.current, selected);
            const updates: CanvasNodeUpdate[] = [];
            ids.forEach((id) => {
                const node = displayNodesRef.current.find((item) => item.id === id);
                if (node) updates.push({ id, position: { x: node.position.x + delta.x, y: node.position.y + delta.y } });
            });
            if (updates.length) onNodesCommit(updates);
        },
        [applyTabStep, focusNodeById, onNodesCommit],
    );

    const handleSurfaceFocus = useCallback(
        (event: ReactFocusEvent<HTMLDivElement>) => {
            const surface = event.currentTarget;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (!target) return;
            const from = event.relatedTarget instanceof Node ? event.relatedTarget : null;
            const enteringByTab = (!from || !surface.contains(from)) && performance.now() - lastTabKeyAtRef.current < 200;
            const nodeElement = target.closest<HTMLElement>("[data-node-id]");
            /* Tab 从画布外进来、落到了某个节点里的按钮上（DOM 顺序 ≠ 视觉顺序）：改落到 roving 节点 */
            if (enteringByTab && nodeElement && target !== surface.querySelector(`[data-node-id="${CSS.escape(tabStopNodeIdRef.current || "")}"]`)) {
                const stop = tabStopNodeIdRef.current;
                if (stop) {
                    focusNodeById(stop);
                    return;
                }
            }
            if (!target.hasAttribute("data-node-id") || !target.matches(":focus-visible")) return;
            /* 键盘聚焦节点 = 选中它（单选）；鼠标点击产生的焦点不走这里，避免打乱 Shift/Ctrl 点选 */
            const nodeId = target.dataset.nodeId || "";
            keyboardNodeIdRef.current = nodeId;
            setKeyboardNodeId(nodeId);
            const current = selectedNodeIdsRef.current;
            if (!(current.size === 1 && current.has(nodeId))) {
                setSelection(new Set([nodeId]), null);
                setToolbarActive(false);
            }
        },
        [focusNodeById, setSelection],
    );

    /* 键盘聚焦的节点被删除（Delete）或撤销掉后，焦点会掉到 body：交还给画布容器，接着按 Tab 回到节点 */
    useEffect(() => {
        const nodeId = keyboardNodeIdRef.current;
        if (!nodeId || nodesById.has(nodeId)) return;
        keyboardNodeIdRef.current = null;
        setKeyboardNodeId(null);
        if (typeof document !== "undefined" && (!document.activeElement || document.activeElement === document.body)) surfaceRef.current?.focus({ preventScroll: true });
    }, [nodesById]);

    const handleWheel = useCallback(
        (event: WheelEvent) => {
            if (isWheelControlTarget(event.target, event) && !event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            const now = performance.now();
            const previousDevice = now - lastWheelAtRef.current < CANVAS_WHEEL_GESTURE_GAP_MS ? wheelDeviceRef.current : null;
            lastWheelAtRef.current = now;
            const intent = resolveCanvasWheelIntent(
                {
                    deltaX: event.deltaX,
                    deltaY: event.deltaY,
                    deltaMode: event.deltaMode,
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    shiftKey: event.shiftKey,
                    wheelDeltaY: (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY,
                },
                previousDevice,
            );
            wheelDeviceRef.current = intent.device;
            /* 手势期间只走 rAF + CSS transform（previewViewport），React 状态只在手势开始/结束各变一次 */
            setSurfaceInteracting(true);
            // 滚轮缩放/平移同样需要看清全局：小地图跟着同步出现（橙色框会一起放大缩小）
            setPanMinimap(true);
            onViewportInteractionChange?.(true);
            const pending = wheelFrameRef.current;
            wheelFrameRef.current = {
                clientX: event.clientX,
                clientY: event.clientY,
                zoomFactor: (pending?.zoomFactor ?? 1) * (intent.kind === "zoom" ? intent.factor : 1),
                panX: (pending?.panX ?? 0) + (intent.kind === "pan" ? intent.dx : 0),
                panY: (pending?.panY ?? 0) + (intent.kind === "pan" ? intent.dy : 0),
            };
            scheduleFrame("wheel", () => {
                const input = wheelFrameRef.current;
                wheelFrameRef.current = null;
                const rect = surfaceRef.current?.getBoundingClientRect();
                if (!input || !rect) return;
                const current = displayViewportRef.current;
                const panned = { x: current.x + input.panX, y: current.y + input.panY, k: current.k };
                if (input.zoomFactor === 1) {
                    previewViewport(panned);
                    return;
                }
                const nextZoom = clampCanvasZoom(panned.k * input.zoomFactor);
                const localX = input.clientX - rect.left;
                const localY = input.clientY - rect.top;
                const world = { x: (localX - panned.x) / panned.k, y: (localY - panned.y) / panned.k };
                previewViewport({ x: localX - world.x * nextZoom, y: localY - world.y * nextZoom, k: nextZoom });
            });
            if (wheelCommitTimerRef.current) clearTimeout(wheelCommitTimerRef.current);
            /* 真正的防抖：一次手势只提交一次。主线程忙时定时器可能夹在两个 wheel 之间触发，
             * 这时按最后一个 wheel 的时间顺延，而不是中途提交（中途提交 = 全量重渲染 + 按新 scale 换图） */
            let lateRetries = 0;
            const scheduleFinish = (wait: number) => {
                const scheduledFor = performance.now() + wait;
                wheelCommitTimerRef.current = setTimeout(() => finishWheel(scheduledFor), wait);
            };
            const finishWheel = (scheduledFor: number) => {
                const now = performance.now();
                const decision = canvasWheelCommitDecision({ now, lastWheelAt: lastWheelAtRef.current, firedLateBy: now - scheduledFor, lateRetries });
                lateRetries = decision.lateRetries;
                if (!decision.commit) {
                    scheduleFinish(decision.wait);
                    return;
                }
                wheelCommitTimerRef.current = null;
                flushFrame();
                commitViewport();
                setSurfaceInteracting(false);
                onViewportInteractionChange?.(false);
            };
            scheduleFinish(CANVAS_WHEEL_COMMIT_DELAY_MS);
        },
        [commitViewport, flushFrame, onViewportInteractionChange, previewViewport, scheduleFrame, setSurfaceInteracting],
    );

    useEffect(() => {
        const element = surfaceRef.current;
        if (!element) return;
        element.addEventListener("wheel", handleWheel, { passive: false });
        /* 指针在顶栏 / Dock / 缩放条上时捏合或 Ctrl+滚轮，浏览器会整页缩放，把整个界面放大。画布页里一律拦下（Figma 同样如此）；
           画布表面自己的 wheel 已经处理过并 preventDefault，这里只兜外面的。弹窗里的滚动不受影响（只拦 ctrl/meta）。 */
        const blockPageZoom = (event: WheelEvent) => {
            if ((event.ctrlKey || event.metaKey) && !event.defaultPrevented) event.preventDefault();
        };
        window.addEventListener("wheel", blockPageZoom, { passive: false });
        return () => {
            element.removeEventListener("wheel", handleWheel);
            window.removeEventListener("wheel", blockPageZoom);
        };
    }, [handleWheel]);

    const handlePaneDoubleClick = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-node-id],[data-connection-id],[data-connection-create-menu],[data-canvas-node-create-menu]")) return;
            onPaneDoubleClick(screenToWorld(event.clientX, event.clientY));
        },
        [onPaneDoubleClick, screenToWorld],
    );

    const previewNodeResize = useCallback(
        (id: string, width: number, height: number, position?: Position) => {
            scheduleFrame(`resize:${id}`, () => {
                const current = localTransformsRef.current[id] || nodesRef.current.find((node) => node.id === id);
                if (!current) return;
                const next = { ...localTransformsRef.current, [id]: { position: position || current.position, width, height } };
                resizingNodeIdRef.current = id;
                localTransformsRef.current = next;
                setLocalTransforms(next);
            });
        },
        [scheduleFrame],
    );

    const commitNodeResize = useCallback(
        (id: string, width: number, height: number, position?: Position) => {
            flushFrame();
            resizingNodeIdRef.current = null;
            onNodesCommit([{ id, width, height, position }]);
        },
        [flushFrame, onNodesCommit],
    );

    /* 点画布以外的地方（工具栏、侧栏、面板）也算「拖动以外的操作」，自动收起小地图。
       画布内部的点击由 handlePointerDown 按交互类型判断，这里只在画布外兜底。 */
    useEffect(() => {
        const hideOutside = (event: PointerEvent) => {
            if (surfaceRef.current?.contains(event.target as Node)) return;
            setPanMinimap(false);
        };
        document.addEventListener("pointerdown", hideOutside, true);
        return () => document.removeEventListener("pointerdown", hideOutside, true);
    }, []);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            // 空格是「临时平移」的前置键，按下它不该把即将出现的小地图关掉；其它按键都算新操作
            if (event.code !== "Space") setPanMinimap(false);
            if (event.key === "Escape") cancelTransientInteraction();
            if (event.code !== "Space" || isEditableKeyboardTarget(event.target)) return;
            event.preventDefault();
            if (temporaryPanRef.current) return;
            temporaryPanRef.current = true;
            setTemporaryPan(true);
        };
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            temporaryPanRef.current = false;
            setTemporaryPan(false);
        };
        const handleBlur = () => {
            temporaryPanRef.current = false;
            setTemporaryPan(false);
            cancelTransientInteraction();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, [cancelTransientInteraction]);

    const activeSelectedNodeIds = boxSelection?.nodeIds || selectedNodeIds;
    const visibleConnection = connection || (pendingConnectionCreate ? { ...pendingConnectionCreate.connection, world: pendingConnectionCreate.position, targetNodeId: null } : null);
    const connectionStartNode = visibleConnection ? nodesById.get(visibleConnection.nodeId) : null;
    const pendingPreviewSourceIds = pendingConnectionCreate ? (pendingConnectionCreate.sourceNodeIds?.length ? pendingConnectionCreate.sourceNodeIds : [pendingConnectionCreate.connection.nodeId]) : [];
    const visibleConnectionPreviewPaths =
        connection && connectionStartNode
            ? [previewPath(nodeAnchor(connectionStartNode, connection.handleType), connection.world, connection.handleType)]
            : pendingPreviewSourceIds
                  .map((sourceId) => {
                      const source = nodesById.get(sourceId);
                      return source ? previewPath(nodeAnchor(source, pendingConnectionCreate!.connection.handleType), pendingConnectionCreate!.position, pendingConnectionCreate!.connection.handleType) : null;
                  })
                  .filter((path): path is string => Boolean(path));
    const previewMinimapViewport = useCallback(
        (next: ViewportTransform) => {
            onViewportInteractionChange?.(true);
            scheduleFrame("minimap", () => previewViewport(next));
        },
        [onViewportInteractionChange, previewViewport, scheduleFrame],
    );
    const commitMinimapViewport = useCallback(() => {
        flushFrame();
        commitViewport();
        onViewportInteractionChange?.(false);
    }, [commitViewport, flushFrame, onViewportInteractionChange]);
    const showCutScissors = useCallback((event: ReactMouseEvent<SVGPathElement>, connectionId: string) => {
        event.preventDefault();
        event.stopPropagation();
        const surface = surfaceRef.current;
        if (!surface) return;
        const rect = surface.getBoundingClientRect();
        setEdgeCut({ connectionId, left: event.clientX - rect.left, top: event.clientY - rect.top });
    }, []);

    useEffect(() => {
        if (!edgeCut) return;
        if (!connections.some((connection) => connection.id === edgeCut.connectionId)) {
            setEdgeCut(null);
            return;
        }
        const dismissPointer = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".canvas-edge-cut-scissors")) return;
            setEdgeCut(null);
        };
        const dismissWheel = () => setEdgeCut(null);
        const dismissKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setEdgeCut(null);
        };
        document.addEventListener("pointerdown", dismissPointer, true);
        document.addEventListener("keydown", dismissKey, true);
        window.addEventListener("wheel", dismissWheel, { capture: true, passive: true });
        return () => {
            document.removeEventListener("pointerdown", dismissPointer, true);
            document.removeEventListener("keydown", dismissKey, true);
            window.removeEventListener("wheel", dismissWheel, { capture: true });
        };
    }, [connections, edgeCut]);

    const worldStyle: CSSProperties = { transform: `translate(${displayViewport.x}px, ${displayViewport.y}px) scale(${displayViewport.k})`, transformOrigin: "0 0" };
    /* LOD 双条件：远景缩放 或 视口内渲染节点过多，任一满足就释放 backdrop-filter */
    const lodLow = displayViewport.k < 0.48 || renderedNodes.length > 40;
    const lodNodeScale = canvasNodeLodScale(displayViewport.k);
    const stableNodeMouseDown = useStableCallback(handleNodeMouseDown);
    const stableNodeConnectStart = useStableCallback(handleConnectStart);
    const stableNodeResizeEnd = useStableCallback(commitNodeResize);
    const stableNodeContextMenu = useStableCallback(handleNodeContextMenu);

    const canvasStyle: CSSProperties = { background: theme.canvas.backdrop, color: theme.node.text, touchAction: "none", cursor: temporaryPan || interactionMode === "pan" ? "grab" : "default" };
    const gridSize = canvasGridSize(backgroundMode, displayViewport.k);
    const selectionStyle = boxSelection
        ? {
              left: Math.min(boxSelection.start.x, boxSelection.current.x),
              top: Math.min(boxSelection.start.y, boxSelection.current.y),
              width: Math.abs(boxSelection.current.x - boxSelection.start.x),
              height: Math.abs(boxSelection.current.y - boxSelection.start.y),
          }
        : undefined;
    const multiSelectionNodes = useMemo(() => {
        if (selectedNodeIds.size < 2) return [];
        return Array.from(selectedNodeIds)
            .map((id) => getDisplayNode(id))
            .filter((node): node is CanvasNodeData => node !== undefined && !hiddenNodeIds.has(node.id));
    }, [getDisplayNode, hiddenNodeIds, selectedNodeIds]);
    const multiSelectionBounds = useMemo(() => {
        if (boxSelection || multiSelectionNodes.length < 2) return null;
        /* 与组框一致用固定世界边距，缩放过程中选区/工具栏不会在 commit 时跳一下 */
        return canvasNodesBounds(multiSelectionNodes, MULTI_SELECTION_PADDING_PX, MULTI_SELECTION_PADDING_PX);
    }, [boxSelection, multiSelectionNodes]);
    multiSelectionBoundsRef.current = multiSelectionBounds;
    const selectionGroupId = useMemo(
        () => (multiSelectionNodes.length >= 2 ? commonGroupId(displayNodesRef.current, multiSelectionNodes.map((node) => node.id)) : null),
        [multiSelectionNodes],
    );
    /* 每个组一圈边框 + 左上角可点击的「组 N」菜单（边距与打组时推开非成员用的是同一个 groupFrameBounds）；成员取全量节点，避免组跨出视口时边框缩水 */
    const groupFrames = useMemo(() => {
        const ids = new Set(displayNodesRef.current.map((node) => node.metadata?.groupId).filter((value): value is string => Boolean(value)));
        const frames: { groupId: string; label: string; memberIds: string[]; bounds: CanvasBounds }[] = [];
        ids.forEach((groupId) => {
            const memberIds = groupMemberIds(visibleNodes, groupId);
            const members = memberIds.map((id) => getDisplayNode(id)).filter((node): node is CanvasNodeData => Boolean(node));
            if (members.length < 2) return;
            /* 边距用固定世界单位：缩放时组框只由 world transform 跟随，不会因为 k 变化在 commit 瞬间重算跳动 */
            frames.push({ groupId, label: groupLabels?.get(groupId) || "组", memberIds, bounds: groupFrameBounds(members) });
        });
        return frames;
    }, [getDisplayNode, groupLabels, visibleNodes]);
    groupFrameHitRef.current = groupFrames;
    const multiSelectionScale = Math.max(displayViewport.k, 0.01);
    const knobScreenScale = Math.max(0.5, Math.min(1, displayViewport.k));
    const groupFrameIds = new Set(groupFrames.map((frame) => frame.groupId));
    const selectionTouchesGroup = multiSelectionNodes.some((node) => Boolean(node.metadata?.groupId && groupFrameIds.has(node.metadata.groupId)));
    const activeGroupFrame = selectionGroupId ? groupFrames.find((frame) => frame.groupId === selectionGroupId) || null : null;
    const toolbarBounds = activeGroupFrame?.bounds || multiSelectionBounds;
    /* 已打组的选区只留组框实线；再叠一圈白色虚线就成了双层边框 */
    const showSelectionDashedFrame = toolbarActive && Boolean(multiSelectionBounds) && !selectionTouchesGroup;
    selectionDashedFrameVisibleRef.current = showSelectionDashedFrame;
    const showSelectionToolbar = toolbarActive && multiSelectionNodes.length >= 2 && Boolean(toolbarBounds);
    // 组激活时把工具栏再抬高一点，给组框左上角的 Group N 菜单让位
    const toolbarScreenPosition = toolbarBounds ? toolbarScreenAnchor(toolbarBounds, displayViewport, surfaceSize, activeGroupFrame ? 36 : 12) : null;

    /* 逐帧同步器读的数据在 render 时刷新：组框/选区一变，屏幕锚点下一次预览就跟着变 */
    screenAnchorDataRef.current = {
        frames: groupFrames,
        toolbarBounds: showSelectionToolbar ? toolbarBounds : null,
        toolbarGap: activeGroupFrame ? 36 : 12,
        surfaceSize,
    };
    useLayoutEffect(() => {
        syncScreenAnchors(displayViewportRef.current);
    });

    const updateBatchHandleMagnet = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!multiSelectionBounds || batchConnectionRef.current) {
            setBatchHandleOffset((current) => (current.x === 0 && current.y === 0 ? current : { x: 0, y: 0 }));
            return;
        }
        const surface = surfaceRef.current;
        if (!surface) return;
        const rect = surface.getBoundingClientRect();
        const anchorX = displayViewport.x + multiSelectionBounds.right * displayViewport.k + 18;
        const anchorY = displayViewport.y + ((multiSelectionBounds.top + multiSelectionBounds.bottom) / 2) * displayViewport.k;
        const dx = event.clientX - rect.left - anchorX;
        const dy = event.clientY - rect.top - anchorY;
        const distance = Math.hypot(dx, dy);
        const radius = 56;
        if (distance > radius) {
            setBatchHandleOffset((current) => (current.x === 0 && current.y === 0 ? current : { x: 0, y: 0 }));
            return;
        }
        const strength = 1 - distance / radius;
        const maxOffset = 14 * strength;
        const length = Math.max(1, distance);
        setBatchHandleOffset({ x: (dx / length) * maxOffset, y: (dy / length) * maxOffset });
    };

    const batchHandlePosition = batchConnection
        ? batchConnection.current
        : {
              x: multiSelectionBounds ? multiSelectionBounds.right + (18 + batchHandleOffset.x) / multiSelectionScale : 0,
              y: multiSelectionBounds ? (multiSelectionBounds.top + multiSelectionBounds.bottom) / 2 + batchHandleOffset.y / multiSelectionScale : 0,
          };

    const updateNearNodeProximity = (event: ReactPointerEvent<HTMLDivElement>) => {
        const world = screenToWorld(event.clientX, event.clientY);
        const threshold = 48 / Math.max(displayViewportRef.current.k, 0.01);
        const candidates = nodeSpatialIndexRef.current.queryPoint(world, threshold);
        let nearestId: string | null = null;
        let nearestDistance = Number.POSITIVE_INFINITY;
        for (const node of candidates) {
            const dx = Math.max(node.position.x - world.x, 0, world.x - (node.position.x + node.width));
            const dy = Math.max(node.position.y - world.y, 0, world.y - (node.position.y + node.height));
            const distance = Math.hypot(dx, dy);
            if (distance <= threshold && distance < nearestDistance) {
                nearestDistance = distance;
                nearestId = node.id;
            }
        }
        setNearNodeId((current) => (current === nearestId ? current : nearestId));
    };

    const findBatchTarget = (world: Position, sourceIds: ReadonlySet<string>) => {
        const tolerance = 52 / Math.max(displayViewport.k, 0.1);
        let best: { id: string; distance: number } | null = null;
        for (let index = visibleNodes.length - 1; index >= 0; index -= 1) {
            const node = visibleNodes[index];
            if (sourceIds.has(node.id)) continue;
            const anchor = nodeAnchor(node, "target");
            const inside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
            const distance = Math.hypot(world.x - anchor.x, world.y - anchor.y);
            if (!inside && distance > tolerance) continue;
            if (!best || distance < best.distance) best = { id: node.id, distance };
        }
        return best?.id ?? null;
    };

    useEffect(() => {
        if (!batchConnection) return;
        let frame = 0;
        let previousTime = 0;
        const panAtEdge = (time: number) => {
            const pointer = batchConnectionPointerRef.current;
            const draft = batchConnectionRef.current;
            const rect = surfaceRef.current?.getBoundingClientRect();
            if (!pointer || !draft || !rect) return;
            const margin = 52;
            const velocity = (position: number, min: number, max: number) => (position < min + margin ? Math.min(1, (min + margin - position) / margin) : position > max - margin ? -Math.min(1, (position - max + margin) / margin) : 0);
            const elapsed = previousTime ? (time - previousTime) / 1000 : 0;
            previousTime = time;
            const dx = velocity(pointer.x, rect.left, rect.right) * margin * 6 * elapsed;
            const dy = velocity(pointer.y, rect.top, rect.bottom) * margin * 6 * elapsed;
            if (dx || dy) {
                const viewport = displayViewportRef.current;
                previewViewport({ ...viewport, x: viewport.x + dx, y: viewport.y + dy });
                const world = screenToWorld(pointer.x, pointer.y);
                const next = { ...draft, current: world, targetNodeId: findBatchTarget(world, new Set(draft.sourceIds)) };
                batchConnectionRef.current = next;
                setBatchConnection(next);
            }
            frame = requestAnimationFrame(panAtEdge);
        };
        frame = requestAnimationFrame(panAtEdge);
        return () => cancelAnimationFrame(frame);
    }, [Boolean(batchConnection), previewViewport, screenToWorld]);

    const startBatchConnection = (event: ReactPointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (!multiSelectionBounds) return;
        setBatchHandleHidden(false);
        const sourceIds = [...selectedNodeIds].filter((id) => nodesById.has(id) && !hiddenNodeIds.has(id));
        if (sourceIds.length < 2) return;
        const start = { x: multiSelectionBounds.right, y: (multiSelectionBounds.top + multiSelectionBounds.bottom) / 2 };
        const draft: BatchConnectionDraft = {
            pointerId: event.pointerId,
            start,
            current: start,
            sourceIds,
            targetNodeId: findBatchTarget(start, new Set(sourceIds)),
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        batchConnectionPointerRef.current = { x: event.clientX, y: event.clientY };
        batchConnectionRef.current = draft;
        setBatchConnection(draft);
        setEdgeCut(null);
    };

    const moveBatchConnection = (event: ReactPointerEvent<HTMLButtonElement>) => {
        const draft = batchConnectionRef.current;
        if (!draft || draft.pointerId !== event.pointerId) return;
        batchConnectionPointerRef.current = { x: event.clientX, y: event.clientY };
        const world = screenToWorld(event.clientX, event.clientY);
        const next = { ...draft, current: world, targetNodeId: findBatchTarget(world, new Set(draft.sourceIds)) };
        batchConnectionRef.current = next;
        setBatchConnection(next);
    };

    const finishBatchConnection = (event: ReactPointerEvent<HTMLButtonElement>) => {
        const draft = batchConnectionRef.current;
        if (!draft || draft.pointerId !== event.pointerId) return;
        batchConnectionPointerRef.current = null;
        const world = screenToWorld(event.clientX, event.clientY);
        const targetNodeId = findBatchTarget(world, new Set(draft.sourceIds));
        batchConnectionRef.current = null;
        setBatchConnection(null);
        setBatchHandleHidden(true);
        if (targetNodeId) {
            onConnectBatch(draft.sourceIds, targetNodeId);
            return;
        }
        onConnectionCreate({
            nodeId: draft.sourceIds[0],
            handleType: "source",
            position: world,
            sourceNodeIds: draft.sourceIds,
        });
    };

    const cancelBatchConnection = () => {
        batchConnectionPointerRef.current = null;
        batchConnectionRef.current = null;
        setBatchConnection(null);
        setBatchHandleHidden(true);
    };

    return (
        <div
            ref={setSurfaceRef}
            data-canvas-surface
            data-canvas-interaction-mode={interactionMode}
            data-canvas-temporary-pan={temporaryPan ? "true" : "false"}
            tabIndex={-1}
            role="application"
            aria-roledescription="画布"
            aria-label="画布：Tab 逐个选中节点，方向键移动，Enter 编辑，Delete 删除"
            className={`canvas-surface absolute inset-0 select-none overflow-hidden${surfaceInteracting ? " canvas-interacting" : ""}`}
            style={canvasStyle}
            onKeyDown={handleSurfaceKeyDown}
            onFocus={handleSurfaceFocus}
            onScroll={(event) => {
                /* overflow:hidden 的容器仍会被「聚焦屏外元素」滚动，滚了以后所有坐标都错位：始终归零 */
                const element = event.currentTarget;
                if (element.scrollTop || element.scrollLeft) {
                    element.scrollTop = 0;
                    element.scrollLeft = 0;
                }
            }}
            onPointerDownCapture={(event) => {
                setSurfaceInteracting(true);
                handlePointerDownCapture(event);
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={(event) => {
                /* 平移/拖动/框选/连线过程中不算「靠近哪个节点」和多选把手磁吸：
                 * 指针每动一下都 setState 会让整张画布每帧多一次 commit（性能第 12/13 条） */
                if (interactionRef.current || connectionRef.current || batchConnectionRef.current) return;
                updateBatchHandleMagnet(event);
                updateNearNodeProximity(event);
            }}
            onPointerLeave={() => {
                setBatchHandleOffset({ x: 0, y: 0 });
                setNearNodeId(null);
            }}
            onDoubleClick={handlePaneDoubleClick}
            onDrop={onDrop}
            onDragOver={(event) => event.preventDefault()}
            onContextMenu={(event) => {
                if ((event.target as Element).closest("[data-node-id],[data-connection-id],[data-canvas-node-create-menu]")) return;
                event.preventDefault();
                onPaneContextMenu(event);
                onPaneDoubleClick(screenToWorld(event.clientX, event.clientY));
            }}
        >
            {backgroundMode !== "blank" ? (
                <div
                    ref={backgroundLayerRef}
                    data-canvas-grid
                    className="pointer-events-none absolute"
                    style={{
                        /* 外扩 overscan 的独立合成层，平移靠 transform（见 canvasGridOffset），性能第 12 条 */
                        left: -CANVAS_GRID_OVERSCAN_PX,
                        top: -CANVAS_GRID_OVERSCAN_PX,
                        width: `calc(100% + ${CANVAS_GRID_OVERSCAN_PX * 2}px)`,
                        height: `calc(100% + ${CANVAS_GRID_OVERSCAN_PX * 2}px)`,
                        backgroundImage: canvasGridImage(backgroundMode, theme, displayViewport.k),
                        backgroundSize: `${gridSize}px ${gridSize}px`,
                        backgroundPosition: "0 0",
                        transform: canvasGridTransform(displayViewport.x, displayViewport.y, gridSize),
                        willChange: "transform",
                        opacity: canvasGridOpacity(displayViewport.k),
                    }}
                />
            ) : null}
            <div data-canvas-world-viewport className="pointer-events-none absolute inset-0 overflow-visible" style={{ contain: "layout style", isolation: "isolate", backgroundColor: "transparent" }}>
                <div ref={worldLayerRef} className="absolute inset-0 overflow-visible" style={worldStyle} data-lod={lodLow ? "low" : "normal"}>
                    <svg className="absolute left-0 top-0 h-full w-full overflow-visible" style={{ pointerEvents: "none" }} aria-hidden="true">
                        {aggregateIdleConnectionPath ? <path d={aggregateIdleConnectionPath} fill="none" stroke={theme.edge.idle} strokeWidth={1.5} strokeLinecap="round" /> : null}
                        {flowConnections.map((item) => {
                            const from = nodesById.get(item.fromNodeId);
                            const to = nodesById.get(item.toNodeId);
                            if (!from || !to) return null;
                            const selected = selectedConnectionId === item.id;
                            const hovered = hoveredConnectionId === item.id;
                            const active = selected || relatedConnectionIds.has(item.id);
                            const path = connectionPaths.get(item.id) || edgePath(from, to);
                            return (
                                <g key={item.id} data-connection-id={item.id}>
                                    <path
                                        d={path}
                                        fill="none"
                                        stroke="transparent"
                                        strokeWidth={20}
                                        style={{ pointerEvents: "stroke", cursor: "pointer" }}
                                        onPointerEnter={() => setHoveredConnectionId(item.id)}
                                        onPointerLeave={() => setHoveredConnectionId((current) => (current === item.id ? null : current))}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            setSelection(new Set(), item.id);
                                        }}
                                        onDoubleClick={(event) => showCutScissors(event, item.id)}
                                        onContextMenu={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            onEdgeContextMenu(event, item.id);
                                        }}
                                    />
                                    {selected || hovered ? (
                                        <path
                                            d={path}
                                            fill="none"
                                            stroke={selected ? theme.edge.selected : theme.edge.hover}
                                            strokeWidth={selected ? 2 : 1.5}
                                            strokeLinecap="round"
                                            style={{ pointerEvents: "none", transition: "stroke 200ms ease, stroke-width 200ms ease" }}
                                        />
                                    ) : null}
                                    {active ? (
                                        <g className="canvas-edge-flow-group" fill="none" stroke={theme.edge.flow} style={{ pointerEvents: "none" }} aria-hidden="true">
                                            <path d={path} pathLength={300} strokeWidth={edgeFlowWidth + 4} strokeOpacity={0.06 * edgeFlowOpacity} strokeLinecap="round" />
                                            <path d={path} pathLength={300} strokeWidth={edgeFlowWidth + 2} strokeOpacity={0.12 * edgeFlowOpacity} strokeLinecap="round" />
                                            {EDGE_FLOW_LAYERS.map((layer) => (
                                                <path key={layer.dash} d={path} pathLength={300} strokeWidth={edgeFlowWidth} strokeDasharray={layer.dash} strokeOpacity={layer.opacity * edgeFlowOpacity} strokeLinecap="butt" />
                                            ))}
                                        </g>
                                    ) : null}
                                </g>
                            );
                        })}
                        {visibleConnectionPreviewPaths.length ? (
                            <g data-canvas-connection-preview-group style={{ pointerEvents: "none" }}>
                                {visibleConnectionPreviewPaths.map((previewPathValue, index) => (
                                    <g key={`${previewPathValue}-${index}`}>
                                        <path d={previewPathValue} data-canvas-connection-preview fill="none" stroke={theme.edge.selected} strokeWidth={2} strokeLinecap="round" />
                                        <g className="canvas-edge-flow-group canvas-batch-edge-flow" fill="none" stroke={theme.edge.flow} aria-hidden="true">
                                            <path d={previewPathValue} data-canvas-connection-preview pathLength={300} strokeWidth={edgeFlowWidth + 4} strokeOpacity={0.06 * edgeFlowOpacity} strokeLinecap="round" />
                                            <path d={previewPathValue} data-canvas-connection-preview pathLength={300} strokeWidth={edgeFlowWidth + 2} strokeOpacity={0.12 * edgeFlowOpacity} strokeLinecap="round" />
                                            {EDGE_FLOW_LAYERS.map((layer) => (
                                                <path
                                                    key={layer.dash}
                                                    d={previewPathValue}
                                                    data-canvas-connection-preview
                                                    pathLength={300}
                                                    strokeWidth={edgeFlowWidth}
                                                    strokeDasharray={layer.dash}
                                                    strokeOpacity={layer.opacity * edgeFlowOpacity}
                                                    strokeLinecap="butt"
                                                />
                                            ))}
                                        </g>
                                    </g>
                                ))}
                            </g>
                        ) : null}
                        {batchConnection
                            ? batchConnection.sourceIds.map((sourceId) => {
                                  const source = nodesById.get(sourceId);
                                  if (!source) return null;
                                  const path = previewPath(nodeAnchor(source, "source"), batchConnection.current, "source");
                                  return (
                                      <g key={sourceId} data-canvas-batch-connection-preview>
                                          <path d={path} fill="none" stroke={theme.edge.selected} strokeWidth={2} strokeLinecap="round" />
                                          <g className="canvas-edge-flow-group canvas-batch-edge-flow" fill="none" stroke={theme.edge.flow} style={{ pointerEvents: "none" }} aria-hidden="true">
                                              <path d={path} pathLength={300} strokeWidth={edgeFlowWidth + 4} strokeOpacity={0.06 * edgeFlowOpacity} strokeLinecap="round" />
                                              <path d={path} pathLength={300} strokeWidth={edgeFlowWidth + 2} strokeOpacity={0.12 * edgeFlowOpacity} strokeLinecap="round" />
                                              {EDGE_FLOW_LAYERS.map((layer) => (
                                                  <path key={layer.dash} d={path} pathLength={300} strokeWidth={edgeFlowWidth} strokeDasharray={layer.dash} strokeOpacity={layer.opacity * edgeFlowOpacity} strokeLinecap="butt" />
                                              ))}
                                          </g>
                                      </g>
                                  );
                              })
                            : null}
                    </svg>
                    <div className="pointer-events-none absolute inset-0 overflow-visible">
                        {groupFrames.map((frame) => (
                            <div
                                key={frame.groupId}
                                data-canvas-group-frame={frame.groupId}
                                className="pointer-events-none absolute"
                                style={{
                                    left: frame.bounds.left,
                                    top: frame.bounds.top,
                                    width: Math.max(0, frame.bounds.right - frame.bounds.left),
                                    height: Math.max(0, frame.bounds.bottom - frame.bounds.top),
                                    border: `${1.5 / multiSelectionScale}px solid ${toolbarActive && selectionGroupId === frame.groupId ? theme.node.activeStroke : themeName === "light" ? "rgba(17,17,19,0.16)" : "rgba(255,255,255,0.16)"}`,
                                    borderRadius: 20 / multiSelectionScale,
                                    /* 组框走中性灰，不带画布点阵的青蓝色调 */
                                    background: themeName === "light" ? "rgba(17,17,19,0.025)" : "rgba(255,255,255,0.035)",
                                    zIndex: 40,
                                }}
                            />
                        ))}
                        <CanvasLiveScaleContext.Provider value={liveScaleStore}>
                        {renderedNodes.map((node) => {
                            const viewProps = getNodeViewProps(node);
                            const loadImage = mediaLoadIds.has(node.id) || lowZoomVideoLoadIds.has(node.id);
                            const isSelected = activeSelectedNodeIds.has(node.id);
                            const isConnectionTarget = connection?.targetNodeId === node.id || batchConnection?.targetNodeId === node.id;
                            const isNear = nearNodeId === node.id;
                            const isConnecting = connection?.nodeId === node.id;
                            /* 手柄可见的节点拿精确缩放，其余拿 LOD 档位：缩放提交时只有跨档节点重渲染 */
                            const nodeScale = isSelected || isConnectionTarget || isNear || isConnecting || viewProps.showPanel ? displayViewport.k : lodNodeScale;
                            return (
                                <CanvasNode
                                    key={node.id}
                                    {...nodeProps}
                                    {...viewProps}
                                    resourceLabel={viewProps.resourceLabel ?? resourceReferenceByNodeId.get(node.id)}
                                    loadImage={loadImage}
                                    data={node}
                                    scale={nodeScale}
                                    isSelected={isSelected}
                                    isRelated={relatedNodeIds.has(node.id)}
                                    isFocusRelated={isSelected || relatedNodeIds.has(node.id)}
                                    isConnectionTarget={isConnectionTarget}
                                    isNear={isNear}
                                    tabStop={node.id === tabStopNodeId}
                                    connectingHandleSide={isConnecting && connection ? (connection.handleType === "source" ? "right" : "left") : null}
                                    isConnecting={isConnecting}
                                    animateSize={!connectedNodeIds.has(node.id)}
                                    /* 面板渲染器只给打开面板的节点：它随页面状态换引用，给所有节点会让 memo 全部失效 */
                                    renderPanel={viewProps.showPanel ? renderPanel : undefined}
                                    renderNodeContent={renderNode}
                                    onMouseDown={stableNodeMouseDown}
                                    onConnectStart={stableNodeConnectStart}
                                    onResize={previewNodeResize}
                                    onResizeEnd={stableNodeResizeEnd}
                                    onContextMenu={stableNodeContextMenu}
                                />
                            );
                        })}
                        </CanvasLiveScaleContext.Provider>
                        {selectionStyle ? <div className="pointer-events-none absolute border" style={{ ...selectionStyle, borderColor: theme.canvas.selectionStroke, background: theme.canvas.selectionFill }} /> : null}
                        {showSelectionDashedFrame && multiSelectionBounds ? (
                            <div
                                data-canvas-multi-selection-frame
                                aria-label={`已选 ${multiSelectionNodes.length} 项`}
                                className="pointer-events-none absolute"
                                style={{
                                    left: multiSelectionBounds.left,
                                    top: multiSelectionBounds.top,
                                    width: Math.max(0, multiSelectionBounds.right - multiSelectionBounds.left),
                                    height: Math.max(0, multiSelectionBounds.bottom - multiSelectionBounds.top),
                                    border: `${1.5 / multiSelectionScale}px dashed ${themeName === "light" ? "rgba(17,17,19,0.42)" : EDGE_ACTIVE_COLOR}`,
                                    borderRadius: 18 / multiSelectionScale,
                                    /* 选区底走中性灰，不用 canvas.selectionFill（浅色下是青蓝色） */
                                    background: themeName === "light" ? "rgba(17,17,19,0.04)" : "rgba(255,255,255,0.06)",
                                    boxShadow: `0 0 0 ${1 / multiSelectionScale}px rgba(255,255,255,.08)`,
                                    zIndex: 46,
                                }}
                            />
                        ) : null}
                        {toolbarActive && multiSelectionBounds && (!batchHandleHidden || batchConnection) ? (
                            <button
                                type="button"
                                data-canvas-batch-connect
                                aria-label="批量连接选中节点"
                                className="canvas-glass-knob pointer-events-auto absolute grid size-7 place-items-center rounded-full"
                                style={{
                                    left: batchHandlePosition.x,
                                    top: batchHandlePosition.y,
                                    transform: `translate(-50%, -50%) scale(${knobScreenScale / multiSelectionScale})`,
                                    color: theme.node.text,
                                    transition: batchConnection ? "none" : "left 90ms ease-out, top 90ms ease-out",
                                    willChange: "left, top",
                                    zIndex: 70,
                                }}
                                onPointerDown={startBatchConnection}
                                onPointerMove={moveBatchConnection}
                                onPointerUp={finishBatchConnection}
                                onPointerCancel={cancelBatchConnection}
                                onDoubleClick={(event) => event.stopPropagation()}
                            >
                                <Plus className="size-3" aria-hidden />
                            </button>
                        ) : null}
                        {overlay}
                    </div>
                </div>
            </div>
            {/* 组菜单与悬浮工具栏都挂在屏幕层：尺寸恒定、层级高于节点悬停工具栏、不被世界层裁掉 */}
            {groupFrames.length > 0 || showSelectionToolbar ? (
                <div className="pointer-events-none absolute inset-0" style={{ zIndex: 85 }}>
                    {groupFrames.map((frame) => {
                        const { left, top } = groupLabelScreenAnchor(frame.bounds, displayViewport, surfaceSize);
                        if (editingGroupId === frame.groupId && onRenameGroup) {
                            return (
                                <GroupNameInput
                                    key={frame.groupId}
                                    elementRef={(element) => {
                                        if (element) groupLabelElsRef.current.set(frame.groupId, element);
                                        else groupLabelElsRef.current.delete(frame.groupId);
                                    }}
                                    initial={frame.label}
                                    transform={`translate(${left}px, ${top}px)`}
                                    theme={theme}
                                    onDone={(value) => {
                                        setEditingGroupId(null);
                                        if (value !== null && value !== frame.label) onRenameGroup(frame.groupId, value);
                                    }}
                                />
                            );
                        }
                        return (
                            /* 组名就是一行纯文字：不要边框、底色、图标或胶囊按钮，直接落在组框左上角上方。
                             * 保留点击/拖动能力，但外观上不附加任何组件。 */
                            <button
                                key={frame.groupId}
                                ref={(element) => {
                                    if (element) groupLabelElsRef.current.set(frame.groupId, element);
                                    else groupLabelElsRef.current.delete(frame.groupId);
                                }}
                                type="button"
                                data-canvas-group-label={frame.groupId}
                                aria-label={`${frame.label} 菜单`}
                                title={onRenameGroup ? "点击弹出组工具栏，拖动可整组移动，双击重命名" : "点击弹出组工具栏，拖动可整组移动"}
                                className="pointer-events-auto absolute left-0 top-0 whitespace-nowrap"
                                style={{
                                    /* 首帧给个位置，随后由 syncScreenAnchors 逐帧直接写 transform */
                                    transform: `translate(${left}px, ${top}px)`,
                                    /* 文字样式全部内联：antd 的无层级 reset 会压掉 Tailwind 工具类 */
                                    color: theme.node.muted,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    lineHeight: 1.25,
                                    whiteSpace: "nowrap",
                                    background: "transparent",
                                    border: 0,
                                    padding: 0,
                                    margin: 0,
                                    cursor: "pointer",
                                }}
                                onPointerDown={(event) => {
                                    /* 按下会把指针捕获到画布（为了整组拖动），dblclick 因此到不了组名：在按下时自己判双击 */
                                    const last = groupLabelPressRef.current;
                                    const now = performance.now();
                                    groupLabelPressRef.current = { groupId: frame.groupId, at: now, x: event.clientX, y: event.clientY };
                                    if (onRenameGroup && event.button === 0 && last?.groupId === frame.groupId && now - last.at < 400 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 6) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        groupLabelPressRef.current = null;
                                        setEditingGroupId(frame.groupId);
                                        return;
                                    }
                                    handleGroupLabelPointerDown(event, frame);
                                }}
                                onClick={(event) => event.stopPropagation()}
                                onDoubleClick={(event) => {
                                    event.stopPropagation();
                                    if (onRenameGroup) setEditingGroupId(frame.groupId);
                                }}
                                onContextMenu={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                }}
                            >
                                {frame.label}
                            </button>
                        );
                    })}
                    {showSelectionToolbar && toolbarScreenPosition && !editingGroupId ? (
                        /* 外层只负责定位：transform 由同步器逐帧改写，内部工具栏尺寸恒定不随画布缩放 */
                        <div
                            ref={toolbarAnchorElRef}
                            data-canvas-selection-anchor
                            className="pointer-events-none absolute left-0 top-0"
                            style={{ transform: `translate(${toolbarScreenPosition.left}px, ${toolbarScreenPosition.top}px)` }}
                        >
                            <CanvasSelectionToolbar
                                anchor={{ left: 0, top: 0 }}
                                theme={theme}
                                themeName={themeName}
                                nodeIds={multiSelectionNodes.map((node) => node.id)}
                                groupId={selectionGroupId}
                                groupLabel={selectionGroupId ? groupLabels?.get(selectionGroupId) || null : null}
                                onGroup={onGroupNodes}
                                onUngroup={onUngroupNodes}
                                actions={selectionActions}
                            />
                        </div>
                    ) : null}
                </div>
            ) : null}
            {searchOpen ? (
                <CanvasSearchBar
                    theme={theme}
                    query={searchQuery}
                    total={searchMatches.length}
                    activeIndex={searchIndex}
                    focusNonce={searchFocusNonce}
                    onQueryChange={(value) => {
                        setSearchQuery(value);
                        setSearchIndex(-1);
                    }}
                    onStep={stepSearch}
                    onClose={closeSearch}
                />
            ) : null}
            {connection ? (
                <div
                    data-canvas-connection-knob
                    className="canvas-glass-knob pointer-events-none absolute z-[130] grid size-7 place-items-center rounded-full"
                    style={{
                        left: displayViewport.x + connection.world.x * displayViewport.k,
                        top: displayViewport.y + connection.world.y * displayViewport.k,
                        transform: `translate(-50%, -50%) scale(${knobScreenScale})`,
                        color: theme.node.text,
                    }}
                >
                    <Plus className="size-3" aria-hidden />
                </div>
            ) : null}
            {edgeCut ? (
                <button
                    type="button"
                    className="canvas-edge-cut-scissors pointer-events-auto absolute z-[130] grid size-9 place-items-center rounded-full border shadow-xl"
                    style={{ left: edgeCut.left, top: edgeCut.top, transform: "translate(-50%, -50%)", background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setEdgeCut(null);
                        onEdgeCut(edgeCut.connectionId);
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onPointerLeave={() => setEdgeCut(null)}
                    onContextMenu={(event) => event.stopPropagation()}
                    aria-label="切断参考"
                >
                    <Scissors className="size-5" aria-hidden />
                </button>
            ) : null}
            {minimapOpen || panMinimap ? <CanvasMiniMap nodes={visibleNodes} viewport={displayViewport} viewportSize={surfaceSize} theme={theme} onViewportPreview={previewMinimapViewport} onViewportCommit={commitMinimapViewport} syncRef={minimapSyncRef} /> : null}
        </div>
    );
}

const EMPTY_NODE_IDS = new Set<string>();
const EMPTY_RESOURCE_LABELS = new Map<string, CanvasResourceReference>();

/** 点阵层四周外扩的像素：≥ 最大网格间距（线框 32px × 最大缩放 5 = 160px），平移取模后边缘永远盖满 */
export const CANVAS_GRID_OVERSCAN_PX = 192;

/**
 * 点阵层的平移：层本身从 (-overscan, -overscan) 开始、background-position 固定 0 0，
 * 只需平移 ((viewport + overscan) mod gridSize)，图案就与原来 background-position = viewport 的效果逐像素一致。
 */
export function canvasGridOffset(x: number, y: number, gridSize: number) {
    const size = gridSize > 0 && Number.isFinite(gridSize) ? gridSize : 1;
    const wrap = (value: number) => (((value + CANVAS_GRID_OVERSCAN_PX) % size) + size) % size;
    return { x: wrap(x), y: wrap(y) };
}

function canvasGridTransform(x: number, y: number, gridSize: number) {
    const offset = canvasGridOffset(x, y, gridSize);
    return `translate3d(${offset.x}px, ${offset.y}px, 0)`;
}

function canvasGridSize(backgroundMode: CanvasBackgroundMode, scale: number) {
    /* 低缩放时不跟着缩：22px * 0.25 = 5.5px 间距会把点糊成一片灰雾 */
    if (scale < 0.5) return backgroundMode === "dots" ? 28 : 40;
    return backgroundMode === "dots" ? 22 * scale : 32 * scale;
}

function canvasGridImage(backgroundMode: CanvasBackgroundMode, theme: CanvasTheme, scale: number) {
    const dotRadius = Math.max(0.7, Math.min(1.5, scale));
    const dot = theme.canvas.dot;
    const line = theme.canvas.line;
    return backgroundMode === "dots" ? `radial-gradient(circle, ${dot} ${dotRadius}px, transparent ${dotRadius}px)` : `linear-gradient(${line} 1px, transparent 1px), linear-gradient(90deg, ${line} 1px, transparent 1px)`;
}

function canvasGridOpacity(scale: number) {
    return Math.max(0.28, Math.min(0.7, scale * 0.9));
}

/* 小地图节点配色：按类型区分，一眼能看出缩略图里哪块是图、哪块是视频 */
const MINIMAP_NODE_COLORS: Partial<Record<CanvasNodeType, string>> = {
    [CanvasNodeType.Image]: "#60a5fa",
    [CanvasNodeType.Video]: "#a78bfa",
    [CanvasNodeType.Audio]: "#34d399",
    [CanvasNodeType.Panorama]: "#22d3ee",
    [CanvasNodeType.Config]: "#e2671f",
    [CanvasNodeType.Text]: "#94a3b8",
};

function minimapNodeColor(type: CanvasNodeType, theme: CanvasTheme) {
    return MINIMAP_NODE_COLORS[type] ?? theme.node.muted;
}

function CanvasMiniMap({
    nodes,
    viewport,
    viewportSize,
    theme,
    onViewportPreview,
    onViewportCommit,
    syncRef,
}: {
    nodes: CanvasNodeData[];
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    theme: CanvasTheme;
    onViewportPreview: (viewport: ViewportTransform) => void;
    onViewportCommit: () => void;
    /** 平移/缩放过程中父级逐帧回调，用来直接搬橙色视口框，避免每帧 setState 拖垮整张画布的重渲染 */
    syncRef?: MutableRefObject<((viewport: ViewportTransform) => void) | null>;
}) {
    const width = Math.min(264, Math.max(184, viewportSize.width - 32));
    const height = Math.round(width * 0.62);
    const ref = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rectRef = useRef<HTMLDivElement>(null);
    /* 拖动小地图找视野时限制到约 30fps：这里每改一次 viewport 都会牵动主画布的视口 */
    const lastPreviewAtRef = useRef(0);
    const nodeBounds = useMemo(() => canvasNodesBounds(nodes), [nodes]);
    /** 当前这一次绘制的换算关系，拖动小地图时用它把屏幕坐标换回世界坐标 */
    const mapRef = useRef({ left: 0, top: 0, scale: 1, offsetX: 0, offsetY: 0 });

    /**
     * 按任意视口重绘整张小地图（点阵 + 节点 + 橙色视口框）。
     * 之所以做成命令式的一次函数：画布平移/缩放走的是直改 DOM 的性能路径、不触发 setState，
     * 小地图只能被动地跟着每一帧重画。这里只碰一个 canvas 和四个 style，不进入 React 渲染。
     * 世界范围取「节点包围盒 ∪ 当前视口」，视野移出节点区时视口框仍然留在小地图里。
     */
    const drawMap = useCallback(
        (next: ViewportTransform) => {
            const canvas = canvasRef.current;
            const viewportWorldRect = { x: -next.x / next.k, y: -next.y / next.k, width: viewportSize.width / next.k, height: viewportSize.height / next.k };
            const bounds = {
                left: Math.min(nodeBounds.left, viewportWorldRect.x),
                top: Math.min(nodeBounds.top, viewportWorldRect.y),
                right: Math.max(nodeBounds.right, viewportWorldRect.x + viewportWorldRect.width),
                bottom: Math.max(nodeBounds.bottom, viewportWorldRect.y + viewportWorldRect.height),
            };
            const worldWidth = Math.max(1, bounds.right - bounds.left);
            const worldHeight = Math.max(1, bounds.bottom - bounds.top);
            const scale = Math.min(width / worldWidth, height / worldHeight);
            const offsetX = (width - worldWidth * scale) / 2;
            const offsetY = (height - worldHeight * scale) / 2;
            mapRef.current = { left: bounds.left, top: bounds.top, scale, offsetX, offsetY };

            if (canvas) {
                const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
                const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
                const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
                if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
                if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
                const context = canvas.getContext("2d");
                if (context) {
                    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
                    context.clearRect(0, 0, width, height);

                    /* 底纹：跟画布一致的点阵，缩略图才像"一张画布"而不是浮在空白上的灰块 */
                    context.globalAlpha = 0.45;
                    context.fillStyle = theme.canvas.dot;
                    for (let gx = 6; gx < width; gx += 12) {
                        for (let gy = 6; gy < height; gy += 12) {
                            context.fillRect(gx, gy, 1, 1);
                        }
                    }

                    /* 节点：按类型着色 + 圆角，一眼能看出缩略图里哪块是图、哪块是视频 */
                    context.globalAlpha = 1;
                    for (const node of nodes) {
                        const x = offsetX + (node.position.x - bounds.left) * scale;
                        const y = offsetY + (node.position.y - bounds.top) * scale;
                        const w = Math.max(2.5, node.width * scale);
                        const h = Math.max(2.5, node.height * scale);
                        context.fillStyle = minimapNodeColor(node.type, theme);
                        context.beginPath();
                        context.roundRect(x, y, w, h, Math.min(2.5, w / 2, h / 2));
                        context.fill();
                    }
                }
            }

            const element = rectRef.current;
            if (element) {
                element.style.left = `${offsetX + (viewportWorldRect.x - bounds.left) * scale}px`;
                element.style.top = `${offsetY + (viewportWorldRect.y - bounds.top) * scale}px`;
                element.style.width = `${Math.max(6, viewportWorldRect.width * scale)}px`;
                element.style.height = `${Math.max(6, viewportWorldRect.height * scale)}px`;
            }
        },
        [height, nodeBounds, nodes, theme, viewportSize.height, viewportSize.width, width],
    );

    /* 提交（松手 / 滚轮停）后的正常重绘。layout effect：避免首帧视口框闪在左上角 */
    useLayoutEffect(() => {
        drawMap(viewport);
    }, [drawMap, viewport]);

    /* 交互过程中父级逐帧调用；滚轮缩放时这里会连比例尺一起重算，橙色框跟着放大缩小 */
    useEffect(() => {
        if (!syncRef) return;
        syncRef.current = drawMap;
        return () => {
            syncRef.current = null;
        };
    }, [drawMap, syncRef]);

    const update = (event: ReactPointerEvent<HTMLDivElement>) => {
        const rect = ref.current?.getBoundingClientRect();
        if (!rect) return;
        const now = performance.now();
        if (now - lastPreviewAtRef.current < 32) return;
        lastPreviewAtRef.current = now;
        const map = mapRef.current;
        const world = { x: (event.clientX - rect.left - map.offsetX) / map.scale + map.left, y: (event.clientY - rect.top - map.offsetY) / map.scale + map.top };
        onViewportPreview({ x: viewportSize.width / 2 - world.x * viewport.k, y: viewportSize.height / 2 - world.y * viewport.k, k: viewport.k });
    };
    const finishDrag = () => {
        if (!dragging) return;
        setDragging(false);
        onViewportCommit();
    };
    return (
        <div
            data-canvas-minimap
            data-canvas-no-zoom
            className="canvas-minimap absolute bottom-20 left-3 z-50 overflow-hidden rounded-[14px] backdrop-blur-xl sm:bottom-24 sm:left-5"
            style={{ width, height, background: theme.toolbar.panel, border: `1px solid ${theme.toolbar.border}` }}
        >
            <div
                ref={ref}
                className="relative h-full w-full cursor-crosshair"
                onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDragging(true);
                    update(event);
                }}
                onPointerMove={(event) => {
                    if (dragging) update(event);
                }}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
            >
                <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 block h-full w-full" aria-hidden="true" />
                <div
                    ref={rectRef}
                    className="canvas-minimap-viewport pointer-events-none absolute rounded-[4px]"
                    style={{
                        /* 位置与尺寸由 drawMap 命令式写入：交互过程中要逐帧跟着视口走 */
                        border: "1.5px solid #e2671f",
                        background: "rgba(226,103,31,.1)",
                        boxShadow: "0 0 0 1px rgba(255,255,255,.55), 0 0 8px rgba(226,103,31,.35)",
                    }}
                />
            </div>
        </div>
    );
}

/** 组标题内联改名（D3）：Enter / 失焦提交，Esc 取消；空名 = 恢复默认「组 N」。按键不冒泡到画布 */
function GroupNameInput({ elementRef, initial, transform, theme, onDone }: { elementRef: (element: HTMLInputElement | null) => void; initial: string; transform: string; theme: CanvasTheme; onDone: (value: string | null) => void }) {
    const inputRef = useRef<HTMLInputElement | null>(null);
    const doneRef = useRef(false);
    useLayoutEffect(() => {
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
    }, []);
    const finish = (commit: boolean) => {
        if (doneRef.current) return;
        doneRef.current = true;
        onDone(commit ? inputRef.current?.value.replace(/\s+/g, " ").trim() ?? "" : null);
    };
    return (
        <input
            ref={(element) => {
                inputRef.current = element;
                elementRef(element);
            }}
            data-canvas-group-name-input
            data-canvas-no-drag
            aria-label="组名称"
            defaultValue={initial}
            maxLength={GROUP_NAME_MAX_LENGTH}
            className="pointer-events-auto absolute left-0 top-0 rounded-md border px-1.5 outline-none"
            style={{ transform, marginTop: -4, height: 22, width: 180, fontSize: 11, fontWeight: 600, color: theme.node.text, background: theme.toolbar.panel, borderColor: theme.node.activeStroke }}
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
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
        />
    );
}
