"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";

/**
 * 首页 Banner 轮播（参照 Seko）：中间一张大图，两侧各露半张，侧边图压暗；
 * 左右圆形磨砂箭头、底部条形指示器（当前项拉长），5 秒自动播放，悬停暂停。
 * 内容是运营位（功能上新、活动、教程），不再取作品广场的图——那些已经在下面的灵感发现里。
 */
type Slide = { key: string; tag: string; title: string; subtitle?: string; image: string; href?: string; cta: string };

const AUTOPLAY_MS = 5000;
const REQUEST_TIMEOUT_MS = 8000;

const CACHE_KEY = "rainmind-carousel-slides-v3";

function subscribeToCarouselCache(onChange: () => void) {
    window.addEventListener("storage", onChange);
    return () => window.removeEventListener("storage", onChange);
}

function readCarouselCache() {
    try {
        return window.localStorage.getItem(CACHE_KEY);
    } catch {
        return null;
    }
}

function readInitialCarouselCache() {
    return null;
}

export function CreateBannerCarousel() {
    // 浏览器缓存只在 hydration 完成后参与渲染，首帧必须与服务端相同。
    const cached = useSyncExternalStore(subscribeToCarouselCache, readCarouselCache, readInitialCarouselCache);
    const cachedSlides = useMemo(() => {
        try {
            const parsed = cached ? (JSON.parse(cached) as Slide[]) : [];
            return Array.isArray(parsed) && parsed.length ? parsed : null;
        } catch {
            return null;
        }
    }, [cached]);
    const [serverSlides, setServerSlides] = useState<Slide[] | null>(null);
    const [requestFailed, setRequestFailed] = useState(false);
    const [originals, setOriginals] = useState<Set<string>>(() => new Set());
    const [prefetch, setPrefetch] = useState(false);
    const [broken, setBroken] = useState<Set<string>>(() => new Set());
    const source = serverSlides ?? (requestFailed ? cachedSlides : null) ?? [];
    const slides = source.filter(slide => slide?.image && !broken.has(slide.image));
    const [active, setActive] = useState(0);
    const pausedRef = useRef(false);

    useEffect(() => {
        let alive = true;
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        fetch("/api/carousel", { signal: controller.signal })
            .then((res) => {
                if (!res.ok) throw new Error("轮播配置加载失败");
                return res.json();
            })
            .then((payload) => {
                const list = payload?.config?.slides;
                if (!alive) return;
                if (!Array.isArray(list) || !list.length) throw new Error("轮播配置为空");
                setServerSlides(list as Slide[]);
                setActive(0);
                try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
            })
            .catch(() => { if (alive) setRequestFailed(true); })
            .finally(() => window.clearTimeout(timeout));
        return () => {
            alive = false;
            window.clearTimeout(timeout);
            controller.abort();
        };
    }, []);

    const count = slides.length;
    const go = useCallback((next: number) => setActive(count ? ((next % count) + count) % count : 0), [count]);

    useEffect(() => {
        if (count < 2) return;
        const timer = window.setInterval(() => {
            if (!pausedRef.current) setActive((index) => (index + 1) % count);
        }, AUTOPLAY_MS);
        return () => window.clearInterval(timer);
    }, [count]);

    if (!count && (source.length || requestFailed)) return null;
    if (!count) {
        return <section className="mt-26 w-full sm:mt-26" aria-roledescription="carousel" aria-label="活动与推荐"><div className="relative mx-auto aspect-[16/7] w-full animate-pulse rounded-[14px] bg-[var(--surface-soft)] sm:aspect-[56/10]" /></section>;
    }

    return (
        <section className="mt-26 w-full sm:mt-26" aria-roledescription="carousel" aria-label="活动与推荐" data-testid="create-banner-carousel">
            <div
                className="relative overflow-hidden"
                onMouseEnter={() => (pausedRef.current = true)}
                onMouseLeave={() => (pausedRef.current = false)}
            >
                {/* 尺寸与 Seko 实测一致：卡片宽 41.3%（移动端 78%）、高 = 容器高（约 5.6:1），
                 * 左右卡不缩小，只旋转 20° 并向内平移，让外侧圆角正好贴住容器边缘。 */}
                <div className="relative mx-auto aspect-[16/7] w-full [perspective:1200px] [--banner-shift:86%] sm:aspect-[56/10] sm:[--banner-shift:62%]">
                    {slides.map((slide, index) => {
                        let offset = index - active;
                        if (offset > count / 2) offset -= count;
                        if (offset < -count / 2) offset += count;
                        const visible = Math.abs(offset) <= 1;
                        /* 折叠式（对齐 Seko 实测）：中间卡正对，左右卡 rotateY(20°) 并向内平移，
                         * 外侧边缘正好贴住容器边缘，因此圆角完整可见；左右卡与中间卡同高、同宽。 */
                        const rotate = -offset * 20;
                        const optimize = slide.image.startsWith("/api/carousel/media/") && !slide.image.endsWith(".gif") && !originals.has(slide.image);
                        const image = (
                            <>
                                {(visible || prefetch) && <img
                                    fetchPriority={offset === 0 ? "high" : "low"}
                                    srcSet={optimize ? slide.image + ".800.webp 800w, " + slide.image + ".1600.webp 1600w" : undefined}
                                    sizes={optimize ? "(max-width: 640px) 78vw, 42vw" : undefined}
                                    onLoad={() => { if (offset === 0) setPrefetch(true); }}
                                    onError={() => {
                                    if (optimize) {
                                        setOriginals(previous => new Set(previous).add(slide.image));
                                        return;
                                    }
                                    setBroken(previous => new Set(previous).add(slide.image));
                                    setActive(0);
                                    pausedRef.current = false;
                                }} src={slide.image} alt={slide.title} draggable={false} className="size-full object-cover" loading={visible ? "eager" : "lazy"} decoding="async" />}
                                <span className={cn("pointer-events-none absolute inset-0 bg-black/40 transition-opacity duration-500", offset === 0 ? "opacity-0" : "opacity-100")} />
                            </>
                        );
                        return (
                            <div
                                key={slide.key}
                                className={cn(
                                    "absolute top-0 h-full w-[78%] origin-center overflow-hidden rounded-[14px] border [backface-visibility:hidden] transition-[transform,opacity] duration-500 ease-[cubic-bezier(.22,.61,.36,1)]",
                                    // 左右卡有轻微 3D 放大，收 8% 高度避免上下圆角被容器裁掉；当前卡边框更亮（对齐 Seko）
                                    offset === 0 ? "border-white/20 sm:w-[41.3%]" : "border-white/10 sm:top-[4%] sm:h-[92%] sm:w-[41.3%]",
                                    visible ? "opacity-100" : "pointer-events-none opacity-0",
                                )}
                                style={{ left: "50%", transform: `translateX(calc(-50% + (${offset}) * var(--banner-shift))) rotateY(${rotate}deg)`, zIndex: offset === 0 ? 2 : 1 }}
                                aria-hidden={offset !== 0}
                            >
                                {offset !== 0 ? (
                                    <button type="button" tabIndex={-1} className="relative block size-full cursor-pointer" onClick={() => go(index)}>{image}</button>
                                ) : slide.href ? (
                                    <Link href={slide.href} className="relative block size-full">{image}</Link>
                                ) : (
                                    <div className="relative size-full">{image}</div>
                                )}
                            </div>
                        );
                    })}
                </div>
                <button type="button" aria-label="上一张" onClick={() => go(active - 1)} className="absolute left-3.5 top-1/2 z-30 grid size-7 -translate-y-1/2 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-[6px] transition hover:border-white/30 hover:bg-white/20">
                    <ChevronLeft className="size-4" />
                </button>
                <button type="button" aria-label="下一张" onClick={() => go(active + 1)} className="absolute right-3.5 top-1/2 z-30 grid size-7 -translate-y-1/2 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-[6px] transition hover:border-white/30 hover:bg-white/20">
                    <ChevronRight className="size-4" />
                </button>
            </div>
            <div className="mt-3 flex h-1 items-center justify-center gap-[3px]">
                {slides.map((slide, index) => (
                    <button
                        key={slide.key}
                        type="button"
                        aria-label={`第 ${index + 1} 张`}
                        aria-current={index === active}
                        onClick={() => go(index)}
                        className={cn("h-1 rounded-[2px] transition-[width,background-color] duration-300", index === active ? "w-9 bg-[var(--ink-1)]" : "w-4 bg-[var(--ink-1)]/20")}
                    />
                ))}
            </div>
        </section>
    );
}
