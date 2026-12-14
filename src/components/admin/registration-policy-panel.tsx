"use client";

import { useEffect, useState } from "react";
import { Button, Select } from "antd";
import { parseRegistrationPolicy, type RegistrationPolicy } from "@/lib/registration-policy";

type Snapshot = { policy: RegistrationPolicy; revision: number };
async function syncPolicy(change?: Snapshot): Promise<Snapshot> {
    const response = await fetch("/api/admin/registration-policy", {
        method: change ? "PATCH" : "GET",
        cache: "no-store",
        headers: change ? { "Content-Type": "application/json" } : undefined,
        body: change ? JSON.stringify(change) : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "注册规则暂时不可用");
    return { policy: parseRegistrationPolicy(data.policy), revision: data.revision };
}

export function RegistrationPolicyPanel() {
    const [saved, setSaved] = useState<Snapshot>();
    const [draft, setDraft] = useState<RegistrationPolicy>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        let alive = true;
        syncPolicy().then(snapshot => {
            if (alive) { setSaved(snapshot); setDraft(snapshot.policy); }
        }).catch(() => { if (alive) setError("读取注册规则失败，请刷新页面"); });
        return () => { alive = false; };
    }, []);
    async function save() {
        if (!draft || !saved || busy) return;
        setBusy(true);
        setError("");
        try {
            const result = await syncPolicy({ policy: parseRegistrationPolicy(draft), revision: saved.revision });
            setSaved(result);
            setDraft(result.policy);
        } catch (e) {
            setError(e instanceof Error ? e.message : "保存失败");
        } finally { setBusy(false); }
    }
    if (!draft || !saved) return <p className="text-xs text-zinc-500">{error || "读取注册规则中…"}</p>;
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved.policy);
    return (
        <div className="grid min-w-0 gap-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-sm">注册邮箱范围</strong>
                <Select aria-label="邮箱规则模式" disabled={busy} value={draft.mode} className="w-32"
                    options={[{ value: "enforce", label: "仅允许名单" }, { value: "observe", label: "仅记录" }, { value: "off", label: "关闭限制" }]}
                    onChange={mode => setDraft({ ...draft, mode })} />
            </div>
            <p className="text-xs leading-5 text-zinc-500">仅限制新用户注册。输入完整域名后按回车添加。登录和找回密码不受影响。</p>
            {(["allowed", "blocked"] as const).map(key => (
                <div key={key} className="grid min-w-0 gap-1.5">
                    <span className="text-xs">{key === "allowed" ? "允许注册" : "禁止注册"} · {draft[key].length}</span>
                    <Select aria-label={key === "allowed" ? "允许的邮箱域名" : "禁止的邮箱域名"} mode="tags" disabled={busy}
                        className="w-full min-w-0" tokenSeparators={[",", "，", " ", "、", "\n"]} placeholder="例如 qq.com"
                        value={draft[key]} onChange={(items: string[]) => setDraft({ ...draft, [key]: items })} />
                </div>
            ))}
            {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span role="status" className="text-xs text-zinc-500">{dirty ? "规则尚未保存" : "当前版本 " + saved.revision}</span>
                <Button size="small" disabled={!dirty} loading={busy} onClick={save}>单独保存邮箱规则</Button>
            </div>
        </div>
    );
}
