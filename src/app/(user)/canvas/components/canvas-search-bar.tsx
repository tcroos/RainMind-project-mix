"use client";

import { useLayoutEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

import { CANVAS_TOP_BAR_SAFE_INSET, canvasZ } from "@/lib/canvas-layers";
import type { CanvasTheme } from "@/lib/canvas-theme";

/**
 * 画布内搜索条（第六批 C2）：Ctrl/⌘+F 打开，按节点名与提示词过滤。
 * Enter / ↓ 下一个，Shift+Enter / ↑ 上一个（定位 = 选中 + 平滑平移），Esc 关闭并把焦点还给画布。
 * 结果与定位逻辑在画布层（canvas-surface），这里只管输入与按键。点搜索条以外的地方不关闭（可以边看边点），Esc 或关闭按钮才收起。
 */
export function CanvasSearchBar({
    theme,
    query,
    total,
    activeIndex,
    focusNonce,
    onQueryChange,
    onStep,
    onClose,
}: {
    theme: CanvasTheme;
    query: string;
    total: number;
    activeIndex: number;
    /** 每次 Ctrl/⌘+F 递增：已打开时再按一次只是重新聚焦并全选 */
    focusNonce: number;
    onQueryChange: (value: string) => void;
    onStep: (direction: 1 | -1) => void;
    onClose: () => void;
}) {
    const inputRef = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        const input = inputRef.current;
        input?.focus({ preventScroll: true });
        input?.select();
    }, [focusNonce]);

    const hasQuery = Boolean(query.trim());
    const status = !hasQuery ? "" : total ? `${activeIndex >= 0 ? activeIndex + 1 : 0}/${total}` : "无结果";
    const iconButton = "grid size-7 shrink-0 place-items-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-35";

    return (
        <div
            role="search"
            data-canvas-search
            data-canvas-no-drag
            data-canvas-no-zoom
            className="pointer-events-auto absolute left-1/2 flex h-10 w-[min(420px,calc(100%-32px))] -translate-x-1/2 items-center gap-1 rounded-xl border px-2 shadow-lg"
            style={{ top: CANVAS_TOP_BAR_SAFE_INSET + 8, zIndex: canvasZ("dock"), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
        >
            <Search className="size-4 shrink-0 opacity-60" aria-hidden />
            <input
                ref={inputRef}
                type="search"
                aria-label="搜索画布节点"
                placeholder="搜索节点名或提示词"
                value={query}
                className="h-8 min-w-0 flex-1 bg-transparent px-1 text-sm outline-none"
                style={{ color: theme.node.text }}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={(event) => {
                    /* 搜索框里的按键不冒泡给画布（Delete / Ctrl+Z / 方向键不作用于节点） */
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing) return;
                    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
                        event.preventDefault();
                        event.currentTarget.select();
                    } else if (event.key === "Enter") {
                        event.preventDefault();
                        onStep(event.shiftKey ? -1 : 1);
                    } else if (event.key === "ArrowDown") {
                        event.preventDefault();
                        onStep(1);
                    } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        onStep(-1);
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        onClose();
                    }
                }}
            />
            <span aria-live="polite" className="min-w-[44px] shrink-0 text-right text-xs tabular-nums" style={{ color: theme.node.muted }}>
                {status}
            </span>
            <button type="button" className={iconButton} aria-label="上一个结果" title="上一个（Shift+Enter / ↑）" disabled={!total} onClick={() => onStep(-1)}>
                <ChevronUp className="size-4" aria-hidden />
            </button>
            <button type="button" className={iconButton} aria-label="下一个结果" title="下一个（Enter / ↓）" disabled={!total} onClick={() => onStep(1)}>
                <ChevronDown className="size-4" aria-hidden />
            </button>
            <button type="button" className={iconButton} aria-label="关闭搜索" title="关闭（Esc）" onClick={onClose}>
                <X className="size-4" aria-hidden />
            </button>
        </div>
    );
}
