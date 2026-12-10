import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { AnnouncementItem, type AnnouncementView } from "@/app/announcements/announcement-item";
import { AnnouncementGlyph } from "@/components/layout/announcement-glyph";
import { PublicHeader } from "@/components/layout/public-header";
import { PublicPageReturn } from "@/components/layout/public-page-return";
import { getCurrentUser } from "@/lib/auth/session";
import { workspaceReferrerPath, workspaceReturnPath } from "@/lib/workspace-return";
import { paginationWindow } from "./announcement-pagination";
import { listAnnouncementsPage } from "@/lib/auth/store";
import type { PublicAnnouncement } from "@/lib/auth/store-types";
import { getPublicSiteSettings } from "@/lib/server/site-metadata";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 20;
export async function generateMetadata(): Promise<Metadata> {
    const site = await getPublicSiteSettings();
    return {
        title: `网站公告 | ${site.title}`,
        description: `查看 ${site.title} 的站点通知、维护说明和功能更新。`,
        alternates: { canonical: "/announcements" },
        robots: { index: true, follow: true },
    };
}

export default async function AnnouncementsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
    const params = searchParams ? await searchParams : {};
    const requestedPage = positiveInteger(first(params.page), 1);
    const request = await headers();
    const from = workspaceReturnPath(params.from) ?? workspaceReferrerPath(request.get("referer"), request.get("host"));
    const [firstPage, site, user] = await Promise.all([listAnnouncementsPage(false, { page: requestedPage, pageSize: PAGE_SIZE }), getPublicSiteSettings(), from ? null : getCurrentUser()]);
    const returnTo = from ?? (user ? "/create" : "/");
    const totalPages = Math.max(1, Math.ceil(firstPage.total / firstPage.pageSize));
    /* ?page=99 这类越界地址不应该看到「暂无公告」：夹到最后一页重新取一次。 */
    const page = Math.min(requestedPage, totalPages);
    const announcementPage = page === requestedPage ? firstPage : await listAnnouncementsPage(false, { page, pageSize: PAGE_SIZE });
    const items = announcementPage.items.map((announcement, index) => toAnnouncementView(announcement, page === 1 && index === 0));

    return (
        <main className="app-scroll-page bg-[#fbfaf8] text-[var(--ink-1)] dark:bg-[#111112]">
            <PublicHeader siteTitle={site.title} maxWidthClass="max-w-[1200px]" wordmark>
                <PublicPageReturn href={returnTo} />
            </PublicHeader>

            <div className="mx-auto w-full max-w-[1180px] px-5 pb-20 pt-10 sm:px-8 sm:pt-16">
                <header className="mb-9 max-w-[680px] sm:mb-11">
                    <AnnouncementGlyph className="size-8" />
                    <h1 className="mt-4 text-[clamp(2.6rem,6vw,4.5rem)] font-semibold leading-[1.04] tracking-[-0.07em]">公告中心</h1>
                    <p className="mt-3 max-w-[540px] text-base leading-7 text-[var(--ink-2)]">功能更新、站点通知与维护动态。</p>
                </header>

                <section aria-labelledby="notice-list-title" className="min-w-0">
                    <div className="mb-5 flex flex-wrap items-center justify-between gap-2 sm:mb-7">
                        <h2 id="notice-list-title" className="text-base font-semibold tracking-tight">全部公告</h2>
                        <p className="text-xs tabular-nums text-[var(--ink-2)]">共 {announcementPage.total} 条公告</p>
                    </div>
                    {items.length ? (
                        <ol className="ml-[5px] border-l border-[var(--hairline)] pb-1 pl-4 sm:pl-7">
                            {items.map((item) => (
                                <li key={item.id}>
                                    <AnnouncementItem item={item} />
                                </li>
                            ))}
                        </ol>
                    ) : (
                        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--hairline)] px-6 py-16 text-center">
                            <span className="grid size-10 place-items-center rounded-xl bg-[var(--surface-inset)] text-[var(--ink-3)]">
                                <AnnouncementGlyph className="size-5" />
                            </span>
                            <h2 className="mt-3 text-[14px] font-semibold text-[var(--ink-1)]">暂无公告</h2>
                            <p className="mt-1 max-w-[320px] text-[12.5px] leading-5 text-[var(--ink-3)]">站点通知发布后会出现在这里，可以稍后再来看看。</p>
                        </div>
                    )}

                    {announcementPage.total > announcementPage.pageSize ? (
                        <nav className="mt-8 flex flex-wrap items-center justify-center gap-1.5" aria-label="公告分页">
                            <PageArrow href={announcementPageHref(page - 1, from)} disabled={page <= 1} direction="prev" />
                            {paginationWindow(page, totalPages).map((value, index) =>
                                value ? (
                                    <Link
                                        key={value}
                                        href={announcementPageHref(value, from)}
                                        aria-current={value === page ? "page" : undefined}
                                        className={cn(
                                            "inline-flex size-9 items-center justify-center rounded-lg border text-[12.5px] font-medium tabular-nums transition",
                                            value === page
                                                ? "border-transparent shadow-[0_8px_18px_-10px_rgba(226,103,31,0.9)]"
                                                : "border-[var(--hairline)] bg-card text-[var(--ink-2)] hover:border-[var(--brand-line)] hover:text-[var(--ink-1)]",
                                        )}
                                        style={value === page ? { backgroundColor: "var(--brand-500)", color: "#ffffff" } : undefined}
                                    >
                                        {value}
                                    </Link>
                                ) : (
                                    <span key={`gap-${index}`} className="px-1 text-[12px] text-[var(--ink-3)]">
                                        …
                                    </span>
                                ),
                            )}
                            <PageArrow href={announcementPageHref(page + 1, from)} disabled={page >= totalPages} direction="next" />
                        </nav>
                    ) : null}
                </section>
            </div>
        </main>
    );
}

function PageArrow({ href, disabled, direction }: { href: string; disabled: boolean; direction: "prev" | "next" }) {
    const className = cn(
        "inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-[12.5px] font-medium transition",
        disabled
            ? "pointer-events-none border-[var(--hairline)] bg-card text-[var(--ink-3)] opacity-50"
            : "border-[var(--hairline)] bg-card text-[var(--ink-2)] hover:border-[var(--brand-line)] hover:text-[var(--ink-1)]",
    );
    const icon = direction === "prev" ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />;

    if (disabled) {
        return (
            <span className={className} aria-hidden>
                {direction === "prev" ? icon : null}
                <span className="hidden sm:inline">{direction === "prev" ? "上一页" : "下一页"}</span>
                {direction === "next" ? icon : null}
            </span>
        );
    }
    return (
        <Link href={href} className={className} aria-label={direction === "prev" ? "上一页" : "下一页"}>
            {direction === "prev" ? icon : null}
            <span className="hidden sm:inline">{direction === "prev" ? "上一页" : "下一页"}</span>
            {direction === "next" ? icon : null}
        </Link>
    );
}

function toAnnouncementView(announcement: PublicAnnouncement, latest: boolean): AnnouncementView {
    const created = new Date(announcement.createdAt);
    const month = created.getMonth() + 1;
    const date = String(created.getDate()).padStart(2, "0");
    return {
        id: announcement.id,
        dateTime: Number.isNaN(created.getTime()) ? undefined : created.toISOString(),
        title: announcement.title,
        content: announcement.content,
        day: `${month}/${date}`,
        yearTime: `${created.getFullYear()} · ${created.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}`,
        fullDate: `${created.getFullYear()}/${String(month).padStart(2, "0")}/${date}`,
        latest,
    };
}

function first(value: string | string[] | undefined) {
    return Array.isArray(value) ? value[0] : value;
}

function positiveInteger(value: string | undefined, fallback: number) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function announcementPageHref(page: number, from?: string) {
    const query = new URLSearchParams();
    if (page > 1) query.set("page", String(page));
    if (from) query.set("from", from);
    return query.size ? `/announcements?${query}` : "/announcements";
}
