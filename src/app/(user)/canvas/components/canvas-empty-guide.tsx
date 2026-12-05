"use client";

import { AudioLines, Clapperboard, FileText, ImageIcon, MousePointerClick, Sparkles } from "lucide-react";
import { useState } from "react";

import { CANVAS_LAYERS } from "@/lib/canvas-layers";
import { CanvasNodeType } from "../types";

/** 空画布引导里的示例提示词（保留给旧调用方；新的四宫格卡片直接建节点） */
export const CANVAS_EMPTY_GUIDE_EXAMPLES = [
    { label: "海边的橘猫", prompt: "一只戴墨镜的橘猫坐在海边，胶片质感，午后暖光" },
    { label: "新品海报", prompt: "一张简洁的新品发布海报，白色背景，柔和影棚光，突出产品质感" },
] as const;

const STARTERS = [
    { type: CanvasNodeType.Text, label: "撰写原创剧本", Icon: FileText },
    { type: CanvasNodeType.Image, label: "生成图片", Icon: ImageIcon },
    { type: CanvasNodeType.Video, label: "生成视频", Icon: Clapperboard },
    { type: CanvasNodeType.Audio, label: "生成音频", Icon: AudioLines },
] as const;

/**
 * 空画布引导（图2 风格）：点状网格 +「双击画布 创建节点」+ 四宫格功能卡片 + Agent 引导输入框。
 * 卡片点击 = 创建对应类型节点；输入框点击 = 打开 Agent 助手面板（不直接发送）。
 * 卡片外不拦截指针，平移 / 框选 / 右键照常；画布一有节点就消失。
 */
export function CanvasEmptyGuide({
    onAddNode,
    onOpenAgent,
    examples,
    onPick,
}: {
    onAddNode?: (type: CanvasNodeType) => void;
    onOpenAgent?: () => void;
    examples?: ReadonlyArray<{ label: string; prompt: string }>;
    onPick?: (prompt: string) => void;
}) {
    const [draft, setDraft] = useState("");
    const submit = () => {
        const prompt = draft.trim();
        if (!prompt || !onOpenAgent) return;
        onOpenAgent();
        setDraft("");
    };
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

                {examples && onPick ? (
                    <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
                        {examples.map((item) => (
                            <button
                                key={item.label}
                                type="button"
                                data-canvas-empty-example
                                title={item.prompt}
                                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)] px-3 text-[13px] text-[var(--ink-1)] transition hover:border-[#e2671f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2671f]"
                                onClick={() => onPick(item.prompt)}
                            >
                                <Sparkles className="size-3.5 text-[#e2671f]" aria-hidden />
                                {item.label}
                            </button>
                        ))}
                    </div>
                ) : null}

                <div className="pointer-events-auto flex w-full max-w-[520px] items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)] py-1.5 pl-4 pr-1.5 shadow-[0_2px_12px_rgba(0,0,0,0.05)]">
                    <Sparkles className="size-4 shrink-0 text-[#e2671f]" aria-hidden />
                    <input
                        data-canvas-empty-agent-input
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") submit();
                        }}
                        placeholder="告诉我你的创作诉求，我来帮你做"
                        aria-label="告诉 Agent 你的创作诉求"
                        className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)]"
                    />
                    <button
                        type="button"
                        data-canvas-empty-agent-open
                        title="打开 Agent 助手"
                        aria-label="打开 Agent 助手"
                        className="grid size-8 shrink-0 place-items-center rounded-full bg-[#e2671f] text-white transition hover:bg-[#c95518] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2671f]"
                        onClick={submit}
                    >
                        <Sparkles className="size-4" aria-hidden />
                    </button>
                </div>
            </div>
        </div>
    );
}
