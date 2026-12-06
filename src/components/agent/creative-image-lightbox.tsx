"use client";

import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut, Tag } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { imagePreviewUrl } from "@/lib/media-image-url";

export type LightboxItem = {
    url: string;
    title: string;
    width?: number;
    height?: number;
    bytes?: number;
    model?: string;
    createdAt?: number;
    prompt?: string;
    mimeType?: string;
};

function formatBytes(bytes?: number) {
    if (!bytes || bytes <= 0) return "";
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
}
function formatDate(ts?: number) {
    if (!ts) return "";
    const d = new Date(ts);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}
function formatLabel(url: string, mimeType?: string) {
    if (mimeType) return mimeType.split("/")[1]?.toUpperCase() || "";
    const m = url.match(/\.(png|jpe?g|webp|gif|avif)(?:\?|$)/i);
    return m ? m[1].toUpperCase() : "";
}
function ratioLabel(w?: number, h?: number) {
    if (!w || !h) return "";
    const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
    const d = g(w, h);
    const x = w / d, y = h / d;
    if (x === 16 && y === 9) return "16:9";
    if (x === 9 && y === 16) return "9:16";
    if (x === 1 && y === 1) return "1:1";
    if (x === 4 && y === 3) return "4:3";
    if (x === 3 && y === 4) return "3:4";
    return `${x}:${y}`;
}

/** 图片预览：挂载主内容区、不遮侧栏；模糊聚焦背景 + 主题自适应信息浮层 + 贴图的左右切换 + 点击空白关闭。 */
export function CreativeImageLightbox({ items, initialIndex = 0, onClose }: { items: LightboxItem[]; initialIndex?: number; onClose: () => void }) {
    const [index, setIndex] = useState(initialIndex);
    const [zoom, setZoom] = useState(1);
    const [infoOpen, setInfoOpen] = useState(true);
    // 双缓冲背景：记录已加载的模糊图，切图时新图没好之前保留上一张背景，避免"模糊直接消失"
    const [loadedBg, setLoadedBg] = useState<Set<string>>(() => new Set());
    const [lastGoodBg, setLastGoodBg] = useState<string>("");
    const item = items[index] || items[0];

    const go = useCallback((dir: number) => {
        setIndex((i) => (i + dir + items.length) % items.length);
        setZoom(1);
    }, [items.length]);

    // 预加载相邻一张的大图和模糊图，切换时不再现加载卡顿
    useEffect(() => {
        if (items.length < 2) return;
        const neighbors = [items[(index + 1) % items.length], items[(index - 1 + items.length) % items.length]];
        for (const it of neighbors) {
            if (!it) continue;
            const bg = new Image();
            bg.src = imagePreviewUrl(it.url, 80);
            const big = new Image();
            big.src = imagePreviewUrl(it.url, 1920);
        }
    }, [index, items]);

    const [container, setContainer] = useState<HTMLElement | null>(null);
    useEffect(() => {
        setContainer(document.getElementById("workspace-content") || document.body);
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowRight" && items.length > 1) go(1);
            if (e.key === "ArrowLeft" && items.length > 1) go(-1);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose, go, items.length]);

    const largeUrl = imagePreviewUrl(item.url, 1920);
    const blurUrl = imagePreviewUrl(item.url, 80);
    const format = formatLabel(item.url, item.mimeType);
    const ratio = ratioLabel(item.width, item.height);
    const stop = (e: React.MouseEvent) => e.stopPropagation();

    if (!container) return null;

    return createPortal(
        <div className="absolute inset-0 z-[1000] overflow-hidden" role="dialog" aria-modal="true" aria-label="图片预览" onClick={onClose}>
            {/* 背景：新模糊图加载好之前保留上一张，绝不出现"背景消失"的空档 */}
            <img
                src={blurUrl}
                alt=""
                aria-hidden
                onLoad={() => {
                    setLoadedBg((prev) => (prev.has(blurUrl) ? prev : new Set(prev).add(blurUrl)));
                    setLastGoodBg(blurUrl);
                }}
                className={`pointer-events-none absolute inset-0 size-full scale-110 object-cover blur-2xl transition-opacity duration-300 ${loadedBg.has(blurUrl) ? "opacity-100" : "opacity-0"}`}
            />
            {!loadedBg.has(blurUrl) && lastGoodBg ? (
                <img src={lastGoodBg} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-110 object-cover blur-2xl" />
            ) : null}
            <div className="pointer-events-none absolute inset-0 bg-[var(--surface-canvas)]/55 dark:bg-black/50" aria-hidden />

            {/* 右上：下载 / 关闭 */}
            <div className="absolute right-5 top-4 z-30 flex gap-2" onClick={stop}>
                <a href={item.url} download target="_blank" rel="noreferrer" className="grid size-9 place-items-center rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)] text-[var(--ink-1)] shadow-sm transition hover:bg-[var(--surface-hover)]" aria-label="下载图片"><Download className="size-4.5" /></a>
                <button type="button" onClick={onClose} className="grid size-9 place-items-center rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)] text-[var(--ink-1)] shadow-sm transition hover:bg-[var(--surface-hover)]" aria-label="关闭预览"><X className="size-5" /></button>
            </div>

            {/* 左上信息浮层：跟随主题变量 */}
            <div className={`absolute left-5 top-4 z-30 rounded-lg border border-[var(--hairline)] bg-[var(--surface-panel)]/90 p-3 text-[var(--ink-1)] shadow-xl backdrop-blur-xl transition-all ${infoOpen ? "w-[268px]" : "w-auto"}`} onClick={stop}>
                <button type="button" onClick={() => setInfoOpen((v) => !v)} className="flex w-full items-center justify-between text-[12px] font-medium" aria-label="折叠信息">
                    <span>更多</span>
                    <X className="size-3.5 text-[var(--ink-3)]" />
                </button>
                {infoOpen ? (
                    <>
                        <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-2)]">
                            <ZoomOut className="size-3.5" />
                            <input type="range" min="25" max="400" value={Math.round(zoom * 100)} onChange={(e) => setZoom(Number(e.target.value) / 100)} className="h-1 flex-1" aria-label="缩放比例" />
                            <ZoomIn className="size-3.5" />
                            <span className="w-9 text-right tabular-nums">{Math.round(zoom * 100)}%</span>
                        </div>
                        <div className="mt-2.5 space-y-1 border-t border-[var(--hairline)] pt-2 text-[11px]">
                            {item.width && item.height ? (<div className="flex justify-between gap-2"><span className="shrink-0 text-[var(--ink-3)]">尺寸</span><span className="truncate">{item.width} × {item.height}</span></div>) : null}
                            {item.bytes ? (<div className="flex justify-between gap-2"><span className="shrink-0 text-[var(--ink-3)]">大小</span><span>{formatBytes(item.bytes)}</span></div>) : null}
                            {format ? (<div className="flex justify-between gap-2"><span className="shrink-0 text-[var(--ink-3)]">格式</span><span>{format} {item.createdAt ? ` · ${formatDate(item.createdAt)}` : ""}</span></div>) : null}
                            {item.model ? (<div className="flex justify-between gap-2"><span className="shrink-0 text-[var(--ink-3)]">模型</span><span className="truncate">{item.model}</span></div>) : null}
                        </div>
                        {item.prompt ? (<div className="mt-2 border-t border-[var(--hairline)] pt-2"><p className="max-h-32 overflow-y-auto pr-1 text-[11px] leading-[1.5] text-[var(--ink-2)]">{item.prompt}</p></div>) : null}
                        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--hairline)] pt-2">
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-inset)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]"><Tag className="size-2.5" />添加标签</span>
                            {ratio ? <span className="rounded bg-[var(--surface-inset)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]">{ratio}</span> : null}
                            {format ? <span className="rounded bg-[var(--surface-inset)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]">{format}</span> : null}
                        </div>
                    </>
                ) : null}
            </div>

            {/* 中间：图片本身 + 贴着图片的左右切换 */}
            <div className="absolute inset-x-0 top-14 bottom-24 flex items-center justify-center px-6">
                <div className="relative inline-flex max-h-full max-w-full items-center" onClick={stop}>
                    {items.length > 1 ? (
                        <button type="button" onClick={() => go(-1)} className="absolute -left-13 z-20 grid size-10 place-items-center rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)]/85 text-[var(--ink-1)] shadow-md backdrop-blur-md transition hover:bg-[var(--surface-panel)]" aria-label="上一张"><ChevronLeft className="size-6" /></button>
                    ) : null}
                    <img src={largeUrl} alt={item.title} className="max-h-[calc(100dvh-11rem)] max-w-full rounded-md object-contain shadow-2xl" style={{ transform: `scale(${zoom})` }} onClick={onClose} />
                    {items.length > 1 ? (
                        <button type="button" onClick={() => go(1)} className="absolute -right-13 z-20 grid size-10 place-items-center rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)]/85 text-[var(--ink-1)] shadow-md backdrop-blur-md transition hover:bg-[var(--surface-panel)]" aria-label="下一张"><ChevronRight className="size-6" /></button>
                    ) : null}
                </div>
            </div>

            {/* 底部胶片条 */}
            {items.length > 1 ? (
                <div className="absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-1.5 pb-3" onClick={stop}>
                    <div className="rounded-lg border border-[var(--hairline)] bg-[var(--surface-panel)]/80 px-3 py-1 text-[11px] text-[var(--ink-2)] backdrop-blur-md">{index + 1} / {items.length}</div>
                    <div className="hide-scrollbar flex max-w-[80vw] items-center gap-2 overflow-x-auto rounded-xl border border-[var(--hairline)] bg-[var(--surface-panel)]/80 px-3 py-2 backdrop-blur-md">
                        {items.map((it, i) => (
                            <button key={`${it.url}-${i}`} type="button" onClick={() => { setIndex(i); setZoom(1); }} className={`size-16 shrink-0 overflow-hidden rounded-lg border-2 transition ${i === index ? "border-[var(--brand-500)] shadow-lg" : "border-transparent opacity-55 hover:opacity-100"}`} aria-label={`查看第 ${i + 1} 张`}>
                                <img src={imagePreviewUrl(it.url, 200)} alt="" loading="lazy" className="size-full object-cover" />
                            </button>
                        ))}
                    </div>
                </div>
            ) : null}
        </div>
    , container);
}
