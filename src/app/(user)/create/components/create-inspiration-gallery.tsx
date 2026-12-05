"use client";

import type { MenuProps } from "antd";
import { App, Dropdown, Pagination, Tag } from "antd";
import { Copy, Ellipsis, Eye, FileText, ImagePlus, LoaderCircle, RefreshCw, RotateCcw, Search, Video } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PromptDetailDialog } from "@/components/prompts/prompt-detail-dialog";
import { PublicWorkPreviewModal } from "@/components/works/public-work-preview-modal";
import { ColumnMasonry, type ColumnMasonryItem } from "./column-masonry";
import { PublicCreatorModal } from "@/components/works/public-creator-modal";
import { PublicWorkLikeButton } from "@/components/works/public-work-like-button";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { LazyMediaImage } from "@/components/media/lazy-media-image";
import { userAvatarFallback } from "@/lib/user-avatar";
import { cn } from "@/lib/utils";
import { listPublicGallery, type PublicGalleryItem } from "@/services/api/work-governance";
import { fetchPrompts, type Prompt } from "@/services/api/prompts";


const PAGE_SIZE = 20;
const SKELETON_RATIOS = ["3 / 4", "16 / 9", "1 / 1", "4 / 5", "9 / 14", "4 / 3"];

/* 预设示例：本地图片/视频，比例刻意做错落，便于直接预览列式瀑布流效果 */
type PresetMedia = { key: string; src: string; ratio: number; title: string; poster?: string; video?: boolean };
const PRESET_MEDIA: PresetMedia[] = [
    { key: "p1", src: "/empty-cover-2.jpg", ratio: 0.75, title: "霓虹街角 · 城市夜色" },
    { key: "p2", src: "/quick-entry/drama.webp", ratio: 16 / 9, title: "短剧分镜 · 雨夜对白" },
    { key: "p3", src: "/create/hero-loop.mp4", poster: "/create/hero-poster.jpg", ratio: 16 / 9, title: "动态光效 · 循环短片", video: true },
    { key: "p4", src: "/library/prompt-empty-banner.webp", ratio: 1.6, title: "提示词画布 · 灵感采集" },
    { key: "p5", src: "/skills/character.webp", ratio: 0.8, title: "角色设定 · 人物三视图" },
    { key: "p6", src: "/empty-cover-3.jpg", ratio: 1, title: "产品海报 · 极简构图" },
    { key: "p7", src: "/skills/beauty.webp", ratio: 0.68, title: "人像精修 · 柔光特写" },
    { key: "p8", src: "/quick-entry/wallet.webp", ratio: 1.5, title: "活动主视觉 · 积分权益" },
    { key: "p9", src: "/skills/ecommerce.webp", ratio: 0.86, title: "商品场景 · 夏日陈列" },
    { key: "p10", src: "/create/hero-loop-light.mp4", poster: "/create/hero-poster-light.jpg", ratio: 16 / 9, title: "动态预览 · 浅色版", video: true },
    { key: "p11", src: "/profile-cover.webp", ratio: 1.35, title: "封面横幅 · 渐变空间" },
    { key: "p12", src: "/skills/motion.webp", ratio: 0.78, title: "动态分镜 · 镜头推移" },
    { key: "p13", src: "/library/asset-empty-banner.webp", ratio: 1.55, title: "素材库 · 批量管理" },
    { key: "p14", src: "/skills/drama.webp", ratio: 0.9, title: "剧情短片 · 场景切换" },
    { key: "p15", src: "/empty-cover-1.jpg", ratio: 1.2, title: "概念预览 · 空镜构图" },
];

function PresetCard({ media }: { media: PresetMedia }) {
    const videoRef = useRef<HTMLVideoElement>(null);
    return (
        <article
            className="group relative w-full overflow-hidden rounded-[12px] bg-[var(--surface-inset)] text-white"
            style={{ aspectRatio: media.ratio }}
            onMouseEnter={() => void videoRef.current?.play().catch(() => undefined)}
            onMouseLeave={() => {
                if (!videoRef.current) return;
                videoRef.current.pause();
                videoRef.current.currentTime = 0;
            }}
        >
            {media.video ? (
                <video ref={videoRef} src={media.src} poster={media.poster} muted loop playsInline preload="metadata" className="size-full object-cover" />
            ) : (
                <img src={media.src} alt={media.title} loading="lazy" className="size-full object-cover transition-transform duration-500 group-hover:scale-[1.04]" />
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2.5 pb-2 pt-8">
                <div className="truncate text-[12px] font-medium [text-shadow:0_1px_6px_rgba(0,0,0,.4)]">{media.title}</div>
                <span className="mt-1 inline-block rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] backdrop-blur-sm">预设</span>
            </div>
        </article>
    );
}

/* 媒体比例在加载后才知道：先用占位比例，拿到原始宽高后再撑开，极端比例裁到 0.6~1.8 */
function clampRatio(width: number, height: number) {
    if (!width || !height) return undefined;
    return Math.min(1.8, Math.max(0.6, width / height));
}

export function CreateInspirationGallery({ onUsePrompt, onUseImage, onUseReferences }: { onUsePrompt: (prompt: string) => void; onUseImage: (item: PublicGalleryItem) => Promise<void>; onUseReferences?: (files: File[]) => Promise<void> }) {
    const [category] = useState("");
    const [keywordInput, setKeywordInput] = useState("");
    const [keyword, setKeyword] = useState("");
    const [items, setItems] = useState<PublicGalleryItem[]>([]);
    const [promptItems, setPromptItems] = useState<Prompt[]>([]);
    const [promptCategories, setPromptCategories] = useState<string[]>([]);
    const [selectedPromptCategory, setSelectedPromptCategory] = useState("全部");
    const [promptKeyword, setPromptKeyword] = useState("");
    const [promptPage, setPromptPage] = useState(1);
    const [promptTotal, setPromptTotal] = useState(0);
    const [selectedPrompt, setSelectedPrompt] = useState<Prompt | null>(null);
    const [nextCursor, setNextCursor] = useState<string>();
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const [reloadToken, setReloadToken] = useState(0);
    const [importingSlug, setImportingSlug] = useState("");
    const [previewSlug, setPreviewSlugState] = useState("");
    /* 详情可分享：打开时把 ?work=slug 写进地址（push，浏览器「返回」= 关闭），切换作品用 replace */
    /* 历史记录操作不能放进 setState 的 updater（开发模式下会执行两次，导致 push 两条） */
    const previewSlugRef = useRef("");
    const setPreviewSlug = useCallback((next: string) => {
        const current = previewSlugRef.current;
        if (next === current) return;
        const url = new URL(window.location.href);
        if (next) url.searchParams.set("work", next);
        else url.searchParams.delete("work");
        previewSlugRef.current = next;
        setPreviewSlugState(next);
        if (next && !current) window.history.pushState({ work: next }, "", url);
        else if (!next && window.history.state?.work) window.history.back();
        else window.history.replaceState(next ? { work: next } : null, "", url);
    }, []);
    useEffect(() => {
        const initial = new URLSearchParams(window.location.search).get("work");
        if (initial) {
            previewSlugRef.current = initial;
            setPreviewSlugState(initial);
        }
        const onPop = () => {
            const value = new URLSearchParams(window.location.search).get("work") || "";
            previewSlugRef.current = value;
            setPreviewSlugState(value);
        };
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
    }, []);
    const [creatorUsername, setCreatorUsername] = useState("");
    const sentinelRef = useRef<HTMLDivElement>(null);
    const promptLibraryRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const timer = window.setTimeout(() => setKeyword(keywordInput.trim()), 320);
        return () => window.clearTimeout(timer);
    }, [keywordInput]);

    useEffect(() => {
        let active = true;
        setLoading(true);
        setError("");
        void listPublicGallery({ category, keyword, limit: PAGE_SIZE, sort: "random" })
            .then((result) => {
                if (!active) return;
                setItems(result.items);
                setNextCursor(result.nextCursor);
            })
            .catch((error) => {
                if (active) setError(error instanceof Error ? error.message : "灵感作品加载失败");
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [category, keyword, reloadToken]);

    /* 换页 / 切分类 / 清除 / 搜索后滚回提示词库顶部，避免用户停在页面底部看不到新卡片 */
    const scrollPromptLibraryToTop = useCallback(() => {
        promptLibraryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, []);

    /* 提示词库独立加载：换分类/搜索/翻页只重取提示词，不影响下面的灵感发现 */
    useEffect(() => {
        let active = true;
        void fetchPrompts({
            category: selectedPromptCategory === "全部" ? undefined : selectedPromptCategory,
            keyword: promptKeyword.trim(),
            page: promptPage,
            pageSize: 20,
            includeFacets: true,
        })
            .then((result) => {
                if (!active) return;
                setPromptItems(result.items);
                setPromptCategories(result.categories || []);
                setPromptTotal(result.total || 0);
            })
            .catch(() => { if (active) setPromptItems([]); });
        return () => {
            active = false;
        };
    }, [selectedPromptCategory, promptKeyword, promptPage, reloadToken]);

    /* 无限滚动：哨兵进入视口就续一页，没有分页器也没有「加载更多」按钮 */
    const loadMore = useCallback(() => {
        if (!nextCursor || loadingMore || loading) return;
        setLoadingMore(true);
        void listPublicGallery({ category, keyword, limit: PAGE_SIZE, sort: "random", cursor: nextCursor })
            .then((result) => {
                setItems((current) => {
                    const seen = new Set(current.map((item) => item.slug));
                    return [...current, ...result.items.filter((item) => !seen.has(item.slug))];
                });
                setNextCursor(result.nextCursor);
            })
            .catch(() => setNextCursor(undefined))
            .finally(() => setLoadingMore(false));
    }, [category, keyword, loading, loadingMore, nextCursor]);

    useEffect(() => {
        const element = sentinelRef.current;
        if (!element || !nextCursor) return;
        const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && loadMore(), { rootMargin: "600px 0px" });
        observer.observe(element);
        return () => observer.disconnect();
    }, [loadMore, nextCursor]);

    const importImage = async (item: PublicGalleryItem) => {
        setImportingSlug(item.slug);
        try {
            await onUseImage(item);
        } finally {
            setImportingSlug("");
        }
    };

    const previewItem = items.find((item) => item.slug === previewSlug);
    /* 点开作品：从卡片位置放大到屏幕中央的过渡，弹窗随后淡入 */
    const [zoom, setZoom] = useState<{ src: string; rect: DOMRect; phase: "start" | "end" } | null>(null);
    const openWithZoom = useCallback((item: PublicGalleryItem, element: HTMLElement | null) => {
        const media = element?.querySelector("img,video") as HTMLImageElement | HTMLVideoElement | null;
        const src = media ? (media instanceof HTMLVideoElement ? media.poster || "" : media.currentSrc || media.src) : "";
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        if (!element || !src || reduce) {
            setPreviewSlug(item.slug);
            return;
        }
        setZoom({ src, rect: element.getBoundingClientRect(), phase: "start" });
        requestAnimationFrame(() => requestAnimationFrame(() => setZoom((value) => (value ? { ...value, phase: "end" } : value))));
        window.setTimeout(() => setPreviewSlug(item.slug), 260);
        window.setTimeout(() => setZoom(null), 520);
    }, [setPreviewSlug]);
    /* 列式瀑布流：比例用于预估卡片高度，把新卡放进当前最短的一列 */
    const masonryItems = useMemo<ColumnMasonryItem[]>(
        () =>
            items.map((item) => {
                const ratio = item.preview?.mediaType === "video" ? 16 / 9 : 4 / 5;
                return {
                    key: item.slug,
                    ratio,
                    node: <InspirationCard item={item} importing={importingSlug === item.slug} onOpen={(element) => openWithZoom(item, element)} onOpenAuthor={setCreatorUsername} onUsePrompt={onUsePrompt} onUseImage={() => void importImage(item)} />,
                };
            }),
        [items, importingSlug, onUsePrompt, openWithZoom, setCreatorUsername],
    );
    const presetItems = useMemo<ColumnMasonryItem[]>(
        () =>
            PRESET_MEDIA.map((media) => ({
                key: media.key,
                ratio: media.ratio,
                node: <PresetCard media={media} />,
            })),
        [],
    );

    return (
        <section className="mt-5 w-full" aria-labelledby="create-inspiration-heading" data-testid="create-inspiration-gallery">
            {/* 提示词库：自带分类筛选，点卡片看详情 */}
            <div ref={promptLibraryRef} className="mb-10 w-full scroll-mt-0" aria-labelledby="create-prompt-library-heading">
                <div className="sticky top-0 z-30 -mx-2.5 border-b border-[var(--hairline)] bg-[var(--surface-canvas)]/95 px-2.5 pb-3 pt-3 backdrop-blur-md sm:-mx-8 sm:px-8">
                <div className="mb-2 flex items-center justify-between gap-3">
                    <h2 id="create-prompt-library-heading" className="m-0 text-lg font-normal text-[var(--ink-1)]">提示词库</h2>
                </div>
                <div className="mb-3 flex items-center gap-3">
                    <div className="thin-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        {["全部", ...promptCategories].map((cat) => (
                            <Tag.CheckableTag
                                key={`prompt-cat-${cat}`}
                                checked={selectedPromptCategory === cat}
                                onChange={() => { setSelectedPromptCategory(cat); setPromptPage(1); scrollPromptLibraryToTop(); }}
                                className="shrink-0 cursor-pointer !rounded-full !px-3 !py-1"
                            >
                                {cat}
                            </Tag.CheckableTag>
                        ))}
                    </div>
                    <label className="flex h-8 w-40 shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface-soft)] px-3 text-[var(--ink-3)] shadow-[inset_0_0_0_1px_var(--hairline)] transition focus-within:text-[var(--ink-1)] sm:w-52">
                        <Search className="size-3.5 shrink-0" />
                        <input value={promptKeyword} onChange={(e) => { setPromptKeyword(e.target.value); setPromptPage(1); }} placeholder="搜索标题或提示词内容" aria-label="搜索提示词" className="h-full min-w-0 flex-1 bg-transparent text-xs text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)]" />
                    </label>
                    <button type="button" onClick={() => { setPromptKeyword(""); setSelectedPromptCategory("全部"); setPromptPage(1); scrollPromptLibraryToTop(); }} disabled={!promptKeyword && selectedPromptCategory === "全部"} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-[var(--hairline)] px-3 text-xs text-[var(--ink-2)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-1)] disabled:cursor-not-allowed disabled:opacity-40">
                        <RotateCcw className="size-3.5" /> 清除
                    </button>
                </div>
                </div>
                    <ColumnMasonry
                        className="gap-1"
                        ariaLabel="提示词库列表"
                        items={promptItems.filter((prompt) => prompt.coverUrl).map((prompt) => ({
                            key: `prompt-${prompt.id}`,
                            ratio: 0.8,
                            node: <PromptCard prompt={prompt} onOpen={() => setSelectedPrompt(prompt)} />,
                        }))}
                    />
                    {promptTotal > 20 ? (
                        <div className="mt-5 flex items-center justify-end gap-3 border-t border-[var(--hairline)] pt-4">
                            <span className="text-xs tabular-nums text-[var(--ink-3)]">第 {promptPage} / {Math.max(1, Math.ceil(promptTotal / 20))} 页</span>
                            <Pagination current={promptPage} pageSize={20} total={promptTotal} showSizeChanger={false} showLessItems responsive onChange={(page) => { setPromptPage(page); scrollPromptLibraryToTop(); }} />
                        </div>
                    ) : null}
            </div>

            {/* 标签、搜索与分类吸顶：瀑布流很长，滚下去也能直接切换 */}
            <div data-testid="create-inspiration-sticky" className="sticky top-0 z-30 -mx-2.5 border-b border-[var(--hairline)] bg-[var(--surface-canvas)]/95 px-2.5 pb-3 pt-3 backdrop-blur-md sm:-mx-8 sm:px-8">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div role="tablist" className="inline-flex h-8 items-center">
                    <h2 id="create-inspiration-heading" role="tab" aria-selected="true" className="m-0 text-lg font-normal leading-8 text-[var(--ink-1)]">
                        灵感发现
                    </h2>
                </div>
                <div className="ml-auto flex min-w-0 items-center gap-2">
                    <label className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-full bg-[var(--surface-soft)] px-3 text-[var(--ink-3)] shadow-[inset_0_0_0_1px_var(--hairline)] focus-within:text-[var(--ink-1)] sm:w-56">
                        <Search className="size-3.5 shrink-0" />
                        <input value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} placeholder="输入作品名称搜索" aria-label="搜索灵感作品" className="h-full min-w-0 flex-1 bg-transparent text-xs text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)]" />
                    </label>
                </div>
            </div>

            </div>

            {loading ? (
                <div className="grid grid-cols-2 items-start gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-label="正在读取灵感作品">
                    {Array.from({ length: 10 }, (_, index) => (
                        <div key={index} className="animate-pulse rounded-[12px] bg-[var(--surface-inset)]" style={{ aspectRatio: SKELETON_RATIOS[index % SKELETON_RATIOS.length] }} />
                    ))}
                </div>
            ) : error ? (
                <div className="flex min-h-36 flex-col items-center justify-center gap-2 text-center">
                    <p className="text-xs text-[#9a5b5b] dark:text-[#d49a9a]">{error}</p>
                    <button type="button" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#697381] hover:text-[#20242a] dark:text-[#9aa3af] dark:hover:text-white" onClick={() => setReloadToken((value) => value + 1)}>
                        <RefreshCw className="size-3.5" /> 重新读取
                    </button>
                </div>
            ) : items.length ? (
                <>
                    {/* 列式瀑布流：外层 flex 均分列，卡片按最短列优先分配 */}
                    <ColumnMasonry className="gap-1" ariaLabel="灵感作品列表" items={masonryItems} />
                    <div ref={sentinelRef} className="flex h-16 items-center justify-center text-xs text-[var(--ink-3)]">
                        {loadingMore ? (
                            <span className="inline-flex items-center gap-1.5">
                                <LoaderCircle className="size-3.5 animate-spin" /> 加载中…
                            </span>
                        ) : !nextCursor ? (
                            "已经到底了"
                        ) : null}
                    </div>
                </>
            ) : (
                <>
                    {/* 没有公开作品时，用本地预设图片/视频直接展示列式瀑布流效果 */}
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-3)]">
                        <span>{keyword ? `没有找到与「${keyword}」相关的作品，以下为预设示例` : "当前分类还没有公开作品，以下为预设示例"}</span>
                        <Link href="/me?tab=works" className="text-[var(--brand-600)] hover:underline">
                            去发布第一个作品 →
                        </Link>
                    </div>
                    <ColumnMasonry className="gap-1" ariaLabel="预设示例瀑布流" items={presetItems} />
                </>
            )}
            {zoom ? (
                <img
                    src={zoom.src}
                    alt=""
                    aria-hidden
                    className="pointer-events-none fixed z-[1100] rounded-[12px] object-cover shadow-2xl transition-all duration-[260ms] ease-[cubic-bezier(.2,0,0,1)]"
                    style={
                        zoom.phase === "start"
                            ? { left: zoom.rect.left, top: zoom.rect.top, width: zoom.rect.width, height: zoom.rect.height, opacity: 1 }
                            : { left: "50%", top: "50%", width: "min(72vw, 900px)", height: `min(${Math.round((zoom.rect.height / zoom.rect.width) * 72)}vw, ${Math.round((zoom.rect.height / zoom.rect.width) * 900)}px, 80vh)`, transform: "translate(-50%, -50%)", opacity: 0.9 }
                    }
                />
            ) : null}
            <PublicWorkPreviewModal
                slug={previewSlug || undefined}
                imageImporting={importingSlug === previewSlug}
                onUseReferences={onUseReferences}
                onSelect={setPreviewSlug}
                onClose={() => setPreviewSlug("")}
                onOpenCreator={setCreatorUsername}
                onUsePrompt={(prompt) => {
                    onUsePrompt(prompt);
                    setPreviewSlug("");
                }}
                onUseImage={
                    previewItem?.preview?.mediaType === "image"
                        ? async () => {
                              await importImage(previewItem);
                              setPreviewSlug("");
                          }
                        : undefined
                }
            />
            <PublicCreatorModal username={creatorUsername || undefined} nextPath="/create" onClose={() => setCreatorUsername("")} />

            <PromptDetailDialog
                prompt={selectedPrompt}
                onClose={() => setSelectedPrompt(null)}
                onCopy={(prompt) => { void navigator.clipboard.writeText(prompt).catch(() => undefined); }}
            />
        </section>
    );
}

function InspirationCard({
    item,
    wide = false,
    importing,
    onOpen,
    onOpenAuthor,
    onUsePrompt,
    onUseImage,
}: {
    item: PublicGalleryItem;
    wide?: boolean;
    importing: boolean;
    onOpen: (element: HTMLElement | null) => void;
    onOpenAuthor: (username: string) => void;
    onUsePrompt: (prompt: string) => void;
    onUseImage: () => void;
}) {
    const { message } = App.useApp();
    const image = item.preview?.mediaType === "image";
    const authorUsername = item.authorUsername;
    const menuItems: MenuProps["items"] = [
        item.publicPrompt ? { key: "prompt", icon: <FileText className="size-4" />, label: "使用提示词" } : null,
        item.publicPrompt ? { key: "copy", icon: <Copy className="size-4" />, label: "复制提示词" } : null,
        image ? { key: "image", icon: <ImagePlus className="size-4" />, label: "使用图片" } : null,
    ].filter(Boolean) as MenuProps["items"];

    const runAction: MenuProps["onClick"] = ({ key }) => {
        if (key === "prompt") return onUsePrompt(item.publicPrompt);
        if (key === "image") return onUseImage();
        if (key === "copy") {
            void navigator.clipboard
                .writeText(item.publicPrompt)
                .then(() => message.success("提示词已复制"))
                .catch(() => message.error("复制失败，请打开作品详情后手动复制"));
        }
    };

    const videoRef = useRef<HTMLVideoElement>(null);
    const isVideo = item.preview?.mediaType === "video";
    const [ratio, setRatio] = useState<number>();
    const articleRef = useRef<HTMLElement>(null);
    const previewSrc = image ? imagePreviewUrl(item.preview!.url, wide ? 1280 : 640) : "";
    useEffect(() => {
        if (!previewSrc) return;
        const probe = new Image();
        probe.onload = () => setRatio(clampRatio(probe.naturalWidth, probe.naturalHeight));
        probe.src = previewSrc;
        return () => {
            probe.onload = null;
        };
    }, [previewSrc]);
    /* hover 播放视频预览（参照 Seko：封面 → 动态画面），移出后回到首帧 */
    const playPreview = () => {
        const video = videoRef.current;
        if (!video) return;
        video.currentTime = 0;
        void video.play().catch(() => undefined);
    };
    const stopPreview = () => {
        const video = videoRef.current;
        if (!video) return;
        video.pause();
        video.currentTime = 0;
    };

    return (
        <article
            ref={articleRef}
            role="listitem"
            data-wide={wide || undefined}
            className="group relative w-full min-w-0 overflow-hidden rounded-[12px] bg-[var(--surface-inset)] text-white"
            /* 大卡横跨两列：比例压扁一些（至少 4:3 横幅），避免一张图占半屏 */
            style={{ aspectRatio: wide ? Math.max(ratio ?? 1.6, 1.33) : (ratio ?? (isVideo ? 16 / 9 : 4 / 5)) }} onMouseEnter={playPreview} onMouseLeave={stopPreview}>
            <button type="button" className="absolute inset-0 z-10 block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#6e87db]" onClick={() => onOpen(articleRef.current)} aria-label={`查看作品：${item.title}`} aria-haspopup="dialog" />
            {image ? (
                <LazyMediaImage src={previewSrc} alt={item.title} containerClassName="absolute inset-0 size-full" imageClassName="size-full object-cover transition-transform duration-500 group-hover:scale-[1.04]" />
            ) : isVideo ? (
                <video
                    ref={videoRef}
                    src={`${item.preview!.url}#t=0.1`}
                    muted
                    loop
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={(event) => setRatio(clampRatio(event.currentTarget.videoWidth, event.currentTarget.videoHeight))}
                    className="pointer-events-none absolute inset-0 size-full object-cover"
                />
            ) : (
                <span className="absolute inset-0 grid place-items-center text-[#8b949f] dark:text-[#737d89]">
                    <ImagePlus className="size-7" />
                </span>
            )}
            {wide ? <span className="pointer-events-none absolute left-2.5 top-2.5 z-20 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">精选</span> : null}
            {isVideo ? (
                <span className="pointer-events-none absolute left-2 top-2 z-20 grid size-6 place-items-center rounded-md bg-black/45 text-white backdrop-blur-sm" title="视频作品">
                    <Video className="size-3.5" />
                </span>
            ) : null}

            {/* 文字信息平时隐藏，只留纯画面；悬停时底部渐隐浮出标题、作者与操作（参考 Seko / 小红书式瀑布流） */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 translate-y-2 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-3 pb-2.5 pt-10 opacity-0 transition duration-300 group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100">
                <div className={cn("truncate font-medium [text-shadow:0_1px_6px_rgba(0,0,0,.4)]", wide ? "text-[16px]" : "text-[13px]")}>{item.title || "未命名作品"}</div>
                <div className="pointer-events-auto mt-1 flex min-w-0 items-center justify-between gap-2 text-[11.5px] text-white/80">
                    {authorUsername ? (
                        <button
                            type="button"
                            className="flex min-w-0 items-center gap-1.5 rounded-sm text-left transition hover:text-white focus-visible:outline-none"
                            aria-label={`查看 ${item.authorName || authorUsername} 的主页`}
                            aria-haspopup="dialog"
                            onClick={() => onOpenAuthor(authorUsername)}
                        >
                            <AuthorAvatar item={item} />
                            <span className="truncate">{item.authorName || "匿名作者"}</span>
                        </button>
                    ) : (
                        <span className="flex min-w-0 items-center gap-1.5">
                            <AuthorAvatar item={item} />
                            <span className="truncate">{item.authorName || "匿名作者"}</span>
                        </span>
                    )}
                    <span className="flex shrink-0 items-center gap-2 tabular-nums [&_button]:!text-white/85">
                        <span className="inline-flex items-center gap-1" title="访问">
                            <Eye className="size-3.5" />
                            {item.viewCount}
                        </span>
                        <PublicWorkLikeButton slug={item.slug} initialCount={item.likeCount} compact nextPath="/create" />
                        {menuItems?.length ? (
                            <Dropdown menu={{ items: menuItems, onClick: runAction }} trigger={["click"]} placement="bottomRight">
                                <button
                                    type="button"
                                    disabled={importing}
                                    className="grid size-6 place-items-center rounded-md transition hover:bg-white/15 disabled:cursor-wait disabled:opacity-60"
                                    aria-label={`使用作品：${item.title}`}
                                    aria-haspopup="menu"
                                >
                                    {importing ? <LoaderCircle className="size-3.5 animate-spin" /> : <Ellipsis className="size-4" />}
                                </button>
                            </Dropdown>
                        ) : null}
                    </span>
                </div>
            </div>
        </article>
    );
}

function AuthorAvatar({ item }: { item: PublicGalleryItem }) {
    return (
        <span className="grid size-5 shrink-0 place-items-center overflow-hidden rounded-full bg-[#20242a] text-[8px] font-semibold text-white dark:bg-[#f3f5f7] dark:text-[#20242a]">
            {item.authorAvatarUrl ? <img src={item.authorAvatarUrl} alt="" className="size-full object-cover" loading="lazy" /> : userAvatarFallback(item.authorName || "匿名作者")}
        </span>
    );
}


/** 提示词库卡片：封面图 + 标题 + 分类，点击直接用这条提示词生成。 */
function PromptCard({ prompt, onOpen }: { prompt: Prompt; onOpen: () => void }) {
    return (
        <article
            className="group relative w-full cursor-pointer overflow-hidden rounded-[12px] bg-[var(--surface-inset)]"
            onClick={onOpen}
            title={`查看提示词：${prompt.title}`}
        >
            <img src={prompt.coverUrl} alt={prompt.title} loading="lazy" className="block aspect-[4/5] w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]" />
            <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white backdrop-blur-sm">提示词</span>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-0.5 bg-gradient-to-t from-black/75 to-transparent px-2.5 pb-2 pt-8">
                <span className="truncate text-[13px] font-medium text-white [text-shadow:0_1px_6px_rgba(0,0,0,.4)]">{prompt.title}</span>
                {prompt.category ? <span className="truncate text-[10px] text-white/70">{prompt.category}</span> : null}
            </span>
        </article>
    );
}
