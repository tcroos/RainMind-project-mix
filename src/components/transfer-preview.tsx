"use client";

import { useEffect, useState, type ReactNode } from "react";

type Media = { id: string; runId: string; type: "image" | "video"; src: string };
const listeners = new Map<(rows: Media[]) => void, string>();
let polling = false;

async function poll() {
    if (polling) return;
    polling = true;
    try {
        if (!document.hidden) {
            const ids = Array.from(new Set(listeners.values()));
            while (ids.length) {
                const batch = ids.splice(0, 24);
                const params = new URLSearchParams();
                batch.forEach(id => params.append("id", id));
                const response = await fetch("/api/generation-tasks/previews?" + params, { cache: "no-store", signal: AbortSignal.timeout(5000) });
                if (!response.ok) break;
                const rows: Media[] = await response.json();
                listeners.forEach((id, notify) => {
                    if (batch.includes(id)) notify(rows.filter(row => row.id === id || row.runId === id));
                });
            }
        }
    } catch {
        // Preview is optional. Generation and settlement use the normal task stream.
    } finally {
        if (listeners.size) window.setTimeout(pollNext, 2200);
        else polling = false;
    }
}

function pollNext() {
    polling = false;
    if (listeners.size) void poll();
}

export function TransferPreview({ taskId, children, index = 0 }: { taskId?: string; children: ReactNode; index?: number }) {
    const [media, setMedia] = useState<Media>();
    const [ready, setReady] = useState("");
    useEffect(() => {
        setMedia(undefined);
        setReady("");
        if (!taskId) return;
        const update = (rows: Media[]) => setMedia(rows[index]);
        listeners.set(update, taskId);
        void poll();
        return () => { listeners.delete(update); };
    }, [taskId, index]);
    if (!media || (media.id !== taskId && media.runId !== taskId)) return <>{children}</>;
    const visible = ready === media.src;
    const props = { src: media.src, className: "absolute inset-0 h-full w-full object-contain", onError: () => setReady("") };
    return <>
        {!visible && children}
        <div className="absolute inset-0 overflow-hidden" style={{ visibility: visible ? "visible" : "hidden" }}>
            {media.type === "image" ? <img {...props} referrerPolicy="no-referrer" alt="转存预览" onLoad={() => setReady(media.src)} /> :
                <video {...props} muted playsInline preload="metadata" controls onLoadedMetadata={() => setReady(media.src)} />}
            <span className="pointer-events-none absolute right-2 top-2 rounded-full bg-black/60 px-2 py-1 text-xs text-white">正在保存</span>
        </div>
    </>;
}
