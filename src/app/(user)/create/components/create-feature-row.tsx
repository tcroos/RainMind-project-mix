"use client";

import { App } from "antd";
import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { DEFAULT_FEATURE_CARD_URLS } from "@/lib/site-brand";
import { usePublicSessionStore } from "@/stores/use-public-session-store";

/**
 * 特色功能（参照 Seko 首页）：一行五列。
 * 第一列是「新建空白画布」深色点阵卡（整卡可点，居中「+」胶囊 + 文案），
 * 后四列是 16:9 封面卡：底部磨砂渐隐字幕条 + 小箭头，hover 时内发光、封面微放大、右下角浮出「去创作」。
 */
const FEATURES = [
    { key: "drama", coverKey: "drama", href: "/studio/drama", title: "短剧工坊", description: "剧本分镜，一站成片" },
    { key: "image", coverKey: "library", href: "/create?new=1&mode=image", title: "图片创作", description: "商品图、海报、人像" },
    { key: "video", coverKey: "image", href: "/create?new=1&mode=video", title: "视频生成", description: "文生视频、图生视频" },
    { key: "library", coverKey: "video", href: "/assets?tab=prompts", title: "素材与提示词", description: "收藏与复用优质提示词" },
] as const;

export function CreateFeatureRow() {
    const featureCardUrls = usePublicSessionStore((state) => state.payload?.settings?.site?.featureCardUrls);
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
                        <FeatureCover configuredUrl={featureCardUrls?.[feature.coverKey]} fallback={DEFAULT_FEATURE_CARD_URLS[feature.coverKey]} />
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

function FeatureCover({ configuredUrl, fallback }: { configuredUrl?: string; fallback: string }) {
    const [failedUrl, setFailedUrl] = useState<string>();
    const customUrl = configuredUrl?.trim();
    const src = customUrl && customUrl !== failedUrl ? customUrl : fallback;
    return (
        <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={src !== fallback ? () => setFailedUrl(src) : undefined}
            className="absolute inset-0 size-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.05]"
        />
    );
}

/** 新建连镜空白画布后直接进入编辑器。 */
function StartCard() {
    const router = useRouter();
    const { message } = App.useApp();
    const [creating, setCreating] = useState(false);

    const create = async () => {
        setCreating(true);
        try {
            const response = await fetch("/api/studio/new-canvas", { method: "POST" });
            const result = await response.json();
            if (!response.ok || typeof result?.canvasId !== "string" || !/^[\w-]{1,128}$/.test(result.canvasId)) {
                throw new Error();
            }
            router.push(`/studio/canvas/${result.canvasId}`);
        } catch {
            message.error("无法新建连镜画布，请稍后重试。");
            setCreating(false);
        }
    };

    return (
        <button
            type="button"
            onClick={() => void create()}
            disabled={creating}
            data-testid="create-feature-start"
            className="group relative flex aspect-video w-[62vw] shrink-0 snap-start flex-col items-center justify-center gap-3 overflow-hidden rounded-[20px] !bg-[linear-gradient(135deg,#f4f5f7_0%,#e6e8ec_100%)] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.05)] transition-[filter,box-shadow] duration-300 hover:brightness-[1.03] hover:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.09),0_12px_30px_-16px_rgba(0,0,0,0.18)] dark:!bg-[linear-gradient(135deg,#1a1a1d_0%,#0f0f11_100%)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)] dark:hover:brightness-[1.12] dark:hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14),0_12px_30px_-16px_rgba(0,0,0,0.5)] sm:w-auto"
        >
            <span
                aria-hidden
                className="pointer-events-none absolute inset-0 dark:hidden"
                style={{ backgroundImage: "radial-gradient(rgba(17,17,19,0.06) 1px, transparent 1.2px)", backgroundSize: "14px 14px" }}
            />
            <span
                aria-hidden
                className="pointer-events-none absolute inset-0 hidden dark:block"
                style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.12) 1px, transparent 1.2px)", backgroundSize: "14px 14px" }}
            />
            <span className="relative z-10 grid size-14 place-items-center rounded-[16px] bg-[#2a2a2e] text-white shadow-[0_8px_20px_-10px_rgba(0,0,0,0.5)] transition-transform duration-300 group-hover:scale-[1.04] dark:bg-[#2f2f34] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08),0_8px_20px_-10px_rgba(0,0,0,0.6)]">
                <Plus className="size-6" strokeWidth={2.2} />
            </span>
            <span className="relative z-10 text-[15px] font-medium text-[var(--ink-1)]">{creating ? "正在新建画布…" : "新建画布创作"}</span>
        </button>
    );
}
