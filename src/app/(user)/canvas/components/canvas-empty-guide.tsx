"use client";

import { ImageIcon, Sparkles } from "lucide-react";

import { CANVAS_LAYERS } from "@/lib/canvas-layers";

/** 空画布引导里的示例提示词：点一下 = 建图片节点并填好提示词，再点「生成」即出第一张图 */
export const CANVAS_EMPTY_GUIDE_EXAMPLES = [
    { label: "海边的橘猫", prompt: "一只戴墨镜的橘猫坐在海边，胶片质感，午后暖光" },
    { label: "新品海报", prompt: "一张简洁的新品发布海报，白色背景，柔和影棚光，突出产品质感" },
] as const;

/**
 * 空画布引导（审查 ②/第 19 条：新用户进来面对一块空白，不知道下一步）。
 * 只占中间一小块卡片，卡片外不拦截指针，平移/框选/右键照常；画布一有节点就消失。
 */
export function CanvasEmptyGuide({ examples, onPick }: { examples: ReadonlyArray<{ label: string; prompt: string }>; onPick: (prompt: string) => void }) {
    return (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-4" style={{ zIndex: CANVAS_LAYERS.hoverToolbar }} data-canvas-empty-guide>
            <section aria-label="从这里开始" className="pointer-events-auto flex max-w-[360px] flex-col items-center gap-3 rounded-2xl px-5 py-4 text-center" style={{ background: "color-mix(in srgb, var(--surface-panel) 86%, transparent)" }}>
                <span className="grid size-9 place-items-center rounded-xl bg-[var(--surface-inset)] text-[var(--ink-2)]" aria-hidden>
                    <ImageIcon className="size-[18px]" strokeWidth={1.75} />
                </span>
                <p className="m-0 text-[13px] leading-5 text-[var(--ink-2)]">选一个示例，再点「生成」就能出第一张图</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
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
                <p className="m-0 text-[12px] text-[var(--ink-3)]">也可以把图片拖进来，或用底部工具栏添加节点</p>
            </section>
        </div>
    );
}
