"use client";

import { App, Dropdown, Input, Modal } from "antd";
import { ChevronDown, Ellipsis, Loader2, Pencil, Pin, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { useCallback, useEffect, useState } from "react";

import type { CanvasProjectSummary } from "@/lib/canvas-project-contract";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { createCanvasProject, deleteCanvasProjects, listCanvasProjectSummaries, saveCanvasProjectMutation } from "@/services/api/canvas-projects";

/* 侧栏新建的画布项目会被画布页自己改标题 / 删除，靠一个轻量事件让最近项目列表重拉，
 * 不往画布域里塞全局 store 依赖。 */
export const PROJECTS_CHANGED_EVENT = "vozeb:canvas-projects-changed";
const MAX_RECENT_PROJECTS = 8;
const PROJECTS_COLLAPSE_STORAGE_KEY = "sidebar_recent_projects_collapsed";
const PINNED_STORAGE_KEY = "sidebar_recent_projects_pinned";
const INITIAL_VISIBLE = 5;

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

function sortByPinned<T extends { id: string }>(items: T[], pinned: string[]): T[] {
    if (!pinned.length) return items;
    const pinnedSet = new Set(pinned);
    const pinnedItems = pinned.map((id) => items.find((item) => item.id === id)).filter((item): item is T => Boolean(item));
    return [...pinnedItems, ...items.filter((item) => !pinnedSet.has(item.id))];
}

/** 顶部「+ 新建项目」：直接创建一张画布并进入，不再先跳到列表页再二次跳转。 */
export function SidebarNewProject({ expanded }: { expanded: boolean }) {
    const router = useRouter();
    const { message } = App.useApp();
    const [creating, setCreating] = useState(false);

    const create = async () => {
        if (creating) return;
        setCreating(true);
        try {
            const project = await createCanvasProject({ title: "未命名画布" });
            window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
            router.push(`/canvas/${project.id}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "新建项目失败");
        } finally {
            setCreating(false);
        }
    };

    return (
        <button
            type="button"
            disabled={creating}
            onClick={() => void create()}
            aria-label="新建项目"
            title="新建项目"
            /* 收起/展开同一套几何：左边缘固定在 16px，图标左内边距 11px（中心 x≈36），
             * 只有宽度在 40px 与整行之间过渡，文字淡入淡出 —— 动画时「+」不左右跳。 */
            className={cn(
                "sidebar-new-project flex h-10 items-center gap-2 overflow-hidden whitespace-nowrap rounded-xl pl-[11px] text-[13.5px] font-medium shadow-[0_1px_2px_rgba(17,17,19,0.04)] transition-[width,background-color] duration-300 ease-[cubic-bezier(0.2,0,0,1)] disabled:cursor-progress",
                expanded ? "w-full pr-3" : "w-10",
            )}
        >
            {creating ? <Loader2 className="size-[17px] shrink-0 animate-spin" /> : <Plus className="size-[17px] shrink-0" />}
            <span aria-hidden={!expanded || undefined} className={cn("transition-opacity duration-200", !expanded && "opacity-0")}>
                新建项目
            </span>
        </button>
    );
}

/**
 * 导航下方的「最近项目」。数据直接取画布项目列表（服务端已按 updatedAt 倒序），
 * 数量按视口剩余高度在 3~8 之间收敛：900px 视口给满 8 条，矮屏不会把账号条顶出屏幕。
 * 收起态只留图标导航，不渲染这一块。
 */
export function SidebarRecentProjects({ expanded }: { expanded: boolean }) {
    const pathname = usePathname();
    const { message, modal } = App.useApp();
    const inCanvas = pathname.startsWith("/canvas");
    const [projects, setProjects] = useState<CanvasProjectSummary[]>([]);
    const [total, setTotal] = useState(0);
    const [showAll, setShowAll] = useState(false);
    const [pinned, setPinned] = useState<string[]>([]);
    const [loadingMore, setLoadingMore] = useState(false);
    const [preview, setPreview] = useState<{ url: string; title: string; top: number } | null>(null);
    const [previewBroken, setPreviewBroken] = useState(false);
    const [renameTarget, setRenameTarget] = useState<CanvasProjectSummary | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [renameSaving, setRenameSaving] = useState(false);
    const [collapsed, setCollapsed] = useState(false);

    const load = useCallback(async () => {
        try {
            const page = await listCanvasProjectSummaries({ page: 1, pageSize: MAX_RECENT_PROJECTS });
            setProjects(page.projects);
            setTotal(page.total);
        } catch {
            /* 未登录 / 接口暂时不可用时，最近项目安静留空，不影响主导航 */
            setProjects([]);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load, inCanvas]);

    useEffect(() => {
        const onChange = () => void load();
        window.addEventListener(PROJECTS_CHANGED_EVENT, onChange);
        return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, onChange);
    }, [load]);

    useEffect(() => {
        try {
            setCollapsed(window.localStorage.getItem(PROJECTS_COLLAPSE_STORAGE_KEY) === "1");
        } catch {
            /* localStorage 不可用时默认展开 */
        }
        setPinned(readPinnedIds(PINNED_STORAGE_KEY));
    }, []);

    const toggleCollapsed = () => {
        const next = !collapsed;
        setCollapsed(next);
        try {
            window.localStorage.setItem(PROJECTS_COLLAPSE_STORAGE_KEY, next ? "1" : "0");
        } catch {
            /* 忽略写入失败 */
        }
        /* 收起后再展开回到「只显示 5 条」 */
        if (next) setShowAll(false);
    };

    const togglePin = (id: string) => {
        setPinned((current) => {
            const next = current.includes(id) ? current.filter((value) => value !== id) : [id, ...current];
            persistPinnedIds(PINNED_STORAGE_KEY, next);
            return next;
        });
    };

    const loadNextPage = async () => {
        if (loadingMore) return;
        setLoadingMore(true);
        try {
            const page = await listCanvasProjectSummaries({ page: Math.floor(projects.length / MAX_RECENT_PROJECTS) + 1, pageSize: MAX_RECENT_PROJECTS });
            setProjects((current) => {
                const seen = new Set(current.map((item) => item.id));
                return [...current, ...page.projects.filter((item) => !seen.has(item.id))];
            });
            setTotal(page.total);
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

    const startRename = (project: CanvasProjectSummary) => {
        setRenameTarget(project);
        setRenameValue(project.title || "未命名画布");
    };

    const submitRename = async () => {
        const title = renameValue.trim();
        if (!renameTarget || !title || renameSaving) return;
        setRenameSaving(true);
        try {
            await saveCanvasProjectMutation(renameTarget.id, {
                mutationId: crypto.randomUUID(),
                baseUpdatedAt: renameTarget.updatedAt,
                title,
            });
            setRenameTarget(null);
            await load();
            message.success("已重命名");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重命名失败");
        } finally {
            setRenameSaving(false);
        }
    };

    const removeProject = (project: CanvasProjectSummary) => {
        modal.confirm({
            title: "删除项目？",
            content: `「${project.title || "未命名画布"}」删除后无法恢复。`,
            okText: "删除",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: async () => {
                await deleteCanvasProjects([project.id]);
                setPinned((current) => {
                    const next = current.filter((id) => id !== project.id);
                    persistPinnedIds(PINNED_STORAGE_KEY, next);
                    return next;
                });
                await load();
                message.success("项目已删除");
            },
        });
    };

    const hasMore = projects.length < total;
    const sorted = sortByPinned(projects, pinned);
    const visible = showAll ? sorted : sorted.slice(0, INITIAL_VISIBLE);
    const moreVisible = showAll ? hasMore : projects.length > INITIAL_VISIBLE || hasMore;

    if (!expanded) return null;

    return (
        <section aria-label="最近项目" className="min-w-0">
            <div className="group/recent-projects mb-1.5 flex items-center justify-between gap-2 px-3">
                <button
                    type="button"
                    onClick={toggleCollapsed}
                    aria-expanded={!collapsed}
                    className="flex min-w-0 items-center gap-1 text-[12px] font-normal text-[var(--ink-3)] transition-colors hover:text-[var(--ink-2)]"
                >
                    <span className="truncate">最近项目</span>
                    <ChevronDown className={cn("size-3 shrink-0 transition-transform duration-200", collapsed && "-rotate-90")} aria-hidden />
                </button>
                <Link
                    href="/canvas"
                    className="text-[12px] text-[var(--ink-3)] opacity-0 transition-opacity hover:text-[var(--ink-1)] focus-visible:opacity-100 group-hover/recent-projects:opacity-100"
                >
                    全部
                </Link>
            </div>
            <div className={cn("space-y-0.5", collapsed && "hidden")}>
                {visible.map((project) => {
                    const cover = project.previews?.find((item) => item.kind === "image")?.url || project.previews?.[0]?.url;
                    const title = project.title || "未命名画布";
                    const isPinned = pinned.includes(project.id);
                    return (
                        <div key={project.id} className="group/recent relative">
                            <Link
                                href={`/canvas/${project.id}`}
                                className="sidebar-recent-link flex h-9 items-center gap-1.5 rounded-lg px-3 pr-9 text-[13px] transition-colors"
                                onMouseEnter={(event) => {
                                    setPreviewBroken(false);
                                    setPreview(cover ? { url: cover, title, top: Math.max(8, Math.min(event.currentTarget.getBoundingClientRect().top - 12, window.innerHeight - 210)) } : null);
                                }}
                                onMouseLeave={() => setPreview(null)}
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
                                        if (key === "pin") togglePin(project.id);
                                        if (key === "rename") startRename(project);
                                        if (key === "delete") removeProject(project);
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

            {preview ? (
                <div className="pointer-events-none fixed left-[240px] z-50 w-64 overflow-hidden rounded-xl bg-[var(--surface-panel)] p-1.5 shadow-[0_18px_44px_-24px_rgba(17,17,19,0.45)]" style={{ top: preview.top }}>
                    {previewBroken ? (
                        <div className="flex aspect-[16/10] items-center justify-center rounded-lg bg-[var(--surface-inset)] px-4 text-center text-[12px] text-[var(--ink-2)]">{preview.title}</div>
                    ) : (
                        // eslint-disable-next-line @next/next/no-img-element -- 画布预览来自用户媒体，不走 next/image 白名单
                        <img
                            src={imagePreviewUrl(preview.url, 640)}
                            alt={preview.title}
                            className="aspect-[16/10] w-full rounded-lg object-cover"
                            onError={() => setPreviewBroken(true)}
                        />
                    )}
                </div>
            ) : null}

            <Modal
                title="重命名项目"
                open={Boolean(renameTarget)}
                onCancel={() => setRenameTarget(null)}
                onOk={() => void submitRename()}
                okText="保存"
                cancelText="取消"
                confirmLoading={renameSaving}
                destroyOnHidden
                width={400}
            >
                <Input value={renameValue} maxLength={120} onChange={(event) => setRenameValue(event.target.value)} onPressEnter={() => void submitRename()} placeholder="项目名称" />
            </Modal>
        </section>
    );
}
