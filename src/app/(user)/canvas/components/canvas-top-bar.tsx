"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useParams, useRouter } from "next/navigation";
import { App, Dropdown, Tooltip, type MenuProps } from "antd";
import { AlertTriangle, BookOpen, Check, ChevronDown, CloudOff, CopyPlus, Download, LibraryBig, Loader2, Menu, MessageSquareText, Redo2, RotateCw, Sparkles, Trash2, Undo2, Upload, UploadCloud } from "lucide-react";

import { FEEDBACK_FORM_URL } from "@/constant/site-links";

import { UserStatusActions } from "@/components/layout/user-status-actions";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasStore, type CanvasProjectSaveState } from "../stores/use-canvas-store";

/** 顶栏宽度低于这个值就切到紧凑布局（只留图标）。完整布局（标题 + 保存状态槽 140 + 资产/反馈文字 + 积分/消息/主题/头像）约需 760px */
export const CANVAS_TOP_BAR_COMPACT_WIDTH = 760;

export function isCanvasTopBarCompact(width: number) {
    return width > 0 && width < CANVAS_TOP_BAR_COMPACT_WIDTH;
}

export function CanvasTopBar({
    title,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    saveState,
    canUndo,
    canRedo,
    onWorkbench,
    onDeleteProject,
    onImportImage,
    onExport,
    exporting = false,
    onUndo,
    onRedo,
    assetsOpen,
    onToggleAssets,
}: {
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    saveState?: CanvasProjectSaveState;
    canUndo: boolean;
    canRedo: boolean;
    onWorkbench: () => void;
    onDeleteProject: () => void;
    onImportImage: () => void;
    /** 导出当前画布（含素材的 zip，与列表页「导出画布」同一格式） */
    onExport?: () => void;
    exporting?: boolean;
    onUndo: () => void;
    onRedo: () => void;
    assetsOpen: boolean;
    onToggleAssets: () => void;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const titleRef = useRef<HTMLDivElement>(null);
    const menuTriggerRef = useRef<HTMLButtonElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    /* 第 20 条：顶栏的文字标签按视口断点（sm:）显示，Agent 停靠后画布只剩 ~600px，视口断点感知不到，
     * 按钮互相压住、标题被挤到 0 宽。这里按顶栏自身宽度判断，窄时切成和手机一样的「只留图标」布局（CSS 见 global-canvas-overrides.css）。 */
    const barRef = useRef<HTMLDivElement>(null);
    const [compact, setCompact] = useState(false);
    useEffect(() => {
        const element = barRef.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const sync = () => setCompact(isCanvasTopBarCompact(element.getBoundingClientRect().width));
        sync();
        const observer = new ResizeObserver(sync);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) onFinishTitleEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    useEffect(() => {
        if (!menuOpen) return;
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (menuTriggerRef.current?.contains(target)) return;
            if (target instanceof Element && target.closest(".ant-dropdown, .ant-dropdown-menu, .ant-dropdown-menu-submenu, .ant-dropdown-menu-submenu-popup")) return;
            setMenuOpen(false);
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [menuOpen]);

    return (
        <>
            <div
                ref={barRef}
                className="canvas-topbar pointer-events-none absolute left-0 right-0 top-0 z-50 flex h-16 items-center justify-between gap-2 px-3 sm:h-20 sm:px-6"
                data-save-status={saveState?.status || "saved"}
                data-compact={compact ? "true" : "false"}
            >
                <div className="canvas-topbar-left pointer-events-auto flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
                    <Dropdown
                        rootClassName="canvas-topbar-menu"
                        open={menuOpen}
                        onOpenChange={setMenuOpen}
                        trigger={["click"]}
                        menu={{
                            onClick: () => setMenuOpen(false),
                            items: [
                                { key: "workbench", icon: <Sparkles className="size-4" />, label: "工作台", onClick: onWorkbench },
                                { key: "docs", icon: <BookOpen className="size-4" />, label: "使用帮助", onClick: () => window.location.assign("/help?section=canvas") },
                                { type: "divider" },
                                { key: "import", icon: <Upload className="size-4" />, label: "导入素材", onClick: onImportImage },
                                ...(onExport
                                    ? [
                                          {
                                              key: "export",
                                              disabled: exporting,
                                              icon: exporting ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />,
                                              label: exporting ? "正在导出…" : "导出画布",
                                              onClick: onExport,
                                          },
                                      ]
                                    : []),
                                { type: "divider" },
                                { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text="撤销" shortcut="⌘ Z" />, onClick: onUndo },
                                { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text="重做" shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                                { type: "divider" },
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: "删除画布", onClick: onDeleteProject },
                            ],
                        }}
                    >
                        <button ref={menuTriggerRef} type="button" className="grid size-9 shrink-0 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} aria-label="打开画布菜单">
                            <Menu className="size-5" />
                        </button>
                    </Dropdown>

                    <div ref={titleRef} className="canvas-topbar-title flex min-w-0 items-center gap-2">
                        {isTitleEditing ? (
                            <input
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="w-[min(280px,48vw)] max-w-[280px] bg-transparent p-0 text-left text-base font-semibold tracking-normal outline-none"
                                style={{ color: theme.node.text }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="canvas-topbar-title-button block min-w-0 max-w-[min(34vw,280px)] truncate border-b border-dashed border-transparent text-left text-sm font-semibold tracking-normal transition hover:border-current sm:text-base"
                                onDoubleClick={onStartTitleEditing}
                                title="双击修改画布名称"
                            >
                                {title}
                            </button>
                        )}
                    </div>
                    <CanvasSaveStatus saveState={saveState} theme={theme} themeName={colorTheme} />
                    {/* 窄屏省掉分隔线，把宽度留给标题 */}
                    <span className="hidden h-4 w-px shrink-0 sm:block" style={{ background: theme.toolbar.border }} aria-hidden="true" />
                    <button
                        type="button"
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium transition hover:opacity-70 focus-visible:outline-none focus-visible:ring-2"
                        style={{ background: assetsOpen ? theme.toolbar.itemHover : "transparent", color: theme.node.text }}
                        onClick={onToggleAssets}
                        aria-label={assetsOpen ? "关闭资产面板" : "打开资产面板"}
                        aria-expanded={assetsOpen}
                    >
                        <LibraryBig className="size-4" aria-hidden="true" />
                        <span className="hidden sm:inline">资产</span>
                    </button>
                </div>

                <div className="canvas-topbar-actions pointer-events-auto flex shrink-0 items-center gap-2 sm:gap-2.5">
                    {/* 反馈入口：与侧边栏同一个飞书表单，新窗口打开，不打断画布编辑 */}
                    <a
                        href={FEEDBACK_FORM_URL}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium transition hover:opacity-70 focus-visible:outline-none focus-visible:ring-2"
                        style={{ background: "transparent", color: theme.node.text }}
                        aria-label="反馈问题"
                        title="反馈问题"
                    >
                        <MessageSquareText className="size-4" aria-hidden="true" />
                        <span className="hidden sm:inline">反馈</span>
                    </a>
                    {/* Agent 入口在底部工具栏右侧的呼吸球 */}
                    <UserStatusActions variant="canvas" />
                </div>
            </div>
        </>
    );
}

type CanvasTopBarTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

/**
 * 状态标签槽位的固定宽度：四种状态里最宽的是「保存失败 · 重试」，约 136px。
 * 槽位宽度恒定、标签在槽内左对齐，状态切换时右侧的分隔线与「资产」按钮不再跟着跳（N3）。
 * 窄屏（< sm）只显示图标，槽位收成 32px。
 */
export const SAVE_STATUS_SLOT_CLASS = "canvas-save-status-slot flex h-7 w-8 shrink-0 items-center justify-start sm:w-auto sm:min-w-[64px]";

/** 浅色下画布主题的 danger（#dc2626）在 #fff1f2 上只有 4.40:1，12px 字不够 4.5，换深一档 */
const LIGHT_DANGER_TEXT = "#b91c1c";

/** 保存中的主文案：普通保存（含首次保存里网络抖动的静默重试）一律「保存中…」，只有失败后的重试才是「重试中…」 */
export function savingStatusLabel(saveState?: CanvasProjectSaveState) {
    switch (saveState?.phase) {
        case "retry":
            return "重试中…";
        case "reload":
            return "载入中…";
        case "overwrite":
            return "覆盖中…";
        default:
            return "保存中…";
    }
}

/** 保存失败的 tooltip：只说一遍。store 的离线文案本身已经写了「恢复连接后会自动保存」，不再追加同义提示 */
export function saveErrorTooltip(saveState: CanvasProjectSaveState | undefined, secondsUntilRetry: number) {
    const message = saveState?.message || "画布保存失败";
    if (saveState?.offline) return /自动(保存|重试)/.test(message) ? message : `${message}，恢复联网后会自动重试`;
    if (saveState?.nextRetryAt) return `${message}，${secondsUntilRetry} 秒后自动重试`;
    return `${message}，可点击重试`;
}

/**
 * 冲突菜单：按风险从低到高排。另存为副本（什么都不丢）→ 用我的版本覆盖（覆盖别处的改动）→
 * 分隔线 → 载入最新版本（丢弃本页改动，危险色、放最后）。
 */
export function buildConflictMenuItems({ onSaveCopy, onOverwrite, onReload }: { onSaveCopy: () => void; onOverwrite: () => void; onReload: () => void }): NonNullable<MenuProps["items"]> {
    return [
        { key: "copy", icon: <CopyPlus className="size-4" />, label: "另存为副本", onClick: onSaveCopy },
        { key: "overwrite", icon: <UploadCloud className="size-4" />, label: "用我的版本覆盖", onClick: onOverwrite },
        { type: "divider" },
        { key: "reload", danger: true, icon: <Download className="size-4" />, label: "载入最新版本（会丢弃本页改动）", onClick: onReload },
    ];
}

/**
 * 保存状态常驻展示：已保存 / 保存中 / 保存失败·重试 / 版本冲突·处理。
 * 直接读 store 的保存动作（按路由里的画布 id），不需要页面层再透传回调。
 */
function CanvasSaveStatus({ saveState, theme, themeName }: { saveState?: CanvasProjectSaveState; theme: CanvasTopBarTheme; themeName: "light" | "dark" }) {
    const { message, modal } = App.useApp();
    const router = useRouter();
    const params = useParams<{ id?: string }>();
    const projectId = params?.id || "";
    const retryProjectSave = useCanvasStore((state) => state.retryProjectSave);
    const reloadProjectFromServer = useCanvasStore((state) => state.reloadProjectFromServer);
    const overwriteProjectWithLocal = useCanvasStore((state) => state.overwriteProjectWithLocal);
    const saveProjectAsCopy = useCanvasStore((state) => state.saveProjectAsCopy);
    const [busy, setBusy] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const status = saveState?.status || "saved";
    const nextRetryAt = status === "error" ? saveState?.nextRetryAt : undefined;

    useEffect(() => {
        if (!nextRetryAt) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [nextRetryAt]);

    if (!projectId) return null;

    const run = async (action: () => Promise<unknown>, success?: string) => {
        if (busy) return;
        setBusy(true);
        try {
            await action();
            if (success) message.success(success);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "操作失败，请稍后再试");
        } finally {
            setBusy(false);
        }
    };

    const confirmReload = () =>
        modal.confirm({
            title: "载入最新版本？",
            content: "将载入服务器上的最新内容，本页尚未保存的改动会被丢弃。如需保留，可先「另存为副本」。",
            okText: "载入最新版本",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: () => run(() => reloadProjectFromServer(projectId), "已载入最新版本"),
        });
    const confirmOverwrite = () =>
        modal.confirm({
            title: "用本页内容覆盖？",
            content: "将以本页当前内容为准保存，其他页面或设备上刚做的改动会被覆盖。",
            okText: "覆盖保存",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: () => run(() => overwriteProjectWithLocal(projectId)),
        });
    const saveCopy = () =>
        run(async () => {
            const id = await saveProjectAsCopy(projectId);
            message.success("已另存为副本，正在打开");
            router.push(`/canvas/${encodeURIComponent(id)}`);
        });

    /* 水平内边距按状态各自给，避免 px-2 与 px-0.5/px-1.5 同时出现时靠 CSS 先后顺序决胜 */
    const chipBase = "canvas-save-status inline-flex h-7 max-w-full shrink-0 items-center gap-1 rounded-full text-xs font-medium leading-none";
    const dangerText = themeName === "light" ? LIGHT_DANGER_TEXT : theme.node.danger;
    let chip: ReactNode;

    if (status === "saved") {
        /* faint（#94a3b8）在 #fafafa 上只有 2.46:1，改用 muted（浅色 #64748b ≈ 4.6:1） */
        chip = (
            <span className={`${chipBase} px-2`} style={{ color: theme.node.muted }} role="status" aria-live="polite" title="所有改动已保存">
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">已保存</span>
            </span>
        );
    } else if (status === "saving") {
        const label = savingStatusLabel(saveState);
        chip = (
            <span className={`${chipBase} px-2`} style={{ color: theme.node.muted }} role="status" aria-live="polite" aria-label={label} title={saveState?.message || label}>
                <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                <span className="hidden sm:inline">{label}</span>
            </span>
        );
    } else if (status === "error") {
        const seconds = nextRetryAt ? Math.max(0, Math.ceil((nextRetryAt - now) / 1000)) : 0;
        chip = (
            <Tooltip title={saveErrorTooltip(saveState, seconds)}>
                <span className={`${chipBase} px-0.5 sm:pl-2 sm:pr-0.5`} style={{ color: dangerText, background: theme.node.dangerSurface, border: `1px solid ${theme.node.dangerBorder}` }} role="alert">
                    <CloudOff className="hidden size-3.5 shrink-0 sm:block" aria-hidden="true" />
                    <span className="hidden sm:inline">保存失败</span>
                    {/* 点击区 24px 高（WCAG 2.5.8），hover 有底色；窄屏只剩这个图标按钮 */}
                    <button
                        type="button"
                        className="canvas-save-retry inline-flex h-6 min-w-6 shrink-0 items-center justify-center gap-0.5 rounded-full px-1 font-semibold transition hover:bg-black/[0.06] focus-visible:outline-none focus-visible:ring-2 disabled:opacity-50 sm:px-2 dark:hover:bg-white/10"
                        style={{ color: dangerText }}
                        onClick={() => retryProjectSave(projectId)}
                        disabled={busy}
                        aria-label="重试保存"
                    >
                        <RotateCw className="size-3 shrink-0" aria-hidden="true" />
                        <span className="hidden sm:inline">重试</span>
                    </button>
                </span>
            </Tooltip>
        );
    } else {
        /* 整个标签就是菜单触发器：菜单左缘与标签左缘对齐（N5）。
         * 顺序按风险从低到高：另存为副本（不丢任何东西）→ 覆盖服务器 → 丢弃本页改动（危险色、最后）。 */
        chip = (
            <Dropdown
                rootClassName="canvas-topbar-menu canvas-save-conflict-menu"
                trigger={["click"]}
                placement="bottomLeft"
                disabled={busy}
                menu={{ items: buildConflictMenuItems({ onSaveCopy: saveCopy, onOverwrite: confirmOverwrite, onReload: confirmReload }) }}
            >
                <button
                    type="button"
                    className={`${chipBase} cursor-pointer px-1.5 transition hover:brightness-[0.97] focus-visible:outline-none focus-visible:ring-2 disabled:opacity-50 sm:px-2`}
                    style={{ color: theme.node.warningText, background: theme.node.warningSurface, border: `1px solid ${theme.node.warningBorder}` }}
                    disabled={busy}
                    aria-label="处理版本冲突"
                    aria-haspopup="menu"
                    title={saveState?.message ? `${saveState.message}，本页改动尚未保存` : "版本冲突，本页改动尚未保存"}
                >
                    {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />}
                    <span className="hidden sm:inline">版本冲突</span>
                    <span className="ml-1 hidden font-semibold sm:inline">处理</span>
                    <ChevronDown className="hidden size-3 shrink-0 sm:block" aria-hidden="true" />
                </button>
            </Dropdown>
        );
    }

    return (
        <div className={SAVE_STATUS_SLOT_CLASS}>
            {chip}
            {/* 冲突标签本身是按钮（菜单触发器），播报交给这个隐藏的 alert，避免 role 覆盖按钮语义 */}
            {status === "conflict" ? (
                <span className="sr-only" role="alert">
                    版本冲突，本页改动尚未保存
                </span>
            ) : null}
        </div>
    );
}

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}
