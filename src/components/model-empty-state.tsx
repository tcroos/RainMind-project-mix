"use client";

import { CircleAlert } from "lucide-react";

import { MODEL_ADMIN_HREF, MODEL_ADMIN_LINK_LABEL, MODEL_UNAVAILABLE_HINT, MODEL_UNAVAILABLE_TITLE } from "@/lib/model-availability";
import { useUserStore } from "@/stores/use-user-store";

/** 模型下拉触发按钮在没有任何可选模型时显示的文字（图片 / 视频面板共用） */
export const MODEL_EMPTY_TRIGGER_LABEL = "暂无可用模型";

/**
 * 空态配色：浅色与深色各一套，都按 WCAG AA（≥4.5:1）校过。
 * - 标题 / 图标：浅 #a16207（白底 4.92:1）、深 #fcd34d（#1f2023 底约 12:1）——与画布主题的 warningText 一致
 * - 管理员链接：浅 #c2410c（白底 5.18:1；原品牌橙 #e2671f 只有 3.39:1）、深 #fdba74（约 10:1）
 * 用 Tailwind 的 dark: 变体而不是行内 style，深浅主题切换时不需要额外传参。
 */
export const MODEL_EMPTY_TITLE_CLASS = "text-[#a16207] dark:text-[#fcd34d]";
export const MODEL_EMPTY_LINK_CLASS = "text-[#c2410c] dark:text-[#fdba74]";

/**
 * 模型下拉 / 档位下拉为空时的空态。图片面板（ModelPicker）、视频面板（分组模型下拉、档位下拉）都只用这一种写法。
 * 普通用户只看到「暂时没有可用的模型 · 请稍后再试或联系管理员」；管理员额外看到去后台的链接。
 */
export function ModelEmptyState({ title = MODEL_UNAVAILABLE_TITLE, hint = MODEL_UNAVAILABLE_HINT, className = "" }: { title?: string; hint?: string; className?: string }) {
    const isAdmin = useUserStore((state) => state.user?.role === "admin");
    return (
        <div data-model-empty-state role="status" className={`flex min-w-[12rem] max-w-[18rem] items-start gap-2 px-3 py-2.5 text-left text-xs leading-5 ${className}`}>
            {/* 图标 14px、行高 20px：上移 3px 让图标中线与首行文字中线对齐 */}
            <CircleAlert className={`mt-[3px] size-3.5 shrink-0 ${MODEL_EMPTY_TITLE_CLASS}`} aria-hidden />
            <div className="min-w-0">
                <div className={`font-medium ${MODEL_EMPTY_TITLE_CLASS}`}>{title}</div>
                <div className="opacity-75">{hint}</div>
                {isAdmin ? (
                    <a href={MODEL_ADMIN_HREF} target="_blank" rel="noreferrer" className={`mt-1 inline-block font-medium underline-offset-2 hover:underline ${MODEL_EMPTY_LINK_CLASS}`}>
                        {MODEL_ADMIN_LINK_LABEL}
                    </a>
                ) : null}
            </div>
        </div>
    );
}
