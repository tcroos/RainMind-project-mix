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

/** 画布/弹窗里的紧凑健康徽章：状态词+百分比 | 12根柱子 | 耗时 */
export function ModelHealthBadgeCompact({ data, compact = false }: { data?: ModelHealth; compact?: boolean }) {
    if (!data || !data.hourlyRates?.length) return null;
    const rate = data.successRate;
    const label = rate >= 95 ? "正常" : rate >= 85 ? "拥挤" : "异常";
    const toneFor = (r: number) => (r >= 95 ? "var(--status-success, #10b981)" : r >= 85 ? "var(--status-warning, #f59e0b)" : "var(--status-danger, #ef4444)");
    const color = toneFor(rate);
    const sec = data.avgLatencyMs > 0 ? `${(data.avgLatencyMs / 1000).toFixed(2)}s` : "—";
    const bars = compact ? 6 : 12;
    return (
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap" title={`${label} · 成功率 ${rate.toFixed(2)}% · 平均耗时 ${sec}`}>
            <span className="font-mono text-[10px] leading-none tabular-nums" style={{ color }}>{label} {rate.toFixed(2)}%</span>
            <span className="flex h-2.5 items-center gap-px" style={{ width: compact ? 18 : 36 }}>
                {data.hourlyRates.slice(0, bars).map((r, i) => (
                    <span key={i} className="h-full shrink-0 rounded-[1px]" style={{ width: compact ? 2 : 3, background: toneFor(r) }} />
                ))}
            </span>
            <span className="font-mono text-[10px] leading-none tabular-nums opacity-70">{sec}</span>
        </span>
    );
}
