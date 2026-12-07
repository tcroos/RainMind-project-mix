"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Input, Popconfirm, Space, message } from "antd";
import { ArrowUp, ArrowDown, Trash2, Plus, RefreshCw, Save } from "lucide-react";

type Slide = {
    key: string;
    tag: string;
    title: string;
    subtitle?: string;
    image: string;
    href?: string;
    cta: string;
};

function newSlide(index: number): Slide {
    return { key: `slide-${Date.now()}-${index}`, tag: "", title: "", subtitle: "", image: "", href: "", cta: "了解详情" };
}

export function CarouselManagerPanel() {
    const [slides, setSlides] = useState<Slide[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch("/api/admin/carousel");
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || "读取配置失败");
            const list = (payload.config?.slides || []) as Slide[];
            setSlides(list.map((s) => ({ ...s, subtitle: s.subtitle || "", href: s.href || "" })));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取配置失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    const update = (index: number, patch: Partial<Slide>) => {
        setSlides((current) => current.map((s, i) => (i === index ? { ...s, ...patch } : s)));
    };

    const move = (index: number, delta: number) => {
        setSlides((current) => {
            const target = index + delta;
            if (target < 0 || target >= current.length) return current;
            const next = [...current];
            [next[index], next[target]] = [next[target], next[index]];
            return next;
        });
    };

    const save = async () => {
        if (!slides.length) { message.warning("至少保留一个轮播项，或留空将恢复默认轮播"); }
        const invalid = slides.findIndex((s) => !s.image.trim());
        if (invalid >= 0) { message.error(`第 ${invalid + 1} 项图片链接不能为空`); return; }
        setSaving(true);
        try {
            const res = await fetch("/api/admin/carousel", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ slides }),
            });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || "保存失败");
            message.success("已保存，首页刷新后生效");
            await load();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存失败");
        } finally {
            setSaving(false);
        }
    };

    const [uploading, setUploading] = useState<number | null>(null);
    const fileInputRefs = useRef<Record<number, HTMLInputElement | null>>({});

    const uploadImage = async (index: number, file: File) => {
        setUploading(index);
        try {
            const form = new FormData();
            form.append("file", file);
            const res = await fetch("/api/admin/carousel/upload", { method: "POST", body: form });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || "上传失败");
            update(index, { image: payload.url });
            message.success("图片已上传，记得点保存");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传失败");
        } finally {
            setUploading(null);
        }
    };

    return (
        <div className="flex flex-col gap-4">
            <Space wrap>
                <Button type="primary" icon={<Plus />} onClick={() => setSlides((current) => [...current, newSlide(current.length)])}>新增轮播</Button>
                <Button icon={<Save />} type="primary" loading={saving} onClick={() => void save()}>保存</Button>
                <Button icon={<RefreshCw />} loading={loading} onClick={() => void load()}>刷新</Button>
                <span className="text-[12px] text-[var(--ink-3)]">共 {slides.length} 项 · 图片/跳转/分类胶囊均可编辑，拖动箭头调整顺序</span>
            </Space>

            {slides.map((slide, index) => (
                <div key={slide.key} className="rounded-lg border border-[var(--border)] bg-[var(--surface-soft)] p-3">
                    <div className="mb-3 flex items-center justify-between gap-2">
                        <strong className="text-[13px] text-[var(--ink-1)]">第 {index + 1} 项</strong>
                        <Space size="small">
                            <Button size="small" icon={<ArrowUp />} disabled={index === 0} onClick={() => move(index, -1)} aria-label="上移" />
                            <Button size="small" icon={<ArrowDown />} disabled={index === slides.length - 1} onClick={() => move(index, 1)} aria-label="下移" />
                            <Popconfirm title="删除这一项？" okText="删除" cancelText="取消" onConfirm={() => setSlides((current) => current.filter((_, i) => i !== index))}>
                                <Button size="small" danger icon={<Trash2 />}>删除</Button>
                            </Popconfirm>
                        </Space>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex flex-col gap-1">
                            <span className="text-[12px] text-[var(--ink-2)]">图片链接（必填，可上传或填对象存储公开链接）</span>
                            <Space.Compact className="w-full">
                                <Input value={slide.image} placeholder="上传、https://... 或 /carousel/xxx.webp" onChange={(e) => update(index, { image: e.target.value })} />
                                <Button loading={uploading === index} onClick={() => fileInputRefs.current[index]?.click()}>上传</Button>
                            </Space.Compact>
                            <input
                                ref={(el) => { fileInputRefs.current[index] = el; }}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                className="hidden"
                                onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadImage(index, f); e.target.value = ""; }}
                            />
                        </label>
                        <label className="flex flex-col gap-1">
                            <span className="text-[12px] text-[var(--ink-2)]">跳转链接</span>
                            <Input value={slide.href || ""} placeholder="/image · https://..." onChange={(e) => update(index, { href: e.target.value })} />
                        </label>
                        <label className="flex flex-col gap-1">
                            <span className="text-[12px] text-[var(--ink-2)]">左下角分类胶囊</span>
                            <Input value={slide.tag} placeholder="例如：模型上新" maxLength={20} onChange={(e) => update(index, { tag: e.target.value })} />
                        </label>
                        <label className="flex flex-col gap-1">
                            <span className="text-[12px] text-[var(--ink-2)]">按钮文字（CTA）</span>
                            <Input value={slide.cta} placeholder="例如：去生图" maxLength={20} onChange={(e) => update(index, { cta: e.target.value })} />
                        </label>
                        <label className="flex flex-col gap-1">
                            <span className="text-[12px] text-[var(--ink-2)]">主标题（可选）</span>
                            <Input value={slide.title} placeholder="留空则不显示" maxLength={60} onChange={(e) => update(index, { title: e.target.value })} />
                        </label>
                        <label className="flex flex-col gap-1">
                            <span className="text-[12px] text-[var(--ink-2)]">副标题（可选）</span>
                            <Input value={slide.subtitle || ""} placeholder="留空则不显示" maxLength={80} onChange={(e) => update(index, { subtitle: e.target.value })} />
                        </label>
                    </div>
                    {slide.image ? (
                        <div className="mt-3 h-24 w-40 overflow-hidden rounded border border-[var(--border)]">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={slide.image} alt="预览" className="size-full object-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = "0.2"; }} />
                        </div>
                    ) : null}
                </div>
            ))}

            {!loading && !slides.length ? (
                <div className="rounded-lg border border-dashed border-[var(--border)] p-8 text-center text-[13px] text-[var(--ink-3)]">
                    当前没有轮播项，点击下方「新增轮播」添加；保存空列表将恢复默认轮播。
                    <div className="mt-3"><Button icon={<Plus />} onClick={() => setSlides([newSlide(0)])}>新增轮播</Button></div>
                </div>
            ) : null}
        </div>
    );
}
