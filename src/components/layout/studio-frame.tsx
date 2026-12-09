"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { studioHostRoute, studioRoute } from "@/lib/studio-route";
import { useUserStore } from "@/stores/use-user-store";
import { useThemeStore } from "@/stores/use-theme-store";

export function StudioFrame({ origin, visible }: { origin: string; visible: boolean }) {
    const frame = useRef<HTMLIFrameElement>(null);
    const pathname = usePathname();
    const router = useRouter();
    const theme = useThemeStore((state) => state.theme);
    const [attempt, retry] = useState(0);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState(false);
    const current = useRef({ pathname, theme, router, visible });

    useEffect(() => { current.current = { pathname, theme, router, visible }; }, [pathname, theme, router, visible]);
    useEffect(() => {
        const target = frame.current?.contentWindow;
        if (!target) return;
        let pending: AbortController | undefined;
        let loading = true;
        const send = (type: string, payload = {}) => target.postMessage({ v: 1, type, ...payload }, origin);
        let creditsRefreshing = false;
        const timer = setTimeout(() => { if (loading) setError(true); }, 12000);
        const logout = () => { pending?.abort(); pending = undefined; send("AUTH_LOGOUT"); };
        const unsubscribe = useUserStore.subscribe((state, previous) => {
            if (previous.user && state.user?.id !== previous.user.id) { logout(); setReady(false); }
        });
        const onMessage = async (event: MessageEvent) => {
            if (event.origin !== origin || event.source !== target || event.data?.v !== 1) return;
            const msg = event.data;
            if (msg.type === "READY") {
                const route = studioHostRoute(current.current.pathname);
                if (route) send("NAVIGATE", { path: route.child });
                send("THEME_SYNC", { theme: current.current.theme === "light" ? "light" : "dark" });
                return;
            }
            if (msg.type === "REQUEST_LOGIN" || msg.type === "AUTH_EXPIRED") {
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
            if (msg.type === "REQUEST_ROUTE") {
                // 双画布切换：连镜侧请求跳回宿主路由（如经典画布 /canvas）。
                // 仅接受站内路径，防 open-redirect。
                if (typeof msg.path === "string" && /^\/[a-z][a-z0-9/_-]*$/i.test(msg.path) && !msg.path.startsWith("//")) {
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
        return () => { window.removeEventListener("message", onMessage); unsubscribe(); clearTimeout(timer); pending?.abort(); };
    }, [origin, attempt]);

    useEffect(() => {
        const route = studioHostRoute(pathname);
        if (visible && route) frame.current?.contentWindow?.postMessage({ v: 1, type: "NAVIGATE", path: route.child }, origin);
    }, [origin, pathname, visible]);
    useEffect(() => {
        frame.current?.contentWindow?.postMessage({ v: 1, type: "THEME_SYNC", theme: theme === "light" ? "light" : "dark" }, origin);
    }, [origin, theme]);

    return <div hidden={!visible} className="absolute inset-0">
        <iframe key={attempt} ref={frame} title="RainMind 工作台" className="h-full w-full border-0" src={`${origin}/canvases?embed=1`} />
        {ready && studioHostRoute(pathname)?.fullscreen && (
            <button type="button" className="absolute bottom-4 left-4 z-10 rounded-lg border bg-background px-3 py-2 text-sm shadow" onClick={() => router.replace("/canvas")}>返回画布列表</button>
        )}
        {(!ready || error) && <div className="absolute inset-0 grid place-content-center bg-background">
            {error ? <button type="button" onClick={() => { setError(false); setReady(false); retry((value) => value + 1); }}>工作台暂不可用，点击重试</button> : <span role="status">正在连接工作台…</span>}
        </div>}
    </div>;
}
