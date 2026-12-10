"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { studioHostRoute, studioRoute } from "@/lib/studio-route";
import { useUserStore } from "@/stores/use-user-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { listCanvasProjectSummaries, createCanvasProject, getCanvasProject, deleteCanvasProjects, saveCanvasProjectMutation } from "@/services/api/canvas-projects";
import { createCanvasProjectMutation } from "@/lib/canvas-project-mutation";

export function StudioFrame({ origin, visible }: { origin: string; visible: boolean }) {
    const frame = useRef<HTMLIFrameElement>(null);
    const connectedFrame = useRef<HTMLIFrameElement | null>(null);
    const pathname = usePathname();
    const router = useRouter();
    const [attempt, retry] = useState(0);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState(false);
    const current = useRef({ pathname, router, visible });

    useEffect(() => { current.current = { pathname, router, visible }; }, [pathname, router, visible]);
    useEffect(() => {
        const iframe = frame.current;
        const target = iframe?.contentWindow;
        if (!iframe || !target) return;
        let pending: AbortController | undefined;
        let loading = true;
        const send = (type: string, payload = {}) => {
            if (connectedFrame.current === iframe) target.postMessage({ v: 1, type, ...payload }, origin);
        };
        let studioThemeReady = false;
        let applyingStudioTheme = false;
        const unsubscribeTheme = useThemeStore.subscribe((state, previous) => {
            if (studioThemeReady && !applyingStudioTheme && state.theme !== previous.theme) send("THEME_SYNC", { theme: state.theme });
        });
        let creditsRefreshing = false;
        const classicActions = new Set<string>();
        const timer = setTimeout(() => { if (loading) setError(true); }, 12000);
        let signedOut = false;
        const unsubscribe = useUserStore.subscribe((state, previous) => {
            if (state.user?.id === previous.user?.id) return;
            if (previous.user) {
                pending?.abort();
                pending = undefined;
                send("AUTH_LOGOUT");
                connectedFrame.current = null;
                signedOut = true;
                setReady(false);
            }
            if (state.user && signedOut) {
                setError(false);
                retry((value) => value + 1);
            }
        });
        const onMessage = async (event: MessageEvent) => {
            if (event.origin !== origin || event.source !== target || event.data?.v !== 1) return;
            const msg = event.data;
            if (msg.type === "READY") {
                connectedFrame.current = iframe;
                const route = studioHostRoute(current.current.pathname);
                if (route) send("NAVIGATE", { path: route.child });
                return;
            }
            if (msg.type === "THEME_CHANGED" && (msg.theme === "light" || msg.theme === "dark")) {
                studioThemeReady = true;
                const { theme, setTheme } = useThemeStore.getState();
                if (theme !== msg.theme) {
                    applyingStudioTheme = true;
                    try { setTheme(msg.theme); }
                    finally { applyingStudioTheme = false; }
                }
                return;
            }
            if (msg.type === "REQUEST_LOGIN" || msg.type === "AUTH_EXPIRED") {
                if (signedOut) return;
                if (pending || typeof msg.requestId !== "string" || !/^[\w-]{1,64}$/.test(msg.requestId)) return;
                const userId = useUserStore.getState().user?.id;
                const controller = new AbortController();
                pending = controller;
                const timeout = setTimeout(() => controller.abort(), 5000);
                try {
                    const response = await fetch("/api/studio/ticket", { method: "POST", signal: controller.signal });
                    if (!response.ok) throw new Error("Ticket unavailable");
                    const data = await response.json();
                    if (!controller.signal.aborted && typeof data.externalUserId === "string" && (!userId || data.externalUserId === userId) && (!useUserStore.getState().user || data.externalUserId === useUserStore.getState().user?.id) && typeof data.ticket === "string") {
                        send("AUTH_TICKET", { requestId: msg.requestId, ticket: data.ticket, externalUserId: data.externalUserId });
                    }
                } catch { if (pending === controller) setError(true); }
                finally { clearTimeout(timeout); if (pending === controller) pending = undefined; }
                return;
            }
            if (msg.type === "ROUTE_CHANGED" && typeof msg.path === "string") {
                const route = studioRoute(msg.path);
                if (!route || route.module !== msg.module || route.fullscreen !== msg.isFullscreenCanvas) return;
                clearTimeout(timer);
                loading = false;
                setError(false);
                setReady(true);
                if (current.current.visible && current.current.pathname !== route.host) {
                    window.history.replaceState(null, "", route.host);
                }
            }
            if (msg.type === "CLASSIC_LIST" && current.current.visible && studioHostRoute(current.current.pathname)?.child === "/canvases") {
                if (typeof msg.requestId !== "string" || !/^[\w-]{1,64}$/.test(msg.requestId)) return;
                const userId = useUserStore.getState().user?.id;
                const reply = (payload: object) => {
                    if (userId && userId === useUserStore.getState().user?.id) send("CLASSIC_LIST_RESULT", { requestId: msg.requestId, ...payload });
                };
                try {
                    const page = Number.isSafeInteger(msg.page) && msg.page > 0 ? msg.page : 1;
                    const { projects, total } = await listCanvasProjectSummaries({ page, pageSize: 20, keyword: typeof msg.keyword === "string" ? msg.keyword.slice(0, 100) : "" });
                    reply({ projects: projects.map(({ id, title, updatedAt, previews }) => ({
                        id,
                        title,
                        updatedAt,
                        previews: previews?.map((preview) => ({
                            ...preview,
                            url: preview.url.startsWith("/") ? new URL(preview.url, window.location.origin).toString() : preview.url,
                        })),
                    })), total });
                } catch { reply({ error: true }); }
                return;
            }
            if (msg.type === "CLASSIC_ACTION" && current.current.visible && studioHostRoute(current.current.pathname)?.child === "/canvases") {
                if (typeof msg.requestId !== "string" || !/^[\w-]{1,64}$/.test(msg.requestId) || classicActions.has(msg.requestId)) return;
                const userId = useUserStore.getState().user?.id;
                if (!userId) return;
                const ids = Array.isArray(msg.ids) && msg.ids.length > 0 && msg.ids.length <= 60 && msg.ids.every((id: unknown) => typeof id === "string" && /^[\w-]{1,128}$/.test(id)) ? msg.ids as string[] : null;
                classicActions.add(msg.requestId);
                try {
                    let result: unknown = {};
                    if (msg.action === "create") {
                        const project = await createCanvasProject({ title: "未命名画布" });
                        if (userId === useUserStore.getState().user?.id) current.current.router.push(`/canvas/${project.id}`);
                        result = { id: project.id };
                    } else if (msg.action === "rename" && typeof msg.id === "string" && /^[\w-]{1,128}$/.test(msg.id) && typeof msg.title === "string" && msg.title.trim()) {
                        const project = await getCanvasProject(msg.id);
                        if (userId !== useUserStore.getState().user?.id) return;
                        result = await saveCanvasProjectMutation(project.id, createCanvasProjectMutation(project, { ...project, title: msg.title.trim() }, crypto.randomUUID()));
                    } else if (msg.action === "delete" && ids) result = await deleteCanvasProjects(ids);
                    else if (msg.action === "export" && ids) {
                        const projects = await Promise.all(ids.map(getCanvasProject));
                        if (userId !== useUserStore.getState().user?.id) return;
                        const { exportCanvasProjects } = await import("@/app/(user)/canvas/utils/canvas-export");
                        result = await exportCanvasProjects(projects);
                    } else throw new Error("不支持的项目操作");
                    if (userId === useUserStore.getState().user?.id) send("CLASSIC_ACTION_RESULT", { requestId: msg.requestId, result });
                } catch (cause) {
                    if (userId === useUserStore.getState().user?.id) send("CLASSIC_ACTION_RESULT", { requestId: msg.requestId, error: cause instanceof Error ? cause.message : "项目操作失败" });
                }
                return;
            }
            if (msg.type === "CLASSIC_OPEN" && current.current.visible && studioHostRoute(current.current.pathname)?.child === "/canvases") {
                if (typeof msg.id === "string" && /^[\w-]{1,128}$/.test(msg.id)) current.current.router.push(`/canvas/${msg.id}`);
                return;
            }
            if (msg.type === "REQUEST_ROUTE") {
                // 双画布切换：连镜侧请求跳回宿主路由（如经典画布 /canvas）。
                // 仅接受站内路径，防 open-redirect。
                if (typeof msg.path === "string" && (/^\/[a-z][a-z0-9/_-]*$/i.test(msg.path) || /^\/works\?sourceType=canvas&sourceId=[\w-]{1,128}$/.test(msg.path)) && !msg.path.startsWith("//")) {
                    current.current.router.push(msg.path);
                }
                return;
            }
            if (msg.type === "CREDITS_CHANGED") {
                if (creditsRefreshing) return;
                creditsRefreshing = true;
                try {
                    const response = await fetch("/api/auth/session", { cache: "no-store" });
                    if (!response.ok) return;
                    const data = await response.json();
                    if (data?.user && data.user.id === useUserStore.getState().user?.id) useUserStore.getState().setUser(data.user);
                } catch { /* 刷新失败下次结算会再发 CREDITS_CHANGED，无需提示 */ }
                finally { creditsRefreshing = false; }
                return;
            }
            if (msg.type === "OPEN_BILLING" && current.current.visible) current.current.router.push("/billing");
        };
        window.addEventListener("message", onMessage);
        return () => {
            if (connectedFrame.current === iframe) connectedFrame.current = null;
            window.removeEventListener("message", onMessage);
            unsubscribeTheme();
            unsubscribe();
            clearTimeout(timer);
            pending?.abort();
        };
    }, [origin, attempt]);

    useEffect(() => {
        const route = studioHostRoute(pathname);
        const iframe = frame.current;
        if (visible && route && iframe && connectedFrame.current === iframe) {
            iframe.contentWindow?.postMessage({ v: 1, type: "NAVIGATE", path: route.child }, origin);
        }
    }, [origin, pathname, visible]);

    return <div hidden={!visible} className="absolute inset-0">
        <iframe key={attempt} ref={frame} title="RainMind 工作台" className="h-full w-full border-0" src={`${origin}/canvases?embed=1`} />
        {(!ready || error) && <div className="absolute inset-0 grid place-content-center bg-background">
            {error ? <button type="button" onClick={() => { setError(false); setReady(false); retry((value) => value + 1); }}>工作台暂不可用，点击重试</button> : <span role="status">正在连接工作台…</span>}
        </div>}
    </div>;
}
