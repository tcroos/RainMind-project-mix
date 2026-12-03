"use client";

import { App, Dropdown, Input, Modal } from "antd";
import { ChevronDown, Ellipsis, Pencil, Pin, SquarePen, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import type { CreativeConversation } from "@/lib/creative-runtime-contract";
import { cn } from "@/lib/utils";
import { deleteCreativeConversations, listCreativeConversationPage, updateCreativeConversation } from "@/services/api/creative";

/* create 页新建/重命名/删除对话后广播一次，侧栏靠它重拉列表，不往页面里塞全局 store */
export const CONVERSATIONS_CHANGED_EVENT = "vozeb:creative-conversations-changed";
const INITIAL_VISIBLE = 5;
const PAGE_SIZE = 20;
const COLLAPSE_STORAGE_KEY = "sidebar_recent_conversations_collapsed";
const PINNED_STORAGE_KEY = "sidebar_recent_conversations_pinned";

function readPinnedIds(key: string): string[] {
    try {
        const raw = window.localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
    } catch {
        return [];
    }
}

function persistPinnedIds(key: string, ids: string[]) {
    try {
        window.localStorage.setItem(key, JSON.stringify(ids));
    } catch {
        /* 忽略写入失败 */
    }
}

/** 置顶项按记录的顺序排在最前，其余保持服务端给的顺序（updatedAt 倒序）。 */
function sortByPinned<T extends { id: string }>(items: T[], pinned: string[]): T[] {
    if (!pinned.length) return items;
    const pinnedSet = new Set(pinned);
    const pinnedItems = pinned.map((id) => items.find((item) => item.id === id)).filter((item): item is T => Boolean(item));
    return [...pinnedItems, ...items.filter((item) => !pinnedSet.has(item.id))];
}

/**
 * 导航下方的「最近对话」：默认 5 条，点「更多」展开；头部悬停出现新建图标；
 * 每条文字右侧留出间距，悬停浮出「…」，点开可置顶 / 重命名 / 删除。
 */
export function SidebarRecentConversations({ expanded }: { expanded: boolean }) {
    const pathname = usePathname();
    const router = useRouter();
    const { message, modal } = App.useApp();
    const [conversations, setConversations] = useState<CreativeConversation[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const [pinned, setPinned] = useState<string[]>([]);
    const [renameTarget, setRenameTarget] = useState<CreativeConversation | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [renameSaving, setRenameSaving] = useState(false);

    useEffect(() => {
        try {
            setCollapsed(window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === "1");
        } catch {
            /* localStorage 不可用时默认展开 */
        }
        setPinned(readPinnedIds(PINNED_STORAGE_KEY));
    }, []);

    const load = useCallback(async () => {
        try {
            const page = await listCreativeConversationPage({ source: "agent", limit: PAGE_SIZE, offset: 0 });
            setConversations(page.conversations);
            setHasMore(page.hasMore);
        } catch {
            /* 未登录 / 接口不可用时安静留空 */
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
        const next = !collapsed;
        setCollapsed(next);
        try {
            window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? "1" : "0");
        } catch {
            /* 忽略写入失败 */
        }
        /* 收起后再展开回到「只显示 5 条」 */
        if (next) setShowAll(false);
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

    const togglePin = (id: string) => {
        setPinned((current) => {
            const next = current.includes(id) ? current.filter((value) => value !== id) : [id, ...current];
            persistPinnedIds(PINNED_STORAGE_KEY, next);
            return next;
        });
    };

    const startRename = (conversation: CreativeConversation) => {
        setRenameTarget(conversation);
        setRenameValue(conversation.title || "新对话");
    };

    const submitRename = async () => {
        const title = renameValue.trim();
        if (!renameTarget || !title || renameSaving) return;
        setRenameSaving(true);
        try {
            const updated = await updateCreativeConversation(renameTarget.id, { title });
            setConversations((current) => current.map((item) => (item.id === updated.id ? updated : item)));
            setRenameTarget(null);
            message.success("已重命名");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重命名失败");
        } finally {
            setRenameSaving(false);
        }
    };

    const removeConversation = (conversation: CreativeConversation) => {
        modal.confirm({
            title: "删除对话？",
            content: `「${conversation.title || "新对话"}」删除后无法恢复。`,
            okText: "删除",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: async () => {
                await deleteCreativeConversations([conversation.id]);
                setConversations((current) => current.filter((item) => item.id !== conversation.id));
                setPinned((current) => {
                    const next = current.filter((id) => id !== conversation.id);
                    persistPinnedIds(PINNED_STORAGE_KEY, next);
                    return next;
                });
                message.success("对话已删除");
            },
        });
    };

    if (!expanded) return null;

    const sorted = sortByPinned(conversations, pinned);
    const visible = showAll ? sorted : sorted.slice(0, INITIAL_VISIBLE);
    const moreVisible = showAll ? hasMore : sorted.length > INITIAL_VISIBLE || hasMore;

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
            <div className={cn("space-y-0.5", collapsed && "hidden")}>
                {visible.map((conversation) => {
                    const title = conversation.title || "新对话";
                    const isPinned = pinned.includes(conversation.id);
                    return (
                        <div key={conversation.id} className="group/recent relative">
                            <Link
                                href={`/create?conversationId=${encodeURIComponent(conversation.id)}`}
                                className="sidebar-recent-link flex h-9 items-center gap-1.5 rounded-lg px-3 pr-9 text-[13px] transition-colors"
                                title={title}
                            >
                                {isPinned ? <Pin className="size-3 shrink-0 text-[var(--ink-3)]" aria-hidden /> : null}
                                <span className="min-w-0 flex-1 truncate">{title}</span>
                            </Link>
                            <Dropdown
                                trigger={["click"]}
                                placement="bottomRight"
                                rootClassName="sidebar-recent-menu"
                                menu={{
                                    items: [
                                        { key: "pin", label: isPinned ? "取消置顶" : "置顶", icon: <Pin className="size-3.5" /> },
                                        { key: "rename", label: "重命名", icon: <Pencil className="size-3.5" /> },
                                        { key: "delete", label: "删除", icon: <Trash2 className="size-3.5" />, danger: true },
                                    ],
                                    onClick: ({ key }) => {
                                        if (key === "pin") togglePin(conversation.id);
                                        if (key === "rename") startRename(conversation);
                                        if (key === "delete") removeConversation(conversation);
                                    },
                                }}
                            >
                                <button
                                    type="button"
                                    aria-label={`${title} 更多操作`}
                                    title="更多操作"
                                    className="sidebar-recent-more absolute right-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md opacity-0 transition-opacity group-hover/recent:opacity-100 focus-visible:opacity-100"
                                    onClick={(event) => event.preventDefault()}
                                >
                                    <Ellipsis className="size-4" />
                                </button>
                            </Dropdown>
                        </div>
                    );
                })}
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

            <Modal
                title="重命名对话"
                open={Boolean(renameTarget)}
                onCancel={() => setRenameTarget(null)}
                onOk={() => void submitRename()}
                okText="保存"
                cancelText="取消"
                confirmLoading={renameSaving}
                destroyOnHidden
                width={400}
            >
                <Input value={renameValue} maxLength={120} onChange={(event) => setRenameValue(event.target.value)} onPressEnter={() => void submitRename()} placeholder="对话名称" />
            </Modal>
        </section>
    );
}
