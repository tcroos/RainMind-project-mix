"use client";

import { ChevronLeft, ChevronRight, Download, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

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

/** 全屏图片预览：大图居中 + 左上信息面板 + 底部缩略图胶片条 + 缩放/下载。参考 macOS 预览。 */
export function CreativeImageLightbox({ items, initialIndex = 0, onClose }: { items: LightboxItem[]; initialIndex?: number; onClose: () => void }) {
    const [index, setIndex] = useState(initialIndex);
    const [zoom, setZoom] = useState(1);
    const [infoOpen, setInfoOpen] = useState(true);
    const item = items[index] || items[0];

    const go = useCallback((dir: number) => {
        setIndex((i) => (i + dir + items.length) % items.length);
        setZoom(1);
    }, [items.length]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowRight" && items.length > 1) go(1);
            if (e.key === "ArrowLeft" && items.length > 1) go(-1);
        };
        window.addEventListener("keydown", onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            window.removeEventListener("keydown", onKey);
            document.body.style.overflow = prev;
        };
    }, [onClose, go, items.length]);

    const largeUrl = imagePreviewUrl(item.url, 1920);
    const meta = [
        item.width && item.height ? { label: "尺寸", value: `${item.width} × ${item.height}` } : null,
        item.bytes ? { label: "大小", value: formatBytes(item.bytes) } : null,
        formatLabel(item.url, item.mimeType) ? { label: "格式", value: formatLabel(item.url, item.mimeType) } : null,
        item.createdAt ? { label: "日期", value: formatDate(item.createdAt) } : null,
        item.model ? { label: "模型", value: item.model } : null,
    ].filter(Boolean) as Array<{ label: string; value: string }>;

    return (
        <div className="fixed inset-0 z-[1000] flex flex-col bg-[#0d0e10]" role="dialog" aria-modal="true" aria-label="图片预览">
            <div className="flex h-12 shrink-0 items-center justify-end gap-1.5 px-4 text-white/80">
                <button type="button" onClick={() => setInfoOpen((v) => !v)} className="mr-auto rounded-md px-2.5 py-1 text-xs hover:bg-white/10" aria-label="切换信息面板">
                    {infoOpen ? "隐藏信息" : "显示信息"}
                </button>
                <button type="button" onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))} className="grid size-8 place-items-center rounded-md hover:bg-white/10" aria-label="缩小"><ZoomOut className="size-4" /></button>
                <span className="w-12 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
                <button type="button" onClick={() => setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))} className="grid size-8 place-items-center rounded-md hover:bg-white/10" aria-label="放大"><ZoomIn className="size-4" /></button>
                <button type="button" onClick={() => setZoom(1)} className="grid size-8 place-items-center rounded-md hover:bg-white/10" aria-label="重置缩放"><RotateCcw className="size-4" /></button>
                <a href={item.url} download target="_blank" rel="noreferrer" className="grid size-8 place-items-center rounded-md hover:bg-white/10" aria-label="下载图片"><Download className="size-4" /></a>
                <button type="button" onClick={onClose} className="grid size-8 place-items-center rounded-md hover:bg-white/10" aria-label="关闭预览"><X className="size-5" /></button>
            </div>

            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-4">
                {infoOpen ? (
                    <div className="absolute left-4 top-2 z-10 w-[264px] max-w-[calc(50vw-32px)] rounded-xl border border-white/10 bg-[#1a1c20]/95 p-3.5 text-white shadow-2xl">
                        <div className="mb-2.5 flex items-center justify-between">
                            <span className="text-[13px] font-medium">图片信息</span>
                            <button type="button" onClick={() => setInfoOpen(false)} className="text-white/50 hover:text-white" aria-label="关闭信息"><X className="size-3.5" /></button>
                        </div>
                        <div className="mb-3 flex items-center gap-2">
                            <span className="w-9 shrink-0 text-[11px] text-white/45">缩放</span>
                            <input type="range" min="25" max="400" value={Math.round(zoom * 100)} onChange={(e) => setZoom(Number(e.target.value) / 100)} className="h-1 flex-1 accent-white" aria-label="缩放比例" />
                            <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-white/85">{Math.round(zoom * 100)}%</span>
                        </div>
                        {meta.length ? (
                            <dl className="space-y-1.5 border-y border-white/10 py-2.5 text-[11px]">
                                {meta.map((m) => (
                                    <div key={m.label} className="flex justify-between gap-2">
                                        <dt className="shrink-0 text-white/45">{m.label}</dt>
                                        <dd className="truncate text-right text-white/85">{m.value}</dd>
                                    </div>
                                ))}
                            </dl>
                        ) : null}
                        {item.prompt ? (
                            <div className="mt-2.5">
                                <div className="mb-1 text-[11px] text-white/45">提示词</div>
                                <p className="max-h-40 overflow-y-auto pr-1.5 text-[11px] leading-[1.55] text-white/80">{item.prompt}</p>
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {items.length > 1 ? (
                    <button type="button" onClick={() => go(-1)} className="absolute left-2 z-10 grid size-9 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="上一张"><ChevronLeft className="size-5" /></button>
                ) : null}
                <img src={largeUrl} alt={item.title} className="max-h-full max-w-full object-contain" style={{ transform: `scale(${zoom})` }} />
                {items.length > 1 ? (
                    <button type="button" onClick={() => go(1)} className="absolute right-2 z-10 grid size-9 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="下一张"><ChevronRight className="size-5" /></button>
                ) : null}
            </div>

            {items.length > 1 ? (
                <div className="flex shrink-0 justify-center px-4 py-3">
                    <div className="hide-scrollbar flex max-w-full gap-2 overflow-x-auto rounded-lg border border-white/10 bg-white/5 p-1.5">
                        {items.map((it, i) => (
                            <button key={`${it.url}-${i}`} type="button" onClick={() => { setIndex(i); setZoom(1); }} className={`size-14 shrink-0 overflow-hidden rounded-md border-2 transition ${i === index ? "border-white" : "border-transparent opacity-55 hover:opacity-100"}`} aria-label={`查看第 ${i + 1} 张`}>
                                <img src={imagePreviewUrl(it.url, 160)} alt="" loading="lazy" className="size-full object-cover" />
                            </button>
                        ))}
                    </div>
                </div>
            ) : null}
        </div>
    );
}
