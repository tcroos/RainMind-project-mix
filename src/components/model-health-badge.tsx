"use client";

import { useEffect, useState } from "react";

export type ModelHealth = { successRate: number; avgLatencyMs: number; hourlyRates: number[] };
export type ModelHealthMap = Record<string, ModelHealth>;

/** 模型健康数据 hook：拉 new-api 的性能指标，按模型 id 索引 */
export function useModelHealth(): ModelHealthMap {
    const [health, setHealth] = useState<ModelHealthMap>({});
    useEffect(() => {
        let active = true;
        fetch("/api/models/health")
            .then((res) => (res.ok ? res.json() : null))
            .then((payload) => { if (active && payload?.data?.health) setHealth(payload.data.health as ModelHealthMap); })
            .catch(() => {});
        return () => { active = false; };
    }, []);
    return health;
}

/** 画布状态徽章：底色 + 圆点 + 状态词 | 耗时；成功率与趋势放悬停提示 */
export function ModelHealthBadgeCompact({ data, compact = false }: { data?: ModelHealth; compact?: boolean }) {
    if (!data || !data.hourlyRates?.length) return null;
    const rate = data.successRate;
    const label = rate >= 95 ? "正常" : rate >= 85 ? "拥挤" : "异常";
    const surfaceFor = (r: number) => (r >= 95 ? "var(--status-success-surface, rgba(16,185,129,0.12))" : r >= 85 ? "var(--status-warning-surface, rgba(245,158,11,0.12))" : "var(--status-danger-surface, rgba(239,68,68,0.12))");
    const colorFor = (r: number) => (r >= 95 ? "var(--status-success, #10b981)" : r >= 85 ? "var(--status-warning, #f59e0b)" : "var(--status-danger, #ef4444)");
    const sec = data.avgLatencyMs > 0 ? `${(data.avgLatencyMs / 1000).toFixed(2)}s` : "—";
    const hoverText = `成功率 ${rate.toFixed(2)}% · 平均耗时 ${sec} · 近24小时趋势 ${data.hourlyRates.map((r) => (r >= 95 ? "●" : r >= 85 ? "◐" : "○")).join("")}`;
    return (
        <span
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[5px] px-1.5 py-0.5"
            style={{ background: surfaceFor(rate) }}
            title={hoverText}
        >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: colorFor(rate) }} />
            <span className="text-[10px] leading-none" style={{ color: colorFor(rate) }}>{label}</span>
            <span className="h-2.5 w-px shrink-0 opacity-30" style={{ background: colorFor(rate) }} />
            <span className="font-mono text-[10px] leading-none tabular-nums opacity-80">{sec}</span>
        </span>
    );
}
