"use client";

import { useEffect, useRef } from "react";
import { Modal } from "antd";
import { ImagePlus, Upload } from "lucide-react";

import { imagePreviewUrl } from "@/lib/media-image-url";
import type { CanvasNodeData } from "../types";

/**
 * 「图生图」选参考图：列出画布里可用的图片（点一下即连线到目标节点），或上传一张新图。
 * 画布里一张图都没有时，打开即直接唤起系统选文件（点「图生图」本身就是用户手势），取消后弹窗里仍可点上传。
 */
export function CanvasReferencePickerDialog({ open, sources, onChoose, onUpload, onClose }: { open: boolean; sources: CanvasNodeData[]; onChoose: (sourceId: string) => void; onUpload: (file: File) => void; onClose: () => void }) {
    const inputRef = useRef<HTMLInputElement>(null);
    const autoOpenedRef = useRef(false);
    useEffect(() => {
        if (!open) {
            autoOpenedRef.current = false;
            return;
        }
        if (sources.length || autoOpenedRef.current) return;
        autoOpenedRef.current = true;
        inputRef.current?.click();
    }, [open, sources.length]);

    return (
        <>
            <Modal open={open} title="选择参考图" footer={null} width={520} centered destroyOnHidden onCancel={onClose}>
                <p className="mb-3 text-[13px] text-[var(--ink-3)]">{sources.length ? "图生图会以选中的图片为参考，并自动连线到当前节点。" : "画布里还没有图片，上传一张作为参考图。"}</p>
                {sources.length ? (
                    <ul className="grid max-h-[50vh] grid-cols-3 gap-2 overflow-y-auto" aria-label="画布中的图片">
                        {sources.map((node, index) => (
                            <li key={node.id}>
                                <button
                                    type="button"
                                    data-reference-source-id={node.id}
                                    className="group flex w-full flex-col gap-1 rounded-lg p-1 text-left outline-none transition hover:bg-[var(--surface-soft)] focus-visible:ring-2 focus-visible:ring-[#e2671f]"
                                    onClick={() => onChoose(node.id)}
                                >
                                    <span className="block aspect-square w-full overflow-hidden rounded-md bg-[var(--surface-soft)]">
                                        {node.metadata?.content ? <img src={imagePreviewUrl(node.metadata.content, 320)} alt="" className="size-full object-cover" loading="lazy" /> : <ImagePlus className="m-auto size-5" />}
                                    </span>
                                    <span className="truncate text-[12px] text-[var(--ink-2)]">{node.title && node.title !== "New Generation" ? node.title : `图片 ${index + 1}`}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <button
                    type="button"
                    className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--hairline)] px-3 text-[13px] text-[var(--ink-1)] transition hover:bg-[var(--surface-soft)]"
                    onClick={() => inputRef.current?.click()}
                >
                    <Upload className="size-3.5" />
                    上传新图片
                </button>
            </Modal>
            <input
                ref={inputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                className="hidden"
                aria-label="上传参考图"
                data-reference-upload-input
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) onUpload(file);
                }}
            />
        </>
    );
}
