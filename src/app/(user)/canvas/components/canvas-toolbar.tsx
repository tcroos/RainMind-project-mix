import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Segmented, Switch } from "antd";
import { CircleDot, Download, Ellipsis, Eraser, FolderOpen, Globe2, Grid2x2, Hand, Image as ImageIcon, Info, Keyboard, Moon, MousePointer2, Music2, Palette, Redo2, Settings2, Square, Sun, Trash2, Type, Undo2, Upload, Video, Workflow } from "lucide-react";

import { canvasThemes, type CanvasBackgroundMode, type CanvasColorTheme, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { CANVAS_DOCK_ITEMS, CANVAS_TOUCH_LAYOUT_QUERY, planCanvasBottomBar, type CanvasBottomBarPlan, type CanvasDockItemId } from "../utils/canvas-dock-layout";
import type { CanvasInteractionMode } from "./canvas-surface";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type DockAction = {
    label: string;
    icon: ReactNode;
    onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
    disabled?: boolean;
    danger?: boolean;
    active?: boolean;
};

function sameLayout(a: CanvasBottomBarPlan, b: CanvasBottomBarPlan) {
    return a.left === b.left && a.maxWidth === b.maxWidth && a.visible.join() === b.visible.join();
}

export function CanvasToolbar({
    selectedCount,
    selectedMediaCount,
    selectedMediaDownloadPending,
    canUndo,
    canRedo,
    agentOpen,
    backgroundMode,
    interactionMode,
    showImageInfo,
    onAddImage,
    onAddPanorama,
    onAddVideo,
    onAddAudio,
    onAddText,
    onUndo,
    onRedo,
    onUpload,
    onDownloadSelectedMedia,
    onDelete,
    onClear,
    onInteractionModeChange,
    onBackgroundModeChange,
    onShowImageInfoChange,
    onOpenAssets,
    onAutoLayout,
    onToggleAgent,
    onOpenShortcuts,
}: {
    selectedCount: number;
    selectedMediaCount: number;
    selectedMediaDownloadPending: boolean;
    canUndo: boolean;
    canRedo: boolean;
    agentOpen?: boolean;
    backgroundMode: CanvasBackgroundMode;
    interactionMode: CanvasInteractionMode;
    showImageInfo: boolean;
    onAddImage: () => void;
    onAddPanorama: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddText: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onDownloadSelectedMedia: () => void;
    onDelete: () => void;
    onClear: () => void;
    onInteractionModeChange: (mode: CanvasInteractionMode) => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
    onShowImageInfoChange: (show: boolean) => void;
    onOpenAssets: () => void;
    onAutoLayout: () => void;
    onToggleAgent?: () => void;
    onOpenShortcuts?: () => void;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const rowRef = useRef<HTMLDivElement>(null);
    const orbRef = useRef<HTMLSpanElement>(null);
    const colorTheme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const theme = canvasThemes[colorTheme];
    const [hovered, setHovered] = useState<string | null>(null);
    const [tipX, setTipX] = useState(0);
    const [appearanceOpen, setAppearanceOpen] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);
    const [panelX, setPanelX] = useState(0);
    const [moreX, setMoreX] = useState(0);
    const [touch, setTouch] = useState(false);
    const [layout, setLayout] = useState<CanvasBottomBarPlan | null>(null);
    const [fade, setFade] = useState({ start: false, end: false });
    const hasOrb = Boolean(onToggleAgent);
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: colorTheme === "dark" ? "0 10px 30px rgba(0,0,0,.24)" : "0 10px 28px rgba(15,23,42,.08)" };
    const hoverStyle = { background: theme.toolbar.itemHover, color: theme.toolbar.activeText };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };
    const tip = hovered ? toolLabel(hovered) : "";
    const modeId = interactionMode === "pan" ? "tool-pan-mode" : "tool-select-mode";
    const hasSelection = selectedCount > 0;
    const hasMedia = selectedMediaCount > 0;

    // 触屏布局和 global-canvas-responsive.css 用同一条媒体查询
    useEffect(() => {
        if (typeof window === "undefined" || !window.matchMedia) return;
        const query = window.matchMedia(CANVAS_TOUCH_LAYOUT_QUERY);
        const sync = () => setTouch(query.matches);
        sync();
        query.addEventListener("change", sync);
        return () => query.removeEventListener("change", sync);
    }, []);

    // 量车道：容器宽、缩放控件右缘、呼吸球左缘；任一变化都重算 Dock 的位置和收纳
    useIsomorphicLayoutEffect(() => {
        const row = rowRef.current;
        if (!row) return;
        const container = row.closest<HTMLElement>("[data-canvas-toolbar]")?.parentElement || null;
        const zoom = container ? Array.from(container.children).find((child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains("canvas-zoom-controls")) || null : null;
        const recompute = () => {
            const rowBox = row.getBoundingClientRect();
            if (!rowBox.width) return;
            let zoomRight: number | null = null;
            const zoomBox = zoom?.getBoundingClientRect();
            // 只有和 Dock 同一行时缩放控件才挤占车道（移动端它在上面一行）
            if (zoomBox && zoomBox.width && zoomBox.bottom > rowBox.top + 4 && zoomBox.top < rowBox.bottom - 4) zoomRight = zoomBox.right - rowBox.left;
            const orbBox = orbRef.current?.getBoundingClientRect();
            const orbLeft = orbBox && orbBox.width ? orbBox.left - rowBox.left : null;
            const next = planCanvasBottomBar({ containerWidth: rowBox.width, touch, zoomRight, orbLeft, hasOrb });
            setLayout((current) => (current && sameLayout(current, next) ? current : next));
        };
        recompute();
        if (typeof ResizeObserver === "undefined") {
            window.addEventListener("resize", recompute);
            return () => window.removeEventListener("resize", recompute);
        }
        const observer = new ResizeObserver(recompute);
        observer.observe(row);
        if (zoom) observer.observe(zoom);
        if (orbRef.current) observer.observe(orbRef.current);
        window.addEventListener("resize", recompute);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", recompute);
        };
    }, [touch, hasOrb]);

    // 实在挤不下还要横向滚动时（极窄屏兜底），两端按滚动位置加渐隐
    useIsomorphicLayoutEffect(() => {
        const dock = wrapRef.current;
        if (!dock) return;
        const sync = () => {
            const overflow = dock.scrollWidth - dock.clientWidth > 1;
            const start = overflow && dock.scrollLeft > 1;
            const end = overflow && dock.scrollLeft + dock.clientWidth < dock.scrollWidth - 1;
            setFade((current) => (current.start === start && current.end === end ? current : { start, end }));
        };
        sync();
        dock.addEventListener("scroll", sync, { passive: true });
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
        observer?.observe(dock);
        return () => {
            dock.removeEventListener("scroll", sync);
            observer?.disconnect();
        };
    }, [layout]);

    useEffect(() => {
        if (!appearanceOpen && !moreOpen) return;
        const closeOnOutside = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && (target.closest(".canvas-appearance-panel") || target.closest(".canvas-dock-more-panel") || target.closest(".canvas-toolbar-dock"))) return;
            setAppearanceOpen(false);
            setMoreOpen(false);
        };
        window.addEventListener("pointerdown", closeOnOutside);
        return () => window.removeEventListener("pointerdown", closeOnOutside);
    }, [appearanceOpen, moreOpen]);

    const visible = new Set<CanvasDockItemId>(layout ? layout.visible : CANVAS_DOCK_ITEMS.map((item) => item.id));
    const overflow = layout ? layout.overflow : [];
    const shared = { hovered, hoverStyle, activeStyle, wrapRef, onTipX: setTipX, onHover: setHovered };

    const openAppearance = (anchor: HTMLElement) => {
        setPanelX(getTipX(wrapRef.current, anchor));
        setMoreOpen(false);
        setAppearanceOpen((value) => !value);
    };

    const actions: Record<Exclude<CanvasDockItemId, "tool-mode" | "tool-download">, DockAction> = {
        "tool-undo": { label: "撤销", icon: <Undo2 className="size-4.5" />, disabled: !canUndo, onClick: onUndo },
        "tool-redo": { label: "重做", icon: <Redo2 className="size-4.5" />, disabled: !canRedo, onClick: onRedo },
        "tool-style": { label: "画布外观", icon: <Palette className="size-4.5" />, active: appearanceOpen, onClick: (event) => openAppearance(event.currentTarget) },
        "tool-video": { label: "视频", icon: <Video className="size-4.5" />, onClick: onAddVideo },
        "tool-image": { label: "图片", icon: <ImageIcon className="size-4.5" />, onClick: onAddImage },
        "tool-text": { label: "文字", icon: <Type className="size-4.5" />, onClick: onAddText },
        "tool-audio": { label: "音频", icon: <Music2 className="size-4.5" />, onClick: onAddAudio },
        "tool-panorama": { label: "全景图", icon: <Globe2 className="size-4.5" />, onClick: onAddPanorama },
        "tool-upload": { label: "上传素材", icon: <Upload className="size-4.5" />, onClick: onUpload },
        "tool-assets": { label: "资产", icon: <FolderOpen className="size-4.5" />, onClick: onOpenAssets },
        "tool-auto-layout": { label: "一键整理画布", icon: <Workflow className="size-4.5" />, onClick: onAutoLayout },
        "tool-delete": { label: hasSelection ? "删除选中" : "删除选中（先选择节点）", icon: <Trash2 className="size-4.5" />, disabled: !hasSelection, danger: true, onClick: onDelete },
        "tool-shortcuts": { label: "快捷键", icon: <Keyboard className="size-4.5" />, disabled: !onOpenShortcuts, onClick: onOpenShortcuts },
        "tool-clear": { label: "清空画布", icon: <Eraser className="size-4.5" />, danger: true, onClick: onClear },
    };

    const dockChildren: ReactNode[] = [];
    let lastGroup: number | null = null;
    for (const item of CANVAS_DOCK_ITEMS) {
        if (!visible.has(item.id)) continue;
        if (!touch && lastGroup !== null && item.group !== lastGroup) dockChildren.push(<Divider key={`divider-${item.id}`} theme={theme} />);
        lastGroup = item.group;
        if (item.id === "tool-mode") {
            dockChildren.push(
                <ToolbarButton key={item.id} id={modeId} label={interactionMode === "pan" ? "切换到框选模式" : "切换到小手模式"} primary {...shared} onClick={() => onInteractionModeChange(interactionMode === "pan" ? "select" : "pan")}>
                    {interactionMode === "pan" ? <Hand className="size-4.5" /> : <MousePointer2 className="size-4.5" />}
                </ToolbarButton>,
            );
            continue;
        }
        if (item.id === "tool-download") {
            const downloadLabel = hasMedia ? `批量下载 ${selectedMediaCount} 个图片或视频` : "下载所选素材（先选择图片或视频）";
            dockChildren.push(
                <Button
                    key={item.id}
                    type="text"
                    data-canvas-batch-download
                    data-canvas-batch-download-count={selectedMediaCount}
                    aria-label={downloadLabel}
                    title={downloadLabel}
                    disabled={!hasMedia}
                    className="canvas-toolbar-batch-download !flex !h-8 !w-[52px] !min-w-[52px] !items-center !justify-center !gap-1 !rounded-md !px-1.5 !text-xs !font-medium"
                    style={hasMedia ? { background: theme.node.action, borderColor: theme.node.action, color: theme.node.actionText } : { color: theme.toolbar.item, opacity: 0.35 }}
                    icon={<Download className="size-4" />}
                    loading={selectedMediaDownloadPending}
                    onClick={onDownloadSelectedMedia}
                >
                    {hasMedia ? <span aria-hidden="true">{formatBatchDownloadCount(selectedMediaCount)}</span> : null}
                </Button>,
            );
            continue;
        }
        const action = actions[item.id];
        dockChildren.push(
            <ToolbarButton key={item.id} id={item.id} label={action.label} active={action.active} disabled={action.disabled} danger={action.danger} {...shared} onClick={action.onClick}>
                {action.icon}
            </ToolbarButton>,
        );
    }
    if (overflow.length) {
        if (!touch) dockChildren.push(<Divider key="divider-more" theme={theme} />);
        dockChildren.push(
            <ToolbarButton
                key="tool-more"
                id="tool-more"
                label="更多工具"
                active={moreOpen}
                {...shared}
                onClick={(event) => {
                    // 菜单 188px 宽，按钮靠边时把菜单夹回容器内
                    const rowWidth = rowRef.current?.getBoundingClientRect().width || 0;
                    const x = getTipX(wrapRef.current, event.currentTarget);
                    setMoreX(rowWidth ? Math.min(Math.max(x, 94 + 12), rowWidth - 94 - 12) : x);
                    setAppearanceOpen(false);
                    setMoreOpen((value) => !value);
                }}
            >
                <Ellipsis className="size-4.5" />
            </ToolbarButton>,
        );
    }

    const dockPosition: CSSProperties = layout ? { left: layout.left, maxWidth: layout.maxWidth } : { left: "50%", transform: "translateX(-50%)", maxWidth: "calc(100% - 24px)" };

    return (
        <div data-canvas-toolbar data-dock-layout={touch ? "touch" : "desktop"} data-dock-collapsed={overflow.length ? "true" : "false"} className="canvas-toolbar-dock-wrap pointer-events-none absolute bottom-5 left-0 right-0 z-[51]">
            <div ref={rowRef} className="canvas-toolbar-dock-row relative h-[62px] w-full">
                {tip ? <DockTip label={tip} x={tipX} theme={theme} /> : null}
                <div
                    ref={wrapRef}
                    data-fade-start={fade.start ? "true" : "false"}
                    data-fade-end={fade.end ? "true" : "false"}
                    className={`canvas-toolbar-dock thin-scrollbar pointer-events-auto absolute top-[3px] flex h-[58px] items-center gap-1.5 overflow-x-auto rounded-[22px] border px-2.5 backdrop-blur [&>*]:shrink-0`}
                    style={{ ...dockStyle, ...dockPosition }}
                >
                    {dockChildren}
                </div>
                {/* Agent 呼吸球：钉在右下角（和左下的缩放控件对称），Dock 在两者之间的车道里居中 */}
                {onToggleAgent ? (
                    <span ref={orbRef} className="canvas-toolbar-orb pointer-events-auto absolute right-5 top-0 inline-flex shrink-0 transition-transform duration-300 hover:scale-105">
                        <span className="canvas-agent-orb-shell">
                            <button
                                type="button"
                                data-open={agentOpen ? "true" : "false"}
                                className="canvas-agent-orb focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-500)]/50"
                                onClick={onToggleAgent}
                                aria-label={agentOpen ? "关闭 Agent 对话" : "打开 Agent 对话"}
                                aria-expanded={agentOpen}
                                title="Agent 画布助手"
                            >
                                <span aria-hidden="true" />
                                <span aria-hidden="true" />
                                <span aria-hidden="true" />
                            </button>
                        </span>
                    </span>
                ) : null}
            </div>

            {moreOpen && overflow.length ? (
                <div
                    role="menu"
                    aria-label="更多工具"
                    className="canvas-dock-more-panel pointer-events-auto absolute bottom-[72px] z-30 w-[188px] -translate-x-1/2 rounded-xl border p-1.5 shadow-xl backdrop-blur"
                    style={{ left: moreX || "50%", background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
                >
                    {overflow.map((id) => {
                        if (id === "tool-mode") return null;
                        /* 窄画布下「下载所选」也可能收进来（第 20 条：常驻位让给新建图片/视频/文字） */
                        const action: DockAction =
                            id === "tool-download"
                                ? {
                                      label: hasMedia ? `批量下载 ${selectedMediaCount} 个图片或视频` : "下载所选素材（先选择图片或视频）",
                                      icon: <Download className="size-4.5" />,
                                      disabled: !hasMedia || selectedMediaDownloadPending,
                                      onClick: onDownloadSelectedMedia,
                                  }
                                : actions[id];
                        return (
                            <button
                                key={id}
                                type="button"
                                role="menuitem"
                                disabled={action.disabled}
                                className="canvas-dock-more-item flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition disabled:cursor-not-allowed disabled:opacity-40"
                                style={{ color: action.danger ? theme.node.danger : theme.toolbar.item }}
                                onClick={(event) => {
                                    if (id === "tool-style") {
                                        setPanelX(moreX);
                                        setMoreOpen(false);
                                        setAppearanceOpen(true);
                                        return;
                                    }
                                    setMoreOpen(false);
                                    action.onClick?.(event);
                                }}
                            >
                                <span className="inline-flex size-4.5 items-center justify-center [&>svg]:size-4">{action.icon}</span>
                                <span className="truncate">{action.label}</span>
                            </button>
                        );
                    })}
                </div>
            ) : null}

            {appearanceOpen ? (
                <div
                    className="canvas-appearance-panel pointer-events-auto absolute bottom-[72px] z-30 w-[262px] -translate-x-1/2 rounded-xl border p-2.5 shadow-xl backdrop-blur"
                    style={{ left: panelX || "50%", background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
                >
                    <div className="px-1 pb-2 text-sm font-medium opacity-65">画布外观</div>
                    <button type="button" className="mb-2 w-full rounded-lg px-2 py-2 text-left text-xs hover:opacity-75" style={{ background: theme.toolbar.itemHover, color: theme.toolbar.item }} onClick={() => onInteractionModeChange("select")}>
                        恢复默认框选模式
                    </button>
                    <div className="px-1 pb-1.5 text-[11px] font-medium opacity-50">网格样式</div>
                    <Segmented
                        className="w-full !p-1 [&_.ant-segmented-group]:!flex [&_.ant-segmented-item]:!min-h-8 [&_.ant-segmented-item]:!flex-1 [&_.ant-segmented-item-label]:!min-h-8 [&_.ant-segmented-item-label]:!leading-8"
                        value={backgroundMode}
                        onChange={(value) => onBackgroundModeChange(value as CanvasBackgroundMode)}
                        options={[
                            {
                                value: "dots",
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <CircleDot className="size-4" />点
                                    </span>
                                ),
                            },
                            {
                                value: "lines",
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <Grid2x2 className="size-4" />线
                                    </span>
                                ),
                            },
                            {
                                value: "blank",
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <Square className="size-4" />
                                        空白
                                    </span>
                                ),
                            },
                        ]}
                    />
                    <div className="mt-3 flex items-center justify-between gap-3 rounded-lg px-1.5 py-1">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium opacity-65">
                            <Info className="size-3.5" />
                            图片信息
                        </span>
                        <Switch size="small" checked={showImageInfo} onChange={onShowImageInfoChange} />
                    </div>
                </div>
            ) : null}
        </div>
    );
}

function ToolbarButton({
    id,
    label,
    active,
    hovered,
    activeStyle,
    hoverStyle,
    wrapRef,
    onTipX,
    onHover,
    onClick,
    disabled = false,
    danger = false,
    primary = false,
    children,
}: {
    id: string;
    label: string;
    active?: boolean;
    hovered: string | null;
    activeStyle?: CSSProperties;
    hoverStyle: CSSProperties;
    wrapRef: RefObject<HTMLDivElement | null>;
    onTipX: (x: number) => void;
    onHover: (id: string | null) => void;
    onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
    disabled?: boolean;
    danger?: boolean;
    primary?: boolean;
    children: ReactNode;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];

    const baseStyle = primary
        ? { background: theme.node.action, color: theme.node.actionText, boxShadow: colorTheme === "dark" ? "0 4px 12px -4px rgba(0,0,0,.5)" : "0 4px 12px -4px rgba(15,23,42,.35)" }
        : active
          ? activeStyle
          : hovered === id && !disabled
            ? hoverStyle
            : { color: danger ? theme.node.danger : theme.toolbar.item, opacity: disabled ? 0.35 : 1 };

    return (
        <Button
            type="text"
            aria-label={label}
            className={primary ? "!h-9 !w-9 !min-w-9 !rounded-[11px] !p-0" : "!h-8 !w-8 !min-w-8 !p-0"}
            disabled={disabled}
            style={baseStyle}
            icon={children}
            onMouseEnter={(event) => {
                onHover(id);
                onTipX(getTipX(wrapRef.current, event.currentTarget));
            }}
            onMouseLeave={() => onHover(null)}
            onClick={onClick}
        />
    );
}

function Divider({ theme }: { theme: CanvasTheme }) {
    return <div className="canvas-toolbar-divider mx-1 h-6 w-px" style={{ background: theme.toolbar.border }} />;
}

function CanvasThemeButton({ colorTheme, targetTheme, onThemeChange, children }: { colorTheme: CanvasColorTheme; targetTheme: CanvasColorTheme; onThemeChange: (theme: CanvasColorTheme) => void; children: ReactNode }) {
    const theme = canvasThemes[colorTheme];
    const active = colorTheme === targetTheme;
    const activeStyle = { background: theme.node.action, color: theme.node.actionText };

    return (
        <AnimatedThemeToggler
            theme={colorTheme}
            targetTheme={targetTheme}
            onThemeChange={onThemeChange}
            className="inline-flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm transition"
            style={active ? activeStyle : { color: theme.toolbar.item }}
            aria-label={`切换到${targetTheme === "dark" ? "深色" : "浅色"}主题`}
            title={`切换到${targetTheme === "dark" ? "深色" : "浅色"}主题`}
        >
            {children}
        </AnimatedThemeToggler>
    );
}

function DockTip({ label, x, theme }: { label: string; x: number; theme: CanvasTheme }) {
    return (
        <span className="canvas-toolbar-dock-tip absolute bottom-[calc(100%+8px)] -translate-x-1/2 rounded-md px-2 py-1 text-xs shadow-lg" style={{ left: x, background: theme.node.text, color: theme.node.panel }}>
            {label}
        </span>
    );
}

function toolLabel(id: string) {
    if (id === "tool-pan-mode") return "小手模式 · 拖动画布";
    if (id === "tool-select-mode") return "框选模式 · 拖框选择";
    if (id === "tool-undo") return "撤销";
    if (id === "tool-redo") return "重做";
    if (id === "tool-text") return "文本";
    if (id === "tool-image") return "图片";
    if (id === "tool-panorama") return "全景图";
    if (id === "tool-video") return "视频";
    if (id === "tool-audio") return "音频";
    if (id === "tool-upload") return "上传素材";
    if (id === "tool-assets") return "资产";
    if (id === "tool-auto-layout") return "一键整理画布";
    if (id === "tool-style") return "画布外观";
    if (id === "tool-delete") return "删除选中";
    if (id === "tool-shortcuts") return "快捷键";
    if (id === "tool-more") return "更多工具";
    if (id === "tool-clear") return "清空画布";
    return "";
}

function formatBatchDownloadCount(count: number) {
    if (count < 1000) return String(count);
    if (count < 10000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return `${Math.round(count / 1000)}k`;
}

function getTipX(wrap: HTMLDivElement | null, target: HTMLElement) {
    if (!wrap) return 0;
    const wrapBox = wrap.parentElement?.getBoundingClientRect() || wrap.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    return box.left - wrapBox.left + box.width / 2;
}
