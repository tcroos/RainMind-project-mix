"use client";

import { Component, type ErrorInfo, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Globe2, ImageIcon, List, Music2, Settings2, Video } from "lucide-react";
import { nanoid } from "nanoid";

import { canvasZ } from "@/lib/canvas-layers";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { getNodeSpec } from "../constants";
import { CanvasMenuPortal, canvasMenuViewport, placeCanvasMenu, stopCanvasMenuEventPropagation, type CanvasMenuPlacement } from "../components/canvas-floating-menu";
// 副作用导入：页面一加载就开始记录用户对 Agent 呼吸球的点击，Agent 面板据此区分「用户点开」和「自动展开」
import "../components/canvas-agent-panel-preference";
import { CanvasNodeType, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type ConnectionHandle, type Position } from "../types";

export type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

export type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
    sourceNodeIds?: string[];
};

export type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
};

export type CanvasCreatableNodeType = CanvasNodeType.Image | CanvasNodeType.Panorama | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio;

export type CanvasHistoryEntry = Pick<CanvasClipboard, "nodes" | "connections"> & {
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
};

export type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

export const VIDEO_NODE_MAX_WIDTH = 640;
export const VIDEO_NODE_MAX_HEIGHT = 640;
export const CANVAS_DROP_NODE_OFFSET = 48;
export const CONNECTION_HANDLE_HIT_RADIUS = 40;
export const CONNECTION_NODE_HIT_PADDING = 32;
export const NODE_STATUS_IDLE = "idle" as const;
export const NODE_STATUS_LOADING = "loading" as const;
export const NODE_STATUS_SUCCESS = "success" as const;
export const NODE_STATUS_ERROR = "error" as const;
export const NODE_STATUS_CANCELLED = "cancelled" as const;
export const NODE_STATUS_NEEDS_REVIEW = "needs_review" as const;
export const IMAGE_PROMPT_REVERSE_PRESET = `请根据参考图片反推一段适合用于 AI 生图的提示词。

要求：
1. 只输出提示词正文，不要解释。
2. 覆盖主体、构图、风格、光线、色彩、材质、镜头和氛围。
3. 尽量写成可直接用于生图模型的完整提示词。`;

export function createCanvasNode(type: CanvasNodeType, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    const spec = getNodeSpec(type);
    const id = `${type}-${nanoid()}`;

    return {
        id,
        type,
        title: spec.title,
        position: {
            x: position.x - spec.width / 2,
            y: position.y - spec.height / 2,
        },
        width: spec.width,
        height: spec.height,
        metadata: { ...spec.metadata, ...metadata },
    };
}

export function CanvasRefreshShell() {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <main className="relative h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.backdrop, color: theme.node.text }}>
            <div role="status" className="absolute inset-0 z-[100] flex flex-col items-center justify-center gap-4" style={{ background: theme.canvas.backdrop }}>
                <span className="size-8 animate-spin rounded-full border-2 border-current border-t-transparent" />
                <span className="text-sm">项目正在加载中...</span>
            </div>
            <div
                className="absolute inset-0 opacity-60"
                style={{
                    backgroundImage: `radial-gradient(circle, ${theme.canvas.dot} 1px, transparent 1px)`,
                    backgroundSize: "28px 28px",
                }}
            />

            <div className="absolute bottom-5 left-1/2 z-50 flex h-14 -translate-x-1/2 items-center gap-1 rounded-xl border px-2 shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-hidden="true">
                {Array.from({ length: 7 }).map((_, index) => (
                    <div key={index} className="size-8 rounded-md bg-current opacity-10" />
                ))}
            </div>

            <div className="absolute bottom-24 left-6 z-50 h-40 w-[240px] rounded-lg border shadow-2xl backdrop-blur-sm" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-hidden="true">
                <div className="absolute left-7 top-7 h-5 w-12 rounded-sm bg-current opacity-10" />
                <div className="absolute left-28 top-16 h-6 w-16 rounded-sm bg-current opacity-10" />
                <div className="absolute bottom-7 left-16 h-8 w-20 rounded-sm bg-current opacity-10" />
                <div className="absolute inset-5 rounded border border-current opacity-15" />
            </div>

            <div className="absolute bottom-5 left-5 z-50 flex h-14 w-[260px] items-center gap-2 rounded-xl border px-2 shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-hidden="true">
                <div className="size-8 rounded-md bg-current opacity-10" />
                <div className="size-8 rounded-md bg-current opacity-10" />
                <div className="h-1 flex-1 rounded-full bg-current opacity-10" />
                <div className="h-4 w-10 rounded bg-current opacity-10" />
                <div className="size-8 rounded-md bg-current opacity-10" />
            </div>
        </main>
    );
}

/** 新建菜单按 300px 的原布局整体缩到 70%（不压窄宽度，避免文案被截断），挂到 body 后不再随画布缩放 */
export const CANVAS_CREATE_MENU_SCALE = 0.7;
const CANVAS_CREATE_MENU_WIDTH = 300;

type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

/**
 * 锚在画布坐标上的浮动菜单：在世界层里放一个 0 尺寸锚点读出屏幕坐标，菜单本身 portal 到 body，
 * 用 `--canvas-z-menu` 定层，位置夹在顶栏下沿与 Dock 上沿之间、左右夹视口（见 placeCanvasMenu）。
 */
function CanvasAnchoredCreateMenu({ position, theme, dataAttribute, children }: { position: Position; theme: CanvasTheme; dataAttribute: "data-canvas-node-create-menu" | "data-connection-create-menu"; children: ReactNode }) {
    const anchorRef = useRef<HTMLSpanElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const [placement, setPlacement] = useState<CanvasMenuPlacement | null>(null);
    useLayoutEffect(() => {
        const anchor = anchorRef.current;
        const menu = menuRef.current;
        if (!anchor || !menu) return;
        const update = () => {
            const anchorRect = anchor.getBoundingClientRect();
            const size = { width: CANVAS_CREATE_MENU_WIDTH * CANVAS_CREATE_MENU_SCALE, height: menu.scrollHeight * CANVAS_CREATE_MENU_SCALE };
            setPlacement(placeCanvasMenu({ x: anchorRect.left, y: anchorRect.top }, size, canvasMenuViewport()));
        };
        update();
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, [position.x, position.y]);

    return (
        <>
            <span ref={anchorRef} aria-hidden="true" data-canvas-menu-anchor className="pointer-events-none absolute size-0" style={{ left: position.x, top: position.y }} />
            <CanvasMenuPortal>
                <div
                    ref={menuRef}
                    {...{ [dataAttribute]: "" }}
                    data-canvas-floating-menu
                    data-placement={placement?.flipped ? "top" : "bottom"}
                    className="canvas-floating-menu pointer-events-auto fixed overflow-y-auto overscroll-contain rounded-[18px] border p-3 shadow-2xl"
                    style={{
                        left: placement?.x ?? 0,
                        top: placement?.y ?? 0,
                        visibility: placement ? undefined : "hidden",
                        width: CANVAS_CREATE_MENU_WIDTH,
                        maxHeight: placement ? placement.maxHeight / CANVAS_CREATE_MENU_SCALE : undefined,
                        transform: `scale(${CANVAS_CREATE_MENU_SCALE})`,
                        transformOrigin: "0 0",
                        zIndex: canvasZ("menu"),
                        background: theme.node.panel,
                        borderColor: theme.node.stroke,
                        color: theme.node.text,
                    }}
                    {...stopCanvasMenuEventPropagation}
                >
                    {children}
                </div>
            </CanvasMenuPortal>
        </>
    );
}

function CreateMenuHeader({ theme, title, onClose }: { theme: CanvasTheme; title: string; onClose: () => void }) {
    return (
        <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                {title}
            </span>
            <button
                type="button"
                className="grid size-7 place-items-center rounded-lg text-base opacity-55 transition hover:opacity-100"
                onClick={onClose}
                onMouseEnter={(event) => (event.currentTarget.style.background = theme.node.fill)}
                onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
                aria-label="关闭"
            >
                ×
            </button>
        </div>
    );
}

export function NodeCreateMenuOptions({ theme, onCreate, onClose, onUpload }: { theme: CanvasTheme; onCreate: (type: CanvasCreatableNodeType) => void; onClose: () => void; onUpload: () => void }) {
    return (
        <>
            <CreateMenuHeader theme={theme} title="新建节点" onClose={onClose} />
            <div className="grid gap-1">
                <ConnectionCreateOption theme={theme} icon={<ImageIcon className="size-5" />} title="上传" description="选择图片、视频或音频" onClick={onUpload} />
                <ConnectionCreateOption theme={theme} icon={<ImageIcon className="size-5" />} title="图片" onClick={() => onCreate(CanvasNodeType.Image)} />
                <ConnectionCreateOption theme={theme} icon={<Video className="size-5" />} title="视频" onClick={() => onCreate(CanvasNodeType.Video)} />
                <ConnectionCreateOption theme={theme} icon={<List className="size-5" />} title="文字" description="脚本、广告词、品牌文案" onClick={() => onCreate(CanvasNodeType.Text)} />
                <ConnectionCreateOption theme={theme} icon={<Music2 className="size-5" />} title="音频" onClick={() => onCreate(CanvasNodeType.Audio)} />
                <ConnectionCreateOption theme={theme} icon={<Globe2 className="size-5" />} title="全景图" description="生成 2:1 环境全景" onClick={() => onCreate(CanvasNodeType.Panorama)} />
            </div>
        </>
    );
}

/** scale 仍保留在签名里（调用方未改），菜单挂到 body 后不再需要按画布缩放反算 */
export function NodeCreateMenu({ position, onCreate, onClose, onUpload }: { position: Position; scale?: number; onCreate: (type: CanvasCreatableNodeType) => void; onClose: () => void; onUpload: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <CanvasAnchoredCreateMenu position={position} theme={theme} dataAttribute="data-canvas-node-create-menu">
            <NodeCreateMenuOptions theme={theme} onCreate={onCreate} onClose={onClose} onUpload={onUpload} />
        </CanvasAnchoredCreateMenu>
    );
}

export function ConnectionCreateMenuOptions({ theme, onCreate, onClose }: { theme: CanvasTheme; onCreate: (type: CanvasCreatableNodeType) => void; onClose: () => void }) {
    return (
        <>
            <CreateMenuHeader theme={theme} title="引用该节点生成" onClose={onClose} />
            <div className="grid gap-1">
                <ConnectionCreateOption theme={theme} icon={<Video className="size-5" />} title="视频生成" onClick={() => onCreate(CanvasNodeType.Video)} />
                <ConnectionCreateOption theme={theme} icon={<ImageIcon className="size-5" />} title="图片生成" onClick={() => onCreate(CanvasNodeType.Image)} />
                <ConnectionCreateOption theme={theme} icon={<Music2 className="size-5" />} title="音频参考" onClick={() => onCreate(CanvasNodeType.Audio)} />
                <ConnectionCreateOption theme={theme} icon={<List className="size-5" />} title="文字生成" description="脚本、广告词、品牌文案" onClick={() => onCreate(CanvasNodeType.Text)} />
                <ConnectionCreateOption theme={theme} icon={<Globe2 className="size-5" />} title="全景生成" description="生成 2:1 环境全景" onClick={() => onCreate(CanvasNodeType.Panorama)} />
                <ConnectionCreateOption theme={theme} icon={<Settings2 className="size-5" />} title="配置节点" description="模型、尺寸、数量和输入顺序" onClick={() => onCreate(CanvasNodeType.Config)} />
            </div>
        </>
    );
}

export function ConnectionCreateMenu({ pending, onCreate, onClose }: { pending: PendingConnectionCreate; scale?: number; onCreate: (type: CanvasCreatableNodeType) => void; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <CanvasAnchoredCreateMenu position={pending.position} theme={theme} dataAttribute="data-connection-create-menu">
            <ConnectionCreateMenuOptions theme={theme} onCreate={onCreate} onClose={onClose} />
        </CanvasAnchoredCreateMenu>
    );
}

export class CanvasConnectionMenuErrorBoundary extends Component<{ children: ReactNode; onClose: () => void }, { hasError: boolean }> {
    state = { hasError: false };

    static getDerivedStateFromError() {
        return { hasError: true };
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error("Canvas connection-create menu failed", error, info.componentStack);
    }

    render() {
        if (this.state.hasError) {
            return (
                <div role="alert" className="pointer-events-auto absolute rounded-lg border bg-white p-3 text-sm text-red-700 shadow-lg" style={{ zIndex: canvasZ("menu") }}>
                    <span>连线菜单暂时不可用</span>
                    <button type="button" className="ml-3 underline" onClick={this.props.onClose}>
                        关闭
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}

export function ConnectionCreateOption({ theme, icon, title, description, onClick }: { theme: CanvasTheme; icon: React.ReactNode; title: string; description?: string; onClick?: () => void }) {
    return (
        <button
            type="button"
            className="group flex h-16 w-full cursor-pointer items-center gap-3 rounded-2xl px-3 text-left transition-colors duration-150"
            style={{ color: theme.node.text }}
            onClick={onClick}
            onMouseEnter={(event) => (event.currentTarget.style.background = theme.node.fill)}
            onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
        >
            {/* 尺寸与字号沿用调好的原值，只把图标底换成中性玻璃 */}
            <span className="canvas-glass-tile grid size-11 shrink-0 place-items-center rounded-xl [&_svg]:size-5" style={{ color: theme.node.subtleText }}>
                {icon}
            </span>
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-base font-semibold leading-5">{title}</span>
                {description ? (
                    <span className="mt-1 block truncate text-sm" style={{ color: theme.node.muted }}>
                        {description}
                    </span>
                ) : null}
            </span>
        </button>
    );
}
