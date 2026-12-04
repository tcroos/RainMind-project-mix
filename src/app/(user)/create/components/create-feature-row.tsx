"use client";

import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";

/**
 * 特色功能（参照 Seko 首页）：一行五列。
 * 第一列是「新建空白画布」深色点阵卡（整卡可点，居中「+」胶囊 + 文案），
 * 后四列是 16:9 封面卡：底部磨砂渐隐字幕条 + 小箭头，hover 时内发光、封面微放大、右下角浮出「去创作」。
 */
const FEATURES = [
    { href: "/drama", title: "短剧工坊", description: "剧本分镜，一站成片", cover: "/quick-entry/drama.webp" },
    { href: "/image", title: "图片创作", description: "商品图、海报、人像", cover: "/empty-cover-2.jpg" },
    { href: "/video", title: "视频生成", description: "文生视频、图生视频", cover: "/empty-cover-3.jpg" },
    { href: "/assets?tab=prompts", title: "素材与提示词", description: "收藏与复用优质提示词", cover: "/library/prompt-empty-banner.webp" },
] as const;

export function CreateFeatureRow() {
    return (
        <section className="mt-8 w-full sm:mt-10" aria-labelledby="create-feature-heading" data-testid="create-feature-row">
            <h2 id="create-feature-heading" className="mb-2.5 text-lg font-normal text-[var(--ink-1)]">
                特色功能
            </h2>
            <div className="hide-scrollbar -mx-2.5 flex snap-x gap-2.5 overflow-x-auto px-2.5 pb-1 sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:px-0 lg:grid-cols-5">
                <StartCard />
                {FEATURES.map((feature) => (
                    <Link
                        key={feature.href}
                        href={feature.href}
                        className="group relative aspect-video w-[62vw] shrink-0 snap-start overflow-hidden rounded-[14px] bg-[var(--surface-inset)] transition-shadow duration-300 sm:w-auto"
                    >
                        <span className="create-feature-card__ring" aria-hidden />
                        <img src={feature.cover} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.05]" />
                        <span className="pointer-events-none absolute inset-0 rounded-[14px] transition-shadow duration-300 group-hover:shadow-[inset_0_0_14px_0_rgba(255,255,255,0.22)]" aria-hidden />
                        <span className="absolute inset-x-0 bottom-0 flex min-h-13 items-center justify-between gap-2 px-3.5 py-2.5">
                            <span className="create-feature-card__scrim" aria-hidden />
                            <span className="relative z-10 flex min-w-0 items-center">
                                <span className="truncate text-sm font-medium text-white [text-shadow:0_1px_8px_rgba(0,0,0,.35)]">{feature.title}</span>
                                <ChevronRight className="size-4 shrink-0 text-white/70" />
                            </span>
                            <span className="relative z-10 shrink-0 translate-y-1 rounded-full bg-white px-3 py-1 text-xs font-medium text-[#18181b] opacity-0 transition duration-300 group-hover:translate-y-0 group-hover:opacity-100">去创作</span>
                        </span>
                    </Link>
                ))}
            </div>
        </section>
    );
}

/** 「新建空白画布」的落点：画布列表页识别 mode=new，建好空白画布后直接进入 */
export const NEW_BLANK_CANVAS_HREF = "/canvas?mode=new";

/* 注意：antd 的 a 标签基础样式不在 CSS layer 里，会压过 Tailwind 的背景/文字色，所以整卡背景色加了 !。 */
/**
 * 第一列「新建空白画布」点阵卡：浅色主题是灰卡（深色点阵/深字），深色主题是炭灰卡（亮色点阵/白字），
 * 居中「+」胶囊 + 文案，整卡可点，直接新建一张空白画布并进入（/canvas?mode=new）。
 */
function StartCard() {
    return (
        <Link
            href={NEW_BLANK_CANVAS_HREF}
            data-testid="create-feature-start"
            className="group relative flex aspect-video w-[62vw] shrink-0 snap-start items-center justify-center overflow-hidden rounded-[14px] !bg-[linear-gradient(to_bottom,#e4e4e7_0%,#ececee_38%,#f2f2f4_100%)] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06),inset_0_14px_22px_-16px_rgba(0,0,0,0.18)] transition-[filter,box-shadow] duration-300 hover:brightness-[1.06] hover:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.1),inset_0_14px_22px_-16px_rgba(0,0,0,0.12),0_12px_30px_-14px_rgba(0,0,0,0.16)] dark:!bg-[linear-gradient(to_bottom,#0e0e10_0%,#18181b_38%,#202024_100%)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.09),inset_0_14px_22px_-16px_rgba(0,0,0,0.75)] dark:hover:brightness-[1.3] dark:hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),inset_0_14px_22px_-16px_rgba(0,0,0,0.55),0_12px_30px_-14px_rgba(0,0,0,0.45)] sm:w-auto"
        >
            <span
                aria-hidden
                className="pointer-events-none absolute inset-0 dark:hidden"
                style={{ backgroundImage: "radial-gradient(rgba(0,0,0,0.08) 1px, transparent 1.2px)", backgroundSize: "12px 12px" }}
            />
            <span
                aria-hidden
                className="pointer-events-none absolute inset-0 hidden dark:block"
                style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.14) 1px, transparent 1.2px)", backgroundSize: "12px 12px" }}
            />
            <span className="relative z-10 inline-flex items-center gap-2.5">
                <span className="inline-flex h-6 items-center justify-center rounded-full bg-white px-2 text-[#1c1c1f] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)] dark:bg-[#d9d9dc] dark:shadow-none">
                    <Plus className="size-3.5" strokeWidth={2.6} />
                </span>
                <span className="text-[15px] font-medium text-[var(--ink-1)]">新建空白画布</span>
            </span>
        </Link>
    );
}
