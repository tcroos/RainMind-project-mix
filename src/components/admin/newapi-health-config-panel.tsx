"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Input, message, Tag } from "antd";
import { CheckCircle2, KeyRound, Link2, Save } from "lucide-react";

type ConfigSummary = { baseUrl: string; tokenConfigured: boolean; source: "database" | "environment" | "none" };

export function NewApiHealthConfigPanel() {
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [baseUrl, setBaseUrl] = useState("");
    const [token, setToken] = useState("");
    const [summary, setSummary] = useState<ConfigSummary | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch("/api/admin/newapi-health-config");
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || "读取配置失败");
            const config: ConfigSummary = payload.config;
            setSummary(config);
            setBaseUrl(config.baseUrl || "");
            setToken("");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取配置失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const save = async () => {
        setSaving(true);
        try {
            const res = await fetch("/api/admin/newapi-health-config", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ baseUrl, token }),
            });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || "保存失败");
            setSummary(payload.config);
            setToken("");
            message.success("配置已保存，token 已加密存储");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存失败");
        } finally {
            setSaving(false);
        }
    };

    const test = async () => {
        setTesting(true);
        try {
            const res = await fetch("/api/admin/newapi-health-config", { method: "POST" });
            const payload = await res.json();
            if (payload.ok) message.success(payload.message || "连接正常");
            else message.error(payload.message || "连接失败");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "连接失败");
        } finally {
            setTesting(false);
        }
    };

    const sourceLabel = { database: "后台配置", environment: "环境变量", none: "未配置" };

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2">
                <Tag color={summary?.source === "database" ? "green" : summary?.source === "environment" ? "blue" : "default"}>
                    配置来源：{sourceLabel[summary?.source || "none"]}
                </Tag>
                <Tag color={summary?.tokenConfigured ? "green" : "red"}>
                    {summary?.tokenConfigured ? "Token 已配置（加密存储）" : "Token 未配置"}
                </Tag>
            </div>

            <label className="flex flex-col gap-1.5">
                <span className="flex items-center gap-1.5 text-[13px] text-[var(--ink-1)]">
                    <Link2 className="size-3.5" /> 网关地址
                </span>
                <Input
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder="http://127.0.0.1:13002 或 jialing 的 new-api 地址"
                    disabled={loading}
                />
                <span className="text-[11px] text-[var(--ink-2)]">模型健康状态的数据来源，切换网关只改这里</span>
            </label>

            <label className="flex flex-col gap-1.5">
                <span className="flex items-center gap-1.5 text-[13px] text-[var(--ink-1)]">
                    <KeyRound className="size-3.5" /> 访问 Token
                </span>
                <Input.Password
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    placeholder={summary?.tokenConfigured ? "已配置，留空表示不修改" : "nap_ 开头的访问密钥"}
                    disabled={loading}
                    autoComplete="new-password"
                />
                <span className="text-[11px] text-[var(--ink-2)]">Token 会用 AES-256-GCM 加密后存库，不会明文回传；留空表示保持原值</span>
            </label>

            <div className="flex flex-wrap gap-2">
                <Button type="primary" icon={<Save className="size-4" />} loading={saving} onClick={save} disabled={loading}>
                    保存配置
                </Button>
                <Button icon={<CheckCircle2 className="size-4" />} loading={testing} onClick={test} disabled={loading || !summary?.tokenConfigured}>
                    测试连接
                </Button>
                <Button onClick={load} disabled={loading}>
                    刷新
                </Button>
            </div>
        </div>
    );
}
