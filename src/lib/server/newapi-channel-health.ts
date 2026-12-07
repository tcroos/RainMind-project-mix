/**
 * New-API 模型性能数据透传（不做任何健康判定，只同步人家算好的结果）。
 *
 * 数据源：GET /api/perf-metrics/summary?hours=24
 * 返回的每个模型：success_rate / avg_latency_ms / avg_tps / recent_success_series。
 * 本模块只做：拉取 + 缓存 + 按模型名建索引 + 把稀疏的小时序列补成 24 根柱子。
 *
 * 环境变量（不进代码库，写在 .env.local）：
 *   VOZEB_PRO_NEWAPI_BASE_URL  例 http://127.0.0.1:13002
 *   VOZEB_PRO_NEWAPI_TOKEN     例 nap_xxx
 */

import { getNewApiConfig } from "@/lib/server/newapi-config-store";
import { postgresQuery } from "@/lib/server/database";

export type ModelHealth = {
    successRate: number;             // new-api 算好的 24h 成功率 0-100
    avgLatencyMs: number;            // new-api 算好的平均延迟 ms
    hourlyRates: number[];           // 24 根柱子：按小时的成功率
};

export type ModelHealthMap = Record<string, ModelHealth>;

type PerfModel = {
    model_name: string;
    success_rate?: number;
    avg_latency_ms?: number;
    recent_success_series?: Array<{ ts: number; success_rate: number }>;
};

const CACHE_TTL_MS = 60 * 1000; // 1分钟，新模型数据更快出现
const HOURS = 24;

let cache: { at: number; data: ModelHealthMap } | null = null;
let inflight: Promise<ModelHealthMap> | null = null;

async function config() {
    return getNewApiConfig();
}

export async function isNewApiHealthConfigured() {
    const { baseUrl, token } = await config();
    return Boolean(baseUrl && token);
}

/** 把稀疏的 {ts, success_rate} 补成 24 小时序列；无数据的小时用整体成功率填充 */
function toHourlyRates(series: Array<{ ts: number; success_rate: number }> | undefined, overall: number): number[] {
    const byHour = new Map<number, number>();
    for (const point of series || []) {
        const hour = Math.floor(Number(point.ts) / 3600);
        byHour.set(hour, Number(point.success_rate));
    }
    const nowHour = Math.floor(Date.now() / 1000 / 3600);
    const hourly: number[] = [];
    for (let i = HOURS - 1; i >= 0; i -= 1) {
        const hour = nowHour - i;
        hourly.push(byHour.get(hour) ?? overall);
    }
    // 12 根柱子：每 2 小时合并成 1 根（取两小时平均，1 根 = new-api 的 2 根）
    const bars: number[] = [];
    for (let i = 0; i < hourly.length; i += 2) {
        bars.push(Math.round((hourly[i] + hourly[i + 1]) / 2));
    }
    return bars;
}

/** 从 rainmind 自己的 generation_tasks 统计视频任务健康（siyu 的 perf-metrics 只采集同步请求，不含异步视频任务）。 */
async function getVideoModelHealth(): Promise<ModelHealthMap> {
    try {
        const result = await postgresQuery<{ model: string; ok: string; bad: string; avgms: string | null }>(
            `SELECT payload->'config'->>'model' AS model,
                    count(*) FILTER (WHERE status='success') AS ok,
                    count(*) FILTER (WHERE status='error') AS bad,
                    round(avg(extract(epoch FROM (updated_at - submitted_at))*1000)) AS avgms
             FROM vozeb_pro_generation_tasks
             WHERE task_type='video' AND submitted_at IS NOT NULL AND submitted_at > now() - interval '24 hours'
               AND payload->'config'->>'model' IS NOT NULL
             GROUP BY payload->'config'->>'model'`,
        );
        const map: ModelHealthMap = {};
        for (const row of result.rows) {
            const name = (row.model || '').trim().toLowerCase();
            if (!name) continue;
            const ok = Number(row.ok) || 0;
            const bad = Number(row.bad) || 0;
            const total = ok + bad;
            if (!total) continue;
            const rate = (ok / total) * 100;
            map[name] = {
                successRate: rate,
                avgLatencyMs: Number(row.avgms) || 0,
                hourlyRates: Array.from({ length: 12 }, () => rate),
            };
        }
        return map;
    } catch {
        return {};
    }
}

/** 拉取性能数据，按模型名索引。失败时沿用旧缓存；不抛错、不影响主流程。 */
export async function getNewApiModelHealth(): Promise<ModelHealthMap> {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
    if (inflight) return inflight;

    inflight = (async () => {
        try {
            const { baseUrl, token } = await config();
            if (!baseUrl || !token) {
                cache = { at: Date.now(), data: {} };
                return cache.data;
            }
            const response = await fetch(`${baseUrl}/api/perf-metrics/summary?hours=${HOURS}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(8000),
                cache: "no-store",
            });
            if (!response.ok) throw new Error(`new-api HTTP ${response.status}`);
            const payload = (await response.json()) as { data?: { models?: PerfModel[] } };
            const models = payload?.data?.models || [];

            const map: ModelHealthMap = {};
            for (const item of models) {
                const name = (item.model_name || "").trim().toLowerCase();
                if (!name) continue;
                const rate = Number(item.success_rate) || 0;
                map[name] = {
                    successRate: rate,
                    avgLatencyMs: Number(item.avg_latency_ms) || 0,
                    hourlyRates: toHourlyRates(item.recent_success_series, rate),
                };
            }
            // 合并视频任务健康（异步任务不在 siyu perf-metrics 里）
            const videoMap = await getVideoModelHealth();
            for (const [name, health] of Object.entries(videoMap)) {
                map[name] = health;
            }
            cache = { at: Date.now(), data: map };
            return map;
        } catch {
            if (cache) return cache.data;
            cache = { at: Date.now(), data: {} };
            return cache.data;
        } finally {
            inflight = null;
        }
    })();

    return inflight;
}

export function clearNewApiHealthCache() {
    cache = null;
}
