"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useCallback, useEffect, useState, type ReactNode } from "react";

import { AnnouncementMarquee } from "@/components/layout/announcement-marquee";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { InsufficientPointsModal } from "@/components/billing/insufficient-points-modal";
import { isFullscreenWorkspacePath } from "@/components/layout/app-workspace-path";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, clampSidebarWidth, sidebarModeForWidth } from "@/components/layout/sidebar-width";
import { SiteLogo } from "@/components/layout/site-logo";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { navigationToolForPathname } from "@/constant/navigation-tools";
import { appStorageKey } from "@/lib/storage-keys";
import { DEFAULT_SITE_TITLE, resolveSiteTitle } from "@/lib/site-brand";
import { usePublicSessionStore } from "@/stores/use-public-session-store";
import { StudioFrame } from "@/components/layout/studio-frame";
import { StudioCliDialog } from "@/components/layout/studio-cli-dialog";
import { studioOrigin } from "@/lib/studio-origin";
import { studioHostRoute } from "@/lib/studio-route";

/* 侧栏宽度落在 localStorage：只有一个数字，不值得建 store。
 * 换了新键名（sidebar_width），旧的 sidebar_expanded 偏好不再读取 —— 产品要求默认收起，
 * 老用户第一次进来也从收起态开始，之后拖到多宽就记住多宽。 */
const SIDEBAR_WIDTH_STORAGE_KEY = appStorageKey("sidebar_width");

export function AppWorkspaceShell({ children }: { children: ReactNode }) {
    const pathname = usePathname();
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const [canvasCliOpen, setCanvasCliOpen] = useState(false);
    const closeCanvasCli = useCallback(() => setCanvasCliOpen(false), []);
    /* 首帧固定按收起宽度渲染，保证服务端与客户端首帧一致；挂载后再读回上一次的宽度。 */
    const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_MIN_WIDTH);
    useEffect(() => {
        let stored: string | null = null;
        try {
            stored = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
        } catch {
            return;
        }
        if (stored) setSidebarWidth(clampSidebarWidth(Number(stored)));
    }, []);

    const saveSidebarWidth = (width: number) => {
        try {
            window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
        } catch {
            /* 隐私模式或配额写满：偏好留不住，但不影响拖拽本身 */
        }
    };
    const changeSidebarWidth = (width: number, done: boolean) => {
        setSidebarWidth(width);
        if (done) saveSidebarWidth(width);
    };
    const toggleSidebarExpanded = () => {
        const next = sidebarModeForWidth(sidebarWidth) === "collapsed" ? SIDEBAR_MAX_WIDTH : SIDEBAR_MIN_WIDTH;
        setSidebarWidth(next);
        saveSidebarWidth(next);
    };
    const site = usePublicSessionStore((state) => state.payload?.settings?.site) || { title: DEFAULT_SITE_TITLE, logoUrl: "/logo.svg" };
    const siteTitle = resolveSiteTitle(site.title);
    const tool = navigationToolForPathname(pathname);
    const fullscreen = isFullscreenWorkspacePath(pathname);
    // 双画布切换：/canvas 及 /canvas/:id 走 StudioFrame（连镜 iframe），其余路径原生渲染
    const origin = studioOrigin();
    const openCanvasCli = origin ? () => setCanvasCliOpen(true) : undefined;
    const studio = origin ? studioHostRoute(pathname) : null;
    const hideChrome = studio ? studio.fullscreen : fullscreen;
    const rootSlug = pathname.split("/").filter(Boolean)[0] || "";
    /* 创作页要「背景顶到最上面」：页头是透明的，如果背景画在 <main> 里，
     * 就只能从页头下沿开始，64px 处会留一道横向接缝。
     * 所以把环境光挂到外壳这一层：外壳 isolate 成一个层叠上下文，
     * 背景走 z-index:-1，正好压在底色之上、页头/侧栏/内容之下。 */
    const ambientBackdrop = rootSlug === "create";

    if (!origin && fullscreen) return <div className="h-dvh min-h-0 overflow-hidden">{children}</div>;

    return (
        <div className="workspace-shell relative isolate flex h-dvh min-h-0 flex-col overflow-hidden bg-[var(--surface-canvas)] text-foreground">
            {ambientBackdrop ? <div className="create-ambient" aria-hidden data-testid="create-ambient" /> : null}
            {!hideChrome && <AnnouncementMarquee />}
            <Suspense fallback={null}>
                <InsufficientPointsModal />
            </Suspense>
            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                {!hideChrome && <AppSidebar activeToolSlug={tool?.slug} width={sidebarWidth} onWidthChange={changeSidebarWidth} onToggleExpanded={toggleSidebarExpanded} onOpenCanvasCli={openCanvasCli} />}
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                    {/* 桌面端不再有顶栏：整块内容从最上方开始，不再被一条 64px 的横条切断。
                     * 账号、积分、主题、消息都已收进侧栏底部（AccountRailBar 的展开菜单）。
                     * 窄屏没有侧栏，仍需要一条极简栏放「菜单键 + logo + 消息」，
                     * 所以这里只保留 lg:hidden 的部分。 */}
                    {!hideChrome && <div className="flex h-14 shrink-0 items-center justify-between gap-3 px-3 lg:hidden">
                        <div className="flex min-w-0 items-center gap-2.5">
                            <button
                                type="button"
                                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-[var(--ink-2)] transition-colors hover:bg-[var(--surface-inset)] hover:text-[var(--ink-1)]"
                                onClick={() => setMobileNavOpen(true)}
                                aria-label="打开导航菜单"
                                title="导航菜单"
                            >
                                <Menu className="size-5" />
                            </button>
                            <Link href="/create" className="inline-flex shrink-0 items-center" aria-label={siteTitle}>
                                <SiteLogo logoUrl={site.logoUrl} className="size-6" />
                            </Link>
                        </div>
                        <div className="min-w-0 shrink-0">
                            <UserStatusActions showAccountCluster={false} />
                        </div>
                    </div>}
                    <div id="workspace-content" className="relative min-h-0 min-w-0 flex-1 overflow-hidden">{studio ? null : children}{origin && <StudioFrame origin={origin} visible={Boolean(studio)} />}</div>
                </div>
            </div>
            <MobileNavDrawer open={mobileNavOpen} activeToolSlug={tool?.slug} onClose={() => setMobileNavOpen(false)} onOpenCanvasCli={openCanvasCli} />
            {origin && canvasCliOpen && <StudioCliDialog origin={origin} onClose={closeCanvasCli} />}
        </div>
    );
}
