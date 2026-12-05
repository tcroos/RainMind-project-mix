"use client";

import { Panel, PanelHeader } from "@/components/admin/admin-panel";
import { PromptDetailDialog } from "@/components/prompts/prompt-detail-dialog";
import { LabeledControl, SectionTitle } from "@/components/admin/admin-settings-controls";
import { Button, Checkbox, DatePicker, Input, Modal, Pagination, Popconfirm, Select, Space, Switch, Table, Tag } from "antd";
import dayjs from "dayjs";
import { ChevronDown, ChevronUp, Database, ExternalLink, Plus, RefreshCw, Save, Search, Trash2 } from "lucide-react";

import { imagePreviewUrl } from "@/lib/media-image-url";
import type { Prompt } from "@/services/api/prompts";
import { useEffect, useState } from "react";

import type { AdminDashboardController } from "./use-admin-dashboard-controller";
import { PROMPT_PAGE_SIZE } from "./use-admin-dashboard-controller";
import { ANNOUNCEMENT_PAGE_SIZE } from "./use-admin-dashboard-data-actions";

export function AdminAnnouncementsSection({ controller }: { controller: AdminDashboardController }) {
    const {
        announcements,
        announcementPage,
        announcementTotal,
        announcementsLoading,
        announcementSaving,
        announcementModalOpen,
        announcementDraft,
        setAnnouncementDraft,
        activeSection,
        loadAnnouncements,
        saveAnnouncementDraft,
        openAnnouncementModal,
        closeAnnouncementModal,
        updateAnnouncementById,
        deleteAnnouncementById,
    } = controller;
    if (activeSection !== "announcements") return null;
    return (
        <Panel>
            <PanelHeader
                title="公告通知"
                description="发布站内公告，并可设置登录后弹窗触达；宣传页不会自动弹窗。"
                actions={
                    <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto">
                        <Button type="primary" icon={<Plus className="size-4" />} onClick={openAnnouncementModal}>
                            发布公告
                        </Button>
                        <Button icon={<ExternalLink className="size-4" />} href="/announcements" target="_blank">
                            前台公告
                        </Button>
                        <Button icon={<RefreshCw className="size-4" />} loading={announcementsLoading} onClick={() => void loadAnnouncements()}>
                            刷新
                        </Button>
                    </div>
                }
            />
            <div className="space-y-5 p-4 sm:p-5">
                <section className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950">
                    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <SectionTitle icon={<Database className="size-4" />} title="公告记录" />
                        <Tag className="m-0 w-fit">共 {announcementTotal} 条</Tag>
                    </div>
                    <div className="grid gap-3">
                        {announcements.map((announcement) => (
                            <div key={announcement.id} className="rounded-lg border border-stone-200 bg-stone-50/70 p-4 dark:border-stone-800 dark:bg-stone-900/40">
                                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h3 className="text-base font-semibold text-stone-950 dark:text-stone-100">{announcement.title}</h3>
                                            <Tag color={announcement.enabled ? "green" : "default"} className="m-0">
                                                {announcement.enabled ? "展示中" : "已停用"}
                                            </Tag>
                                            {announcement.popupAfterLogin ? <Tag className="m-0">登录弹窗</Tag> : null}
                                        </div>
                                        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-stone-600 dark:text-stone-300">{announcement.content}</p>
                                        <div className="mt-2 text-xs text-stone-500 dark:text-stone-400">{new Date(announcement.createdAt).toLocaleString("zh-CN")}</div>
                                    </div>
                                    <Space wrap className="shrink-0 lg:justify-end">
                                        <Button size="small" href={`/announcements#${announcement.id}`} target="_blank" icon={<ExternalLink className="size-3.5" />}>
                                            查看
                                        </Button>
                                        <Switch checked={announcement.enabled} checkedChildren="展示" unCheckedChildren="停用" onChange={(enabled) => void updateAnnouncementById(announcement, { enabled })} />
                                        <Switch checked={announcement.popupAfterLogin} checkedChildren="登录" unCheckedChildren="登录" onChange={(popupAfterLogin) => void updateAnnouncementById(announcement, { popupAfterLogin })} />
                                        <Popconfirm title="删除这条公告？" okText="删除" cancelText="取消" onConfirm={() => void deleteAnnouncementById(announcement.id)}>
                                            <Button danger icon={<Trash2 className="size-4" />}>
                                                删除
                                            </Button>
                                        </Popconfirm>
                                    </Space>
                                </div>
                            </div>
                        ))}
                        {!announcements.length && !announcementsLoading ? (
                            <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-stone-200 px-3 py-10 text-center text-sm text-stone-500 dark:border-stone-800">
                                <span>暂无公告。</span>
                                <Button type="primary" icon={<Plus className="size-4" />} onClick={openAnnouncementModal}>
                                    发布第一条公告
                                </Button>
                            </div>
                        ) : null}
                    </div>
                    {announcementTotal > ANNOUNCEMENT_PAGE_SIZE ? (
                        <Pagination className="mt-4 justify-end" current={announcementPage} pageSize={ANNOUNCEMENT_PAGE_SIZE} total={announcementTotal} showSizeChanger={false} onChange={(page) => void loadAnnouncements(page)} />
                    ) : null}
                </section>
            </div>
            <Modal
                title="发布公告"
                open={announcementModalOpen}
                width={760}
                centered
                destroyOnHidden
                onCancel={closeAnnouncementModal}
                styles={{ body: { maxHeight: "min(68dvh, 640px)", overflowY: "auto", paddingTop: 8 } }}
                footer={[
                    <Button key="cancel" onClick={closeAnnouncementModal} disabled={announcementSaving}>
                        取消
                    </Button>,
                    <Button key="save" type="primary" loading={announcementSaving} icon={<Save className="size-4" />} onClick={() => void saveAnnouncementDraft()}>
                        发布公告
                    </Button>,
                ]}
            >
                <div className="mb-4 rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm leading-6 text-stone-500 dark:border-stone-800 dark:bg-stone-900/50 dark:text-stone-400">
                    公告发布后会进入公告记录；勾选「登录后弹窗」后，用户登录进入工作台时会看到提醒。宣传页不会自动弹出公告。
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                        <LabeledControl label="标题">
                            <Input value={announcementDraft.title} maxLength={80} placeholder="例如：维护通知" onChange={(event) => setAnnouncementDraft((current) => ({ ...current, title: event.target.value }))} />
                        </LabeledControl>
                    </div>
                    <LabeledControl label="开始时间">
                        <DatePicker
                            className="w-full"
                            classNames={{ popup: { root: "admin-date-picker-dropdown" } }}
                            showTime
                            allowClear
                            value={announcementDraft.startsAt ? dayjs(announcementDraft.startsAt) : null}
                            onChange={(value) => setAnnouncementDraft((current) => ({ ...current, startsAt: value?.toISOString() || undefined }))}
                        />
                    </LabeledControl>
                    <LabeledControl label="结束时间">
                        <DatePicker
                            className="w-full"
                            classNames={{ popup: { root: "admin-date-picker-dropdown" } }}
                            showTime
                            allowClear
                            value={announcementDraft.endsAt ? dayjs(announcementDraft.endsAt) : null}
                            onChange={(value) => setAnnouncementDraft((current) => ({ ...current, endsAt: value?.toISOString() || undefined }))}
                        />
                    </LabeledControl>
                    <div className="sm:col-span-2">
                        <LabeledControl label="公告内容">
                            <Input.TextArea value={announcementDraft.content} rows={5} maxLength={3000} placeholder="写入公告正文，支持换行。" onChange={(event) => setAnnouncementDraft((current) => ({ ...current, content: event.target.value }))} />
                        </LabeledControl>
                    </div>
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                    <Checkbox checked={announcementDraft.enabled !== false} onChange={(event) => setAnnouncementDraft((current) => ({ ...current, enabled: event.target.checked }))}>
                        启用展示
                    </Checkbox>
                    <Checkbox checked={announcementDraft.popupAfterLogin === true} onChange={(event) => setAnnouncementDraft((current) => ({ ...current, popupAfterLogin: event.target.checked }))}>
                        登录后弹窗
                    </Checkbox>
                </div>
            </Modal>
        </Panel>
    );
}

export function AdminPromptsSection({ controller }: { controller: AdminDashboardController }) {
    const { activeSection, openPromptModal } = controller;

    /* 与主页提示词库同款：分类/搜索/分页全在本组件管理，自己 fetch，不绕 controller 的加载链。 */
    const [items, setItems] = useState<Prompt[]>([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(false);
    const [keyword, setKeyword] = useState("");
    const [category, setCategory] = useState("");
    const [page, setPage] = useState(1);
    const [categories, setCategories] = useState<string[]>([]);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [selectedPrompt, setSelectedPrompt] = useState<Prompt | null>(null);
    const [deletingId, setDeletingId] = useState("");
    const [bulkDeleting, setBulkDeleting] = useState(false);
    const [reloadToken, setReloadToken] = useState(0);

    const PAGE_SIZE = 20;

    useEffect(() => {
        void fetch("/api/prompts?includeFacets=1&pageSize=1")
            .then((r) => r.json())
            .then((d) => setCategories((d.data || d).categories || []))
            .catch(() => undefined);
    }, []);

    useEffect(() => {
        if (activeSection !== "prompts") return;
        let active = true;
        setLoading(true);
        const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
        if (keyword.trim()) params.set("keyword", keyword.trim());
        if (category) params.set("category", category);
        void fetch(`/api/admin/prompts?${params.toString()}`)
            .then((r) => r.json())
            .then((d) => {
                if (!active) return;
                setItems(d.prompts || []);
                setTotal(Number(d.total || 0));
                setSelectedIds((ids) => ids.filter((id) => (d.prompts || []).some((p: Prompt) => p.id === id)));
            })
            .catch(() => { if (active) { setItems([]); setTotal(0); } })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [activeSection, keyword, category, page, reloadToken]);

    const reload = () => setReloadToken((v) => v + 1);

    const doDelete = async (id: string) => {
        setDeletingId(id);
        try {
            const r = await fetch(`/api/admin/prompts/${id}`, { method: "DELETE" });
            if (!r.ok) throw new Error("删除失败");
            setSelectedPrompt(null);
            reload();
        } finally { setDeletingId(""); }
    };

    const doBulkDelete = async () => {
        if (!selectedIds.length) return;
        setBulkDeleting(true);
        try {
            for (const id of selectedIds) {
                const r = await fetch(`/api/admin/prompts/${id}`, { method: "DELETE" });
                if (!r.ok) throw new Error("批量删除失败");
            }
            setSelectedIds([]);
            reload();
        } finally { setBulkDeleting(false); }
    };

    const doFeatured = async (id: string, featured: boolean) => {
        try {
            await fetch(`/api/admin/prompts/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ isFeatured: featured }),
            });
            setItems((list) => list.map((p) => (p.id === id ? { ...p, isFeatured: featured } : p)));
            setSelectedPrompt((p) => (p && p.id === id ? { ...p, isFeatured: featured } : p));
            reload();
        } catch { /* ignore */ }
    };

    const doCategoryChange = async (id: string, nextCategory: string) => {
        try {
            await fetch(`/api/admin/prompts/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ category: nextCategory }),
            });
            setSelectedPrompt((p) => (p && p.id === id ? { ...p, category: nextCategory } : p));
            reload();
        } catch { /* ignore */ }
    };

    if (activeSection !== "prompts") return null;
    const allCats = Array.from(new Set([...categories, ...items.map((p) => p.category).filter(Boolean)])).sort();

    return (
        <Panel>
            <PanelHeader
                title="提示词运营"
                description="维护用户端提示词库展示的公共提示词，沉淀可复用的内容资产。"
                actions={<Button type="primary" icon={<Plus className="size-4" />} onClick={openPromptModal}>添加提示词</Button>}
            />
            <div className="space-y-6 p-4 sm:p-6">
                <section className="admin-prompt-table rounded-xl">
                    <div className="admin-prompt-table-header flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
                        <div className="min-w-0">
                            <h3 className="text-base font-semibold text-stone-950 dark:text-stone-100">提示词列表</h3>
                            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">已收录的公共提示词会同步展示到用户端提示词库。</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                            <span className="rounded-md bg-stone-100 px-2.5 py-1 text-xs font-medium text-stone-600 dark:bg-white/10 dark:text-stone-300">{total ? `${(page - 1) * PAGE_SIZE + 1}-${Math.min(page * PAGE_SIZE, total)} / ${total} 条` : "0 条"}</span>
                            <Button size="small" icon={<Plus className="size-3.5" />} onClick={openPromptModal}>添加</Button>
                        </div>
                    </div>

                    {/* 分类标签（固定 7 类 + 当前数据里的类），点即筛选 */}
                    <div className="thin-scrollbar flex items-center gap-1.5 overflow-x-auto border-t border-stone-200/70 px-4 py-3 dark:border-white/10 sm:px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        <button type="button" onClick={() => { setCategory(""); setPage(1); }} className={`shrink-0 rounded-full px-3 py-1 text-xs transition ${!category ? "bg-[var(--brand-600)] text-white" : "text-stone-500 hover:bg-stone-100 dark:hover:bg-white/10"}`}>全部</button>
                        {allCats.map((c) => (
                            <button key={c} type="button" onClick={() => { setCategory(c); setPage(1); }} className={`shrink-0 rounded-full px-3 py-1 text-xs transition ${category === c ? "bg-[var(--brand-600)] text-white" : "text-stone-500 hover:bg-stone-100 dark:hover:bg-white/10"}`}>{c}</button>
                        ))}
                    </div>

                    <div className="flex flex-col gap-3 border-t border-stone-200/70 px-4 py-4 dark:border-white/10 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                        <Input
                            className="w-full sm:max-w-md"
                            prefix={<Search className="size-4 text-stone-400" />}
                            allowClear
                            placeholder="搜索标题、分类、标签或提示词内容"
                            value={keyword}
                            onChange={(e) => { setKeyword(e.target.value); setPage(1); }}
                        />
                        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
                            <span className="text-xs text-stone-500 dark:text-stone-400">已选 {selectedIds.length} 条</span>
                            <Popconfirm title="批量删除选中提示词？" description="会从公共提示词库中移除，用户端将不再显示这些提示词。" okText="删除" cancelText="取消" onConfirm={() => void doBulkDelete()}>
                                <Button danger disabled={!selectedIds.length} loading={bulkDeleting} icon={<Trash2 className="size-4" />}>批量删除</Button>
                            </Popconfirm>
                        </div>
                    </div>

                    <div className="px-4 pb-4 sm:px-6">
                        {loading ? (
                            <div className="py-12 text-center text-sm text-stone-500">加载中…</div>
                        ) : items.length ? (
                            <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-4">
                                {items.map((prompt) => (
                                    <div key={prompt.id} className="group overflow-hidden rounded-2xl border border-stone-200/80 bg-white shadow-sm transition hover:-translate-y-0.5 hover:border-stone-300 hover:shadow-lg dark:border-white/10 dark:bg-stone-950 dark:hover:border-white/20">
                                        <div className="relative aspect-[4/3] cursor-pointer overflow-hidden bg-stone-100 dark:bg-stone-900" onClick={() => setSelectedPrompt(prompt)}>
                                            {prompt.coverUrl ? <img src={imagePreviewUrl(prompt.coverUrl, 640)} alt={prompt.title} className="size-full object-cover transition duration-500 group-hover:scale-105" loading="lazy" /> : null}
                                            <span
                                                className="absolute left-2 top-2 flex size-10 cursor-pointer items-center justify-center rounded-xl bg-white/95 shadow-md ring-1 ring-black/10 backdrop-blur-sm transition hover:scale-110 hover:bg-white dark:bg-stone-900/95 dark:ring-white/20"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setSelectedIds((ids) => (ids.includes(prompt.id) ? ids.filter((id) => id !== prompt.id) : [...ids, prompt.id]));
                                                }}
                                            >
                                                <Checkbox checked={selectedIds.includes(prompt.id)} className="pointer-events-none [&_.ant-checkbox-inner]:!h-6 [&_.ant-checkbox-inner]:!w-6 [&_.ant-checkbox-inner]:!rounded-md" />
                                            </span>
                                            <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white backdrop-blur-sm">{prompt.category || "未分类"}</span>
                                            {prompt.isFeatured ? <span className="absolute bottom-2 right-2 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-medium text-white">上首页</span> : null}
                                        </div>
                                        <div className="cursor-pointer p-3" onClick={() => setSelectedPrompt(prompt)}>
                                            <div className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{prompt.title}</div>
                                            <div className="mt-1 line-clamp-2 text-xs leading-5 text-stone-500 dark:text-stone-400">{prompt.prompt}</div>
                                            <div className="mt-2 flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                                <Switch size="small" checked={Boolean(prompt.isFeatured)} onChange={(v) => void doFeatured(prompt.id, v)} />
                                                <span className="text-[11px] text-stone-500 dark:text-stone-400">上首页</span>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="py-12 text-center text-sm text-stone-500">暂无提示词</div>
                        )}
                        {total > PAGE_SIZE ? <Pagination className="pt-4 text-right" current={page} pageSize={PAGE_SIZE} total={total} showSizeChanger={false} size="small" onChange={(p) => setPage(p)} /> : null}
                    </div>

                    <PromptDetailDialog
                        prompt={selectedPrompt}
                        onClose={() => setSelectedPrompt(null)}
                        onCopy={(text) => { void navigator.clipboard.writeText(text).catch(() => undefined); }}
                        adminMode
                        categoryOptions={allCats}
                        onCategoryChange={(id, c) => void doCategoryChange(id, c)}
                        onDelete={(id) => void doDelete(id)}
                    />
                </section>
            </div>
        </Panel>
    );
}
