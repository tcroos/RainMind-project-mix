"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

import type { CanvasNodeData } from "../types";
import { canvasNodeCurrentVersionIndex, canvasNodeVersionCount } from "../utils/canvas-node-versions";

/**
 * 节点版本切换：Agent 重画留下多个版本时，在节点左下角显示「‹ 2/3 ›」。
 * 悬停或选中时出现；按下不触发节点拖动。生成中不显示（结果到达后会追加为新版本）。
 */
export function CanvasNodeVersionSwitcher({ node, visible, onSwitch }: { node: CanvasNodeData; visible: boolean; onSwitch?: (nodeId: string, index: number) => void }) {
    const count = canvasNodeVersionCount(node);
    if (count < 2 || !onSwitch || node.metadata?.status === "loading") return null;
    const current = canvasNodeCurrentVersionIndex(node);
    const stop = (event: React.SyntheticEvent) => event.stopPropagation();
    const go = (index: number) => (event: React.MouseEvent) => {
        event.stopPropagation();
        if (index >= 0 && index < count && index !== current) onSwitch(node.id, index);
    };
    return (
        <div
            data-canvas-node-versions={`${current + 1}/${count}`}
            className="absolute bottom-3 left-3 z-40 flex items-center gap-0.5 rounded-full bg-black/55 px-1 py-0.5 text-[11px] font-medium leading-none text-white backdrop-blur-sm transition-opacity duration-150"
            style={{ opacity: visible ? 1 : 0, pointerEvents: visible ? "auto" : "none" }}
            onMouseDown={stop}
            onPointerDown={stop}
            onDoubleClick={stop}
            onClick={stop}
        >
            <button type="button" aria-label="上一个版本" className="grid size-5 place-items-center rounded-full transition hover:bg-white/20 disabled:opacity-35" disabled={current <= 0} onClick={go(current - 1)}>
                <ChevronLeft className="size-3.5" />
            </button>
            <span className="min-w-[30px] text-center tabular-nums" title={`第 ${current + 1} 版，共 ${count} 版`}>
                {current + 1}/{count}
            </span>
            <button type="button" aria-label="下一个版本" className="grid size-5 place-items-center rounded-full transition hover:bg-white/20 disabled:opacity-35" disabled={current >= count - 1} onClick={go(current + 1)}>
                <ChevronRight className="size-3.5" />
            </button>
        </div>
    );
}
