"use client";

import { ChevronDown, SquarePen } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import type { CreativeConversation } from "@/lib/creative-runtime-contract";
import { cn } from "@/lib/utils";
import { listCreativeConversationPage } from "@/services/api/creative";

/* create 页新建/重命名/删除对话后广播一次，侧栏靠它重拉列表，不往页面里塞全局 store */
export const CONVERSATIONS_CHANGED_EVENT = "vozeb:creative-conversations-changed";
const INITIAL_VISIBLE = 5;
const PAGE_SIZE = 20;
const COLLAPSE_STORAGE_KEY = "sidebar_recent_conversations_collapsed";

/**
 * 导航下方的「最近对话」。默认只显示 5 条，点「更多」展开；
 * 头部悬停出现「手拿铅笔」的新建图标，点标题可收起/展开整块。
 * 收起态（侧栏只剩图标）不渲染。
 */
export function SidebarRecentConversations({ expanded }: { expanded: boolean }) {
    const pathname = usePathname();
    const router = useRouter();
    const [conversations, setConversations] = useState<CreativeConversation[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [collapsed, setCollapsed] = useState(false);

    useEffect(() => {
        try {
            setCollapsed(window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === "1");
        } catch {
            /* localStorage 不可用时默认展开 */
        }
    }, []);

    const load = useCallback(async () => {
        try {
            const page = await listCreativeConversationPage({ source: "agent", limit: PAGE_SIZE, offset: 0 });
            setConversations(page.conversations);
            setHasMore(page.hasMore);
        } catch {
            /* 未登录 / 接口暂不可用时安静留空，不影响主导航 */
            setConversations([]);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load, pathname]);

    useEffect(() => {
        const onChange = () => void load();
        window.addEventListener(CONVERSATIONS_CHANGED_EVENT, onChange);
        return () => window.removeEventListener(CONVERSATIONS_CHANGED_EVENT, onChange);
    }, [load]);

    const toggleCollapsed = () => {
        setCollapsed((current) => {
            const next = !current;
            try {
                window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? "1" : "0");
            } catch {
                /* 忽略写入失败 */
            }
            return next;
        });
    };

    const loadNextPage = async () => {
        if (loadingMore) return;
        setLoadingMore(true);
        try {
            const page = await listCreativeConversationPage({ source: "agent", limit: PAGE_SIZE, offset: conversations.length });
            setConversations((current) => {
                const seen = new Set(current.map((item) => item.id));
                return [...current, ...page.conversations.filter((item) => !seen.has(item.id))];
            });
            setHasMore(page.hasMore);
        } catch {
            /* 忽略单次加载失败 */
        } finally {
            setLoadingMore(false);
        }
    };

    const handleMore = () => {
        if (!showAll) {
            setShowAll(true);
            return;
        }
        void loadNextPage();
    };

    if (!expanded) return null;

    const visible = showAll ? conversations : conversations.slice(0, INITIAL_VISIBLE);
    const moreVisible = showAll ? hasMore : conversations.length > INITIAL_VISIBLE || hasMore;

    return (
        <section aria-label="最近对话" className="min-w-0">
            <div className="group/recent-conv mb-1.5 flex items-center justify-between gap-2 px-3">
                <button
                    type="button"
                    onClick={toggleCollapsed}
                    aria-expanded={!collapsed}
                    className="flex min-w-0 items-center gap-1 text-[12px] font-normal text-[var(--ink-3)] transition-colors hover:text-[var(--ink-2)]"
                >
                    <span className="truncate">最近对话</span>
                    <ChevronDown className={cn("size-3 shrink-0 transition-transform duration-200", collapsed && "-rotate-90")} aria-hidden />
                </button>
                <button
                    type="button"
                    onClick={() => router.push("/create?new=1")}
                    aria-label="新建对话"
                    title="新建对话"
                    className="grid size-5 shrink-0 place-items-center rounded text-[var(--ink-3)] opacity-0 transition-opacity hover:text-[var(--ink-1)] focus-visible:opacity-100 group-hover/recent-conv:opacity-100"
                >
                    <SquarePen className="size-3.5" />
                </button>
            </div>
            {collapsed ? null : (
                <div className="space-y-0.5">
                    {visible.map((conversation) => (
                        <Link
                            key={conversation.id}
                            href={`/create?conversationId=${encodeURIComponent(conversation.id)}`}
                            className="sidebar-recent-link flex h-9 items-center rounded-lg px-3 text-[13px] transition-colors"
                            title={conversation.title || "新对话"}
                        >
                            <span className="min-w-0 flex-1 truncate">{conversation.title || "新对话"}</span>
                        </Link>
                    ))}
                    {moreVisible ? (
                        <button
                            type="button"
                            onClick={handleMore}
                            className="flex h-8 w-full items-center rounded-lg px-3 text-[12px] text-[var(--ink-3)] transition-colors hover:text-[var(--ink-1)]"
                        >
                            {loadingMore ? "加载中…" : "更多"}
                        </button>
                    ) : null}
                </div>
            )}
        </section>
    );
}
