"use client";

import { useEffect, useState } from "react";
import { studioOrigin } from "@/lib/studio-origin";

export default function StudioAdminPage() {
    const [error, setError] = useState(false);
    useEffect(() => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort("timeout"), 5000);
        void (async () => {
            try {
                const result = await fetch("/api/studio/admin-ticket", { method: "POST", signal: abort.signal });
                if (!result.ok) throw new Error("Admin SSO denied");
                const { ticket, origin } = await result.json();
                if (origin !== studioOrigin() || typeof ticket !== "string") throw new Error("Invalid destination");
                if (!abort.signal.aborted) location.replace(`${origin}/studio-admin#${encodeURIComponent(ticket)}`);
            } catch { if (!abort.signal.aborted || abort.signal.reason === "timeout") setError(true); }
        })();
        return () => { clearTimeout(timer); abort.abort(); };
    }, []);

    return <main className="grid h-full place-content-center" role="status">{error ? "连镜后台自动认证失败，请确认本地管理员绑定。" : "正在进入连镜后台…"}</main>;
}
