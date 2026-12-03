import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Focus, Map as MapIcon, Minus, Plus } from "lucide-react";
import { Button, Tooltip } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_ZOOM_SLIDER_MAX, canvasSliderToZoom, canvasZoomToSlider, stepCanvasZoom } from "../utils/canvas-zoom";
import { CANVAS_TOUCH_LAYOUT_QUERY, shouldCompactCanvasZoom } from "../utils/canvas-dock-layout";
import { useThemeStore } from "@/stores/use-theme-store";

type CanvasZoomControlsProps = {
    scale: number;
    onScaleChange: (scale: number) => void;
    /** 缩放到全部内容（Shift+1）。沿用 onReset 这个名字，避免改动页面接线。 */
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
};

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * 底栏车道放不下完整 Dock 时收起缩放滑杆（−/+ 和百分比仍在）。
 * 和 CanvasToolbar 用同一个纯函数按容器宽度判断，两边结果一致，不需要互相传状态。
 */
function useZoomCompact() {
    const ref = useRef<HTMLDivElement>(null);
    const [compact, setCompact] = useState(false);
    useIsomorphicLayoutEffect(() => {
        const element = ref.current;
        const container = element?.parentElement;
        if (!element || !container) return;
        const query = typeof window.matchMedia === "function" ? window.matchMedia(CANVAS_TOUCH_LAYOUT_QUERY) : null;
        const hasOrb = () => Boolean(container.querySelector(":scope > [data-canvas-toolbar] .canvas-agent-orb"));
        const sync = () => {
            const width = container.getBoundingClientRect().width;
            if (!width) return;
            setCompact(shouldCompactCanvasZoom(width, Boolean(query?.matches), hasOrb()));
        };
        sync();
        query?.addEventListener("change", sync);
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
        observer?.observe(container);
        window.addEventListener("resize", sync);
        return () => {
            query?.removeEventListener("change", sync);
            observer?.disconnect();
            window.removeEventListener("resize", sync);
        };
    }, []);
    return { ref, compact };
}

export function CanvasZoomControls({ scale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap }: CanvasZoomControlsProps) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const { ref, compact } = useZoomCompact();
    const dockStyle = {
        background: theme.toolbar.panel,
        borderColor: theme.toolbar.border,
        color: theme.toolbar.item,
        boxShadow: colorTheme === "dark" ? "inset 0 1px 0 rgba(255,255,255,.06), 0 20px 44px -18px rgba(0,0,0,.55), 0 2px 6px rgba(0,0,0,.35)" : "inset 0 1px 0 rgba(255,255,255,.95), 0 20px 44px -22px rgba(15,23,42,.4), 0 2px 6px rgba(15,23,42,.06)",
    };
    const percent = Math.round(scale * 100);

    /* − / + 按档位走（与 Ctrl/Cmd + - / = 相同），低倍时步子小，不会从 10% 一步跳到 2% */
    const nudge = (direction: 1 | -1) => onScaleChange(stepCanvasZoom(scale, direction));

    return (
        <div ref={ref} data-compact={compact ? "true" : "false"} className="canvas-zoom-controls pointer-events-none absolute bottom-5 left-5 z-50" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <div className="canvas-zoom-dock pointer-events-auto flex h-14 items-center gap-1 rounded-[18px] border px-2 backdrop-blur-xl" style={dockStyle}>
                <Tooltip title="缩放到全部内容（Shift+1）">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !rounded-[10px] !p-0" style={{ color: theme.toolbar.item }} icon={<Focus className="size-4" />} onClick={onReset} aria-label="缩放到全部内容" />
                </Tooltip>

                <span className="mx-0.5 h-6 w-px shrink-0" style={{ background: theme.toolbar.border }} aria-hidden="true" />

                <Tooltip title="缩小（Ctrl/⌘ −）">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !rounded-[10px] !p-0" style={{ color: theme.toolbar.item }} icon={<Minus className="size-3.5" />} onClick={() => nudge(-1)} aria-label="缩小画布" />
                </Tooltip>
                {compact ? null : (
                    /* 对数刻度：2%–500% 跨 250 倍，线性滑杆在 100% 以下几乎没有行程 */
                    <input
                        type="range"
                        min={0}
                        max={CANVAS_ZOOM_SLIDER_MAX}
                        step="1"
                        value={canvasZoomToSlider(scale)}
                        className="canvas-zoom-slider w-20"
                        onChange={(event) => onScaleChange(canvasSliderToZoom(Number(event.target.value)))}
                        aria-label="画布缩放"
                        aria-valuetext={`${percent}%`}
                    />
                )}
                <Tooltip title="放大（Ctrl/⌘ +）">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !rounded-[10px] !p-0" style={{ color: theme.toolbar.item }} icon={<Plus className="size-3.5" />} onClick={() => nudge(1)} aria-label="放大画布" />
                </Tooltip>

                <Tooltip title="缩放到 100%（Shift+0 / Ctrl+0）">
                    <button
                        type="button"
                        className="ml-0.5 min-w-[44px] cursor-pointer rounded-md border-0 px-1.5 py-1 text-center text-[11px] font-semibold tabular-nums"
                        style={{ background: theme.toolbar.itemHover, color: theme.toolbar.item }}
                        onClick={() => onScaleChange(1)}
                        aria-label={`当前缩放 ${percent}%，点击缩放到 100%`}
                    >
                        {percent}%
                    </button>
                </Tooltip>

                <span className="mx-0.5 h-6 w-px shrink-0" style={{ background: theme.toolbar.border }} aria-hidden="true" />

                {/* 小地图开关放在最右，品牌橙高亮，和普通工具按钮区分开 */}
                <Tooltip title={isMiniMapOpen ? "关闭小地图" : "打开小地图"}>
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 !rounded-[10px] !p-0"
                        style={{ color: "#e2671f", background: isMiniMapOpen ? "rgba(226,103,31,.14)" : "transparent" }}
                        icon={<MapIcon className="size-4" />}
                        onClick={onToggleMiniMap}
                        aria-label={isMiniMapOpen ? "关闭小地图" : "打开小地图"}
                        aria-pressed={isMiniMapOpen}
                    />
                </Tooltip>
            </div>
        </div>
    );
}
