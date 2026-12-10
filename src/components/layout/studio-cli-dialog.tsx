"use client";

import { useEffect, useRef, useState } from "react";

export function StudioCliDialog({ origin, onClose }: { origin: string; onClose: () => void }) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const frameRef = useRef<HTMLIFrameElement>(null);
    const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const timer = window.setTimeout(() => setStatus("error"), 12000);
        const receive = (event: MessageEvent) => {
            if (event.origin !== origin || event.source !== frameRef.current?.contentWindow || event.data?.v !== 1) return;
            if (event.data.type === "CLI_READY") {
                window.clearTimeout(timer);
                setStatus("ready");
            }
            if (event.data.type === "CLI_CLOSE") onClose();
        };

        window.addEventListener("message", receive);
        dialog.showModal();
        return () => {
            window.removeEventListener("message", receive);
            window.clearTimeout(timer);
            dialog.close();
        };
    }, [origin, onClose]);

    return (
        <dialog
            ref={dialogRef}
            aria-label="画布 CLI"
            onCancel={onClose}
            className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 backdrop:bg-transparent"
        >
            {status !== "ready" && (
                <div className="absolute inset-0 grid place-items-center bg-black/25">
                    <div className="flex items-center gap-4 rounded-xl bg-[var(--surface-panel)] px-4 py-3 text-sm text-[var(--ink-1)] shadow-lg">
                        <span role="status">{status === "loading" ? "正在加载画布 CLI…" : "画布 CLI 加载超时，请关闭后重试。"}</span>
                        <button type="button" onClick={onClose} className="rounded-md px-2 py-1 hover:bg-[var(--surface-soft)]">关闭</button>
                    </div>
                </div>
            )}
            <iframe
                ref={frameRef}
                src={`${origin}/studio-cli?embed=1`}
                title="画布 CLI"
                allow="clipboard-write"
                tabIndex={status === "ready" ? undefined : -1}
                aria-hidden={status !== "ready" || undefined}
                className="block h-full w-full border-0"
                style={{ visibility: status === "ready" ? "visible" : "hidden" }}
            />
        </dialog>
    );
}
