"use client";

import { useEffect, useRef, useState } from "react";

type Action = "signup_code" | "signup_confirm";
type Turnstile = {
    render(el: HTMLElement, opts: Record<string, unknown>): string;
    remove(widget: string): void;
};

let loader: Promise<Turnstile> | undefined;
function loadWidget() {
    const api = () => (window as Window & { turnstile?: Turnstile }).turnstile;
    if (api()) return Promise.resolve(api()!);
    if (!loader) loader = new Promise<Turnstile>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce || "";
        const fail = () => {
            clearTimeout(timeout);
            script.remove();
            loader = undefined;
            reject(new Error("验证服务加载失败"));
        };
        const timeout = setTimeout(fail, 15000);
        script.onerror = fail;
        script.onload = () => {
            clearTimeout(timeout);
            if (api()) resolve(api()!);
            else fail();
        };
        document.head.append(script);
    });
    return loader;
}

// Request a fresh, single-use token only for an explicit code request or a server-requested step-up.
export function useSignupChallenge() {
    const host = useRef<HTMLDivElement>(null);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    const cancel = useRef<(() => void) | null>(null);
    useEffect(() => () => cancel.current?.(), []);

    async function challenge(action: Action) {
        setBusy(true);
        setStatus("正在进行安全验证…");
        try {
            const response = await fetch("/api/auth/signup-guard", { cache: "no-store", signal: AbortSignal.timeout(10000) });
            if (!response.ok) throw new Error("暂时无法加载验证，请重试");
            const config = await response.json() as { required: boolean; siteKey?: string };
            if (!config.required) return;
            if (!config.siteKey || !host.current) throw new Error("请刷新注册页后重试");
            const api = await loadWidget();
            const el = host.current;
            if (!el) throw new Error("注册页已关闭");
            el.scrollIntoView({ block: "nearest" });
            let widget: string | undefined;
            let timeout: ReturnType<typeof setTimeout> | undefined;
            try {
                return await new Promise<string>((resolve, reject) => {
                    const fail = () => reject(new Error("验证未完成，请点击重试"));
                    cancel.current = fail;
                    timeout = setTimeout(fail, 120000);
                    widget = api.render(el, {
                        sitekey: config.siteKey, action, size: "flexible", language: "zh-cn",
                        callback: resolve, "error-callback": fail, "expired-callback": fail, "timeout-callback": fail,
                        retry: "never", "response-field": false,
                        "before-interactive-callback": () => {
                            setStatus("请完成下方验证");
                            el.scrollIntoView({ block: "center" });
                        },
                    });
                });
            } finally {
                clearTimeout(timeout);
                cancel.current = null;
                if (widget !== undefined) api.remove(widget);
            }
        } finally {
            setBusy(false);
            setStatus("");
        }
    }
    const element = <div hidden={!busy} className="text-xs text-stone-500">
        <span role="status">{status}</span>
        <div ref={host} className="mt-1" />
    </div>;
    return { challenge, element, busy };
}
