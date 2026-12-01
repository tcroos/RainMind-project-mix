"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Columns3, Copy, Download, GripVertical, Group, ImagePlus, LayoutGrid, Play, Rows3, Save, Trash2, Ungroup } from "lucide-react";

import { canvasZ } from "@/lib/canvas-layers";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { type CanvasArrangeMode } from "../utils/canvas-node-arrange";
import { selectionToolbarOffsetX } from "../utils/canvas-toolbar-position";

export type CanvasSelectionActions = {
    onSaveAssets: (ids: string[]) => void;
    onDuplicate: (ids: string[]) => void;
    onDownload: (ids: string[]) => void;
    onRun: (ids: string[]) => void;
    onAddMaterial: (ids: string[]) => void;
    onDelete: (ids: string[]) => void;
    onArrange: (ids: string[], mode: CanvasArrangeMode) => void;
};

type CanvasSelectionToolbarProps = {
    /** 屏幕坐标：工具栏水平中心 x、底边 y（工具栏挂在选区上方，已做视口边界收敛） */
    anchor: { left: number; top: number };
    theme: CanvasTheme;
    themeName: "light" | "dark";
    nodeIds: string[];
    groupId: string | null;
    groupLabel: string | null;
    onGroup: (ids: string[]) => void;
    onUngroup: (ids: string[]) => void;
    actions: CanvasSelectionActions;
};

const ARRANGE_ITEMS: { mode: CanvasArrangeMode; label: string; Icon: typeof LayoutGrid }[] = [
    { mode: "grid", label: "宫格排列", Icon: LayoutGrid },
    { mode: "row", label: "水平排列", Icon: Rows3 },
    { mode: "column", label: "垂直排列", Icon: Columns3 },
];

export function CanvasSelectionToolbar({ anchor, theme, themeName, nodeIds, groupId, groupLabel, onGroup, onUngroup, actions }: CanvasSelectionToolbarProps) {
    const [openMenu, setOpenMenu] = useState<"group" | "arrange" | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!openMenu) return;
        const onPointerDown = (event: PointerEvent) => {
            if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) setOpenMenu(null);
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        return () => document.removeEventListener("pointerdown", onPointerDown, true);
    }, [openMenu]);

    /* 按实测宽度做水平夹边（N2）：定位锚点由画布按估算宽度给出，并且会被逐帧改写 transform，
     * 这里量自身宽度 + 锚点在容器里的实际位置，算出需要的位移写进 CSS 变量，不触发 React 重渲染。 */
    useLayoutEffect(() => {
        const el = rootRef.current;
        if (!el) return;
        /* 结构：画布层 > 定位锚点（transform 逐帧改写，0×0）> 工具条。容器取锚点的定位父级 */
        const anchorEl = el.parentElement;
        const container = (anchorEl?.offsetParent as HTMLElement | null) ?? anchorEl?.parentElement ?? null;
        if (!anchorEl || !container) return;
        const apply = () => {
            const containerRect = container.getBoundingClientRect();
            const anchorRect = anchorEl.getBoundingClientRect();
            const centerX = anchorRect.left - containerRect.left + anchor.left;
            const dx = selectionToolbarOffsetX(centerX, el.offsetWidth, container.clientWidth || containerRect.width);
            el.style.setProperty("--canvas-selection-toolbar-dx", `${dx}px`);
        };
        apply();
        const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
        resize?.observe(el);
        resize?.observe(container);
        const moved = typeof MutationObserver === "undefined" ? null : new MutationObserver(apply);
        moved?.observe(anchorEl, { attributes: true, attributeFilter: ["style"] });
        return () => {
            resize?.disconnect();
            moved?.disconnect();
        };
    }, [anchor.left, anchor.top]);

    const stop = useCallback((event: React.PointerEvent | React.MouseEvent) => event.stopPropagation(), []);
    const run = useCallback(
        (fn: (ids: string[]) => void) => {
            setOpenMenu(null);
            fn(nodeIds);
        },
        [nodeIds],
    );

    const panelBg = themeName === "light" ? "#ffffff" : theme.toolbar.panel;
    const panelBorder = themeName === "light" ? "rgba(17,17,19,0.10)" : theme.toolbar.border;
    const fg = theme.toolbar.item;
    const menuBg = panelBg;
    /* 激活态走中性灰，不用 toolbar.activeBg（深色下是白底，配上浅色字会看不清） */
    const activeButtonBg = themeName === "light" ? "rgba(17,17,19,0.07)" : "rgba(255,255,255,0.12)";

    const buttonClass = "flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium whitespace-nowrap transition-colors";
    const divider = <span className="mx-0.5 h-4 w-px shrink-0" style={{ background: panelBorder }} aria-hidden />;

    return (
        <div
            ref={rootRef}
            data-canvas-selection-toolbar
            data-canvas-multi-selection-count
            aria-label={`已选 ${nodeIds.length} 项`}
            className="pointer-events-auto absolute flex items-center gap-0.5 whitespace-nowrap rounded-xl px-1 py-1"
            style={{
                left: anchor.left,
                top: anchor.top,
                /* 工具栏挂在屏幕层，不跟随画布缩放，避免远景下放大导致边缘发虚 */
                transform: "translate(calc(-50% + var(--canvas-selection-toolbar-dx, 0px)), -100%)",
                background: panelBg,
                border: `1px solid ${panelBorder}`,
                boxShadow: "0 2px 8px rgba(0,0,0,0.08)",
                color: fg,
                zIndex: canvasZ("selectionToolbar"),
            }}
            onPointerDown={stop}
            onMouseDown={stop}
            onClick={stop}
            onDoubleClick={stop}
            onContextMenu={(event) => event.preventDefault()}
        >
            <span className="grid size-6 shrink-0 place-items-center opacity-50" title="拖动选区即可整体移动" aria-hidden>
                <GripVertical className="size-3.5" />
            </span>

            <button type="button" className={buttonClass} style={{ color: fg }} title="把选中节点保存到素材库" onClick={() => run(actions.onSaveAssets)}>
                <Save className="size-3.5" aria-hidden />
                <span>保存到资产</span>
            </button>
            <button type="button" className={buttonClass} style={{ color: fg }} title="复制选中的节点" onClick={() => run(actions.onDuplicate)}>
                <Copy className="size-3.5" aria-hidden />
                <span>创建副本</span>
            </button>

            {divider}

            <div className="relative flex items-center gap-0.5">
                <button
                    type="button"
                    data-canvas-group-action
                    className={buttonClass}
                    style={{ color: fg, background: groupId ? activeButtonBg : undefined }}
                    title={groupId ? `${groupLabel || "当前组"}：解除编组` : "把选中节点编为一组"}
                    onClick={() => (groupId ? run(onUngroup) : run(onGroup))}
                >
                    {groupId ? <Ungroup className="size-3.5" aria-hidden /> : <Group className="size-3.5" aria-hidden />}
                    <span>{groupId ? "解组" : "打组"}</span>
                </button>
                <button type="button" className="grid size-5 shrink-0 place-items-center rounded" style={{ color: fg }} title="编组选项" aria-label="编组选项" onClick={() => setOpenMenu((current) => (current === "group" ? null : "group"))}>
                    <ChevronDown className="size-3" aria-hidden />
                </button>
                {openMenu === "group" ? (
                    <div
                        data-canvas-no-drag
                        className="absolute left-0 top-full z-[90] mt-1 min-w-[112px] rounded-lg p-1"
                        style={{ background: menuBg, border: `1px solid ${panelBorder}`, boxShadow: "0 2px 8px rgba(0,0,0,0.08)" }}
                        onPointerDown={stop}
                        onClick={stop}
                    >
                        <button type="button" className={`${buttonClass} w-full`} style={{ color: fg }} onClick={() => run(onGroup)}>
                            <Group className="size-3.5" aria-hidden />
                            <span>打组</span>
                        </button>
                        <button type="button" className={`${buttonClass} w-full`} style={{ color: fg }} onClick={() => run(onUngroup)}>
                            <Ungroup className="size-3.5" aria-hidden />
                            <span>解除编组</span>
                        </button>
                    </div>
                ) : null}
            </div>

            <button type="button" className={buttonClass} style={{ color: fg }} title="下载选中的图片或视频" onClick={() => run(actions.onDownload)}>
                <Download className="size-3.5" aria-hidden />
                <span>下载</span>
            </button>
            <button type="button" className={buttonClass} style={{ color: fg }} title="重新执行选中节点的生成任务" onClick={() => run(actions.onRun)}>
                <Play className="size-3.5" aria-hidden />
                <span>整组执行</span>
            </button>
            <button type="button" className={buttonClass} style={{ color: fg }} title="从素材库添加素材到画布" onClick={() => run(actions.onAddMaterial)}>
                <ImagePlus className="size-3.5" aria-hidden />
                <span>添加素材</span>
            </button>

            <div className="relative">
                <button type="button" className={buttonClass} style={{ color: fg }} title="调整选中节点的排列方式" aria-label="调整排序" onClick={() => setOpenMenu((current) => (current === "arrange" ? null : "arrange"))}>
                    <LayoutGrid className="size-3.5" aria-hidden />
                    <span>排序</span>
                    <ChevronDown className="size-3 opacity-70" aria-hidden />
                </button>
                {openMenu === "arrange" ? (
                    <div
                        data-canvas-no-drag
                        className="absolute left-0 top-full z-[90] mt-1 min-w-[112px] rounded-lg p-1"
                        style={{ background: menuBg, border: `1px solid ${panelBorder}`, boxShadow: "0 2px 8px rgba(0,0,0,0.08)" }}
                        onPointerDown={stop}
                        onClick={stop}
                    >
                        {ARRANGE_ITEMS.map(({ mode, label, Icon }) => (
                            <button key={mode} type="button" className={`${buttonClass} w-full`} style={{ color: fg }} onClick={() => run((ids) => actions.onArrange(ids, mode))}>
                                <Icon className="size-3.5" aria-hidden />
                                <span>{label}</span>
                            </button>
                        ))}
                    </div>
                ) : null}
            </div>

            {divider}

            <button type="button" className={`${buttonClass} text-red-500`} title="删除选中的节点" onClick={() => run(actions.onDelete)}>
                <Trash2 className="size-3.5" aria-hidden />
                <span>删除</span>
            </button>
        </div>
    );
}
