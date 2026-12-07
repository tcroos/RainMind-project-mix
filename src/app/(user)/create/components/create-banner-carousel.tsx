"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/**
 * 首页 Banner 轮播（参照 Seko）：中间一张大图，两侧各露半张，侧边图压暗；
 * 左右圆形磨砂箭头、底部条形指示器（当前项拉长），5 秒自动播放，悬停暂停。
 * 内容是运营位（功能上新、活动、教程），不再取作品广场的图——那些已经在下面的灵感发现里。
 */
type Slide = { key: string; tag: string; title: string; subtitle?: string; image: string; href?: string; cta: string };

const SLIDES: Slide[] = [
    { key: "seedream-26", tag: "模型上新", title: "", image: "/carousel/seedream-2.6.webp", href: "/image", cta: "去生图" },
    { key: "creator-alliance", tag: "生态活动", title: "", image: "/carousel/creator-alliance.jpg", href: "/community", cta: "了解详情" },
    { key: "seedance-flash", tag: "极速生成", title: "", image: "/carousel/seedance-2.5-flash.jpg", href: "/video", cta: "去生视频" },
];

const AUTOPLAY_MS = 5000;

export function CreateBannerCarousel() {
    // 后台配置的轮播项；未加载/未配置时用内置默认三条
    const [slides, setSlides] = useState<Slide[]>(SLIDES);
    const [active, setActive] = useState(0);
    const pausedRef = useRef(false);

    useEffect(() => {
        let alive = true;
        fetch("/api/carousel")
            .then((res) => (res.ok ? res.json() : null))
            .then((payload) => {
                const list = payload?.config?.slides;
                if (alive && Array.isArray(list) && list.length) {
                    setSlides(list as Slide[]);
                    setActive(0);
                }
            })
            .catch(() => {});
        return () => { alive = false; };
    }, []);

    const count = slides.length;
    const go = useCallback((next: number) => setActive(((next % count) + count) % count), [count]);

    useEffect(() => {
        const timer = window.setInterval(() => {
            if (!pausedRef.current) setActive((index) => (index + 1) % count);
        }, AUTOPLAY_MS);
        return () => window.clearInterval(timer);
    }, [count]);

    if (!count) return null;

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
                                <Link href={slide.href || "#"} tabIndex={offset === 0 ? 0 : -1} className="relative block size-full" onClick={(event) => offset !== 0 && (event.preventDefault(), go(index))}>
                                    <img src={slide.image} alt={slide.title} draggable={false} className="size-full object-cover" loading={index < 3 ? "eager" : "lazy"} decoding="async" />
                                    <span className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/60 to-transparent" />
                                    <span className="absolute bottom-4 left-5 right-5 text-white">
                                        <span className="mb-1.5 inline-flex rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm">{slide.tag}</span>
                                        {slide.title ? <strong className="block truncate text-lg font-semibold sm:text-xl">{slide.title}</strong> : null}
                                        <span className="mt-1 flex items-center justify-between gap-3">
                                            {slide.subtitle ? <span className="block min-w-0 truncate text-xs text-white/75 sm:text-sm">{slide.subtitle}</span> : <span />}
                                            <span className="shrink-0 rounded-full bg-white px-3 py-1 text-xs font-medium text-[#18181b]">{slide.cta}</span>
                                        </span>
                                    </span>
                                    <span className={cn("pointer-events-none absolute inset-0 bg-black/40 transition-opacity duration-500", offset === 0 ? "opacity-0" : "opacity-100")} />
                                </Link>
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
