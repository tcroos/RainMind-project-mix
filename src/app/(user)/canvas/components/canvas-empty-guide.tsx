"use client";

import { ArrowUp, AudioLines, Clapperboard, FileText, ImageIcon, MousePointerClick } from "lucide-react";

import { CANVAS_LAYERS } from "@/lib/canvas-layers";
import { CanvasNodeType } from "../types";

const STARTERS = [
    { type: CanvasNodeType.Text, label: "撰写原创剧本", Icon: FileText },
    { type: CanvasNodeType.Video, label: "生成视频", Icon: Clapperboard },
    { type: CanvasNodeType.Image, label: "生成图片", Icon: ImageIcon },
    { type: CanvasNodeType.Audio, label: "生成音频", Icon: AudioLines },
] as const;

/**
 * 空画布引导（图2 风格）：「双击画布 ⌖ 创建节点」+ 四宫格功能卡片 + Agent 引导条。
 * 卡片点击 = 创建对应类型节点；底部引导条整条可点击 = 打开 Agent 助手面板（纯引导，不可输入）。
 * 卡片外不拦截指针，平移 / 框选 / 右键照常；画布一有节点就消失。
 */
export function CanvasEmptyGuide({
    onAddNode,
    onOpenAgent,
}: {
    onAddNode?: (type: CanvasNodeType) => void;
    onOpenAgent?: () => void;
}) {
    return (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4" style={{ zIndex: CANVAS_LAYERS.hoverToolbar }} data-canvas-empty-guide>
            <div className="flex w-full max-w-[720px] flex-col items-center gap-7">
                <div className="pointer-events-auto flex items-center gap-2 text-[15px] tracking-[0.02em] text-[var(--ink-2)]">
                    <span>双击画布</span>
                    <MousePointerClick className="size-4 text-[var(--ink-3)]" strokeWidth={1.75} aria-hidden />
                    <span>创建节点</span>
                </div>

                <div className="pointer-events-auto grid w-full grid-cols-2 gap-3 sm:grid-cols-4">
                    {STARTERS.map(({ type, label, Icon }) => (
                        <button
                            key={type}
                            type="button"
                            data-canvas-empty-starter
                            data-node-type={type}
                            title={`创建${label}节点`}
                            className="group flex h-[104px] flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:-translate-y-0.5 hover:border-[#e2671f] hover:shadow-[0_6px_20px_rgba(0,0,0,0.06)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2671f]"
                            onClick={() => onAddNode?.(type)}
                        >
                            <Icon className="size-[22px] text-[var(--ink-2)] transition group-hover:text-[#e2671f]" strokeWidth={1.6} aria-hidden />
                            <span className="text-[13px] text-[var(--ink-1)]">{label}</span>
                        </button>
                    ))}
                </div>

                <button
                    type="button"
                    data-canvas-empty-agent-open
                    aria-label="打开 Agent 助手"
                    className="pointer-events-auto flex w-full max-w-[520px] items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)] py-1.5 pl-4 pr-1.5 text-left shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition hover:border-[#e2671f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2671f]"
                    onClick={onOpenAgent}
                >
                    <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--ink-3)]">告诉我你的创作诉求，我来帮你做</span>
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#e2671f] text-white" aria-hidden>
                        <ArrowUp className="size-4" strokeWidth={2} />
                    </span>
                </button>
            </div>
        </div>
    );
}
