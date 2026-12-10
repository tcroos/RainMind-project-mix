"use client";

import { ChevronDown } from "lucide-react";
import { useState } from "react";

import { cn } from "@/lib/utils";

/** 服务端把时间格式化成字符串再传进来：客户端再格式化一次会因为时区不同导致水合不一致。 */
export type AnnouncementView = {
    id: string;
    dateTime?: string;
    title: string;
    content: string;
    day: string;
    yearTime: string;
    fullDate: string;
    latest: boolean;
};

const CLAMP_LENGTH = 160;

export function AnnouncementItem({ item }: { item: AnnouncementView }) {
    const [expanded, setExpanded] = useState(false);
    const collapsible = item.content.length > CLAMP_LENGTH;
    const clamped = collapsible && !expanded;

    return (
        <article id={item.id} className="relative scroll-mt-24 pb-6 sm:pb-8">
            <span
                aria-hidden
                className={cn(
                    "absolute -left-[22px] top-[5px] size-[11px] rounded-full border-2 sm:-left-[34px]",
                    item.latest ? "border-[var(--brand-600)] bg-[var(--brand-500)]" : "border-[var(--hairline)] bg-[var(--surface-canvas)]",
                )}
            />
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pb-3">
                <time dateTime={item.dateTime} className="flex items-baseline gap-2 text-xs font-medium tabular-nums text-[var(--ink-2)]">
                    <span className="sr-only">{item.fullDate} </span><span aria-hidden>{item.day}</span><span>{item.yearTime}</span>
                </time>
                {item.latest ? <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--brand-600)]">最新</span> : null}
            </div>

            <div className={cn(
                "min-w-0 rounded-[18px] border px-4 py-4.5 sm:px-6 sm:py-5.5",
                item.latest ? "border-[var(--brand-line)] bg-white dark:bg-[#191818]" : "border-[var(--hairline)] bg-transparent",
            )}>
                <h3 className="text-lg font-semibold leading-snug tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-[22px]">{item.title}</h3>
                <p
                    className={cn(
                        "mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-[var(--ink-2)]",
                        clamped && "line-clamp-3 sm:line-clamp-2",
                    )}
                >
                    {item.content}
                </p>

                {collapsible ? (
                    <button
                        type="button"
                        aria-expanded={expanded}
                        className="mt-2 inline-flex h-7 items-center gap-1 rounded-lg text-[12px] font-medium text-[var(--brand-600)] transition-colors hover:text-[var(--brand-500)]"
                        onClick={() => setExpanded((value) => !value)}
                    >
                        {expanded ? "收起" : "展开全文"}
                        <ChevronDown className={cn("size-3.5 transition-transform duration-200", expanded && "rotate-180")} aria-hidden />
                    </button>
                ) : null}
            </div>
        </article>
    );
}
