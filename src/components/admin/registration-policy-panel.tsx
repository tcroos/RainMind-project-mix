"use client";

import { useEffect, useState } from "react";
import { Button, InputNumber, Select } from "antd";
import { defaultSignupGuard, parseRegistrationPolicy, type RegistrationPolicy } from "@/lib/registration-policy";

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
    const guard = draft.guard ?? defaultSignupGuard;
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
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-500/15 pt-3">
                <strong>注册人机验证</strong>
                <Select aria-label="人机验证模式" disabled={busy} value={guard.mode} className="w-32"
                    options={[{ value: "enforce", label: "启用验证" }, { value: "observe", label: "仅观察" }, { value: "off", label: "关闭" }]}
                    onChange={mode => setDraft({ ...draft, guard: { ...guard, mode } })} />
            </div>
            <p className="text-xs leading-5 text-zinc-500">注册发码时验证。共享网络达到阈值后，提交注册时追加验证。清除 Cookie 会重置浏览器标识。</p>
            {([["ipPerHour", "同一 IP 每小时注册达到（个）", 100], ["devicePerDay", "每浏览器 24 小时注册上限（个）", 100],
                ["cooldownMinutes", "浏览器发码 5 次的限制窗口（分钟）", 1440]] as const).map(([key, label, max]) =>
                <label key={key} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    {label}
                    <InputNumber aria-label={label} min={1} max={max} precision={0} disabled={busy} value={guard[key]}
                        onChange={v => v !== null && setDraft({ ...draft, guard: { ...guard, [key]: v } })} />
                </label>)}
            <p className="text-xs text-zinc-500">每个邮箱每小时最多 5 次，间隔至少 60 秒。仅观察模式不会执行新增限制。</p>
            {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span role="status" className="text-xs text-zinc-500">{dirty ? "规则尚未保存" : "当前版本 " + saved.revision}</span>
                <Button size="small" disabled={!dirty} loading={busy} onClick={save}>保存注册规则</Button>
            </div>
        </div>
    );
}
