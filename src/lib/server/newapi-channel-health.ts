/**
 * New-API 模型性能指标数据源（每个模型自己的真实状态）。
 *
 * 数据源：GET /api/perf-metrics/summary?hours=24
 * 返回按 model_name 聚合的 success_rate / avg_latency_ms / avg_tps / recent_success_series。
 * 这才是「具体模型的状态 + 健康率 + 耗时」，不是渠道级探测结果。
 *
 * 环境变量（不进代码库，写在 .env.local）：
 *   VOZEB_PRO_NEWAPI_BASE_URL  例 http://127.0.0.1:13002
 *   VOZEB_PRO_NEWAPI_TOKEN     例 nap_xxx
 */

export type ModelHealth = {
    status: "healthy" | "degraded" | "down" | "unknown";
    successRate: number | null;      // 0-100
    avgLatencyMs: number | null;
    avgTps: number | null;
    sampleCount: number;
};

export type ModelHealthMap = Record<string, ModelHealth>;

type PerfModel = {
    model_name: string;
    success_rate?: number;
    avg_latency_ms?: number;
    avg_tps?: number;
    recent_success_series?: Array<{ ts: number; success_rate: number }>;
};

const CACHE_TTL_MS = 5 * 60 * 1000;
const SLOW_THRESHOLD_MS = 30000; // 图片/视频模型慢，30s 以上算偏慢

let cache: { at: number; data: ModelHealthMap } | null = null;
let inflight: Promise<ModelHealthMap> | null = null;

function config() {
    const baseUrl = (process.env.VOZEB_PRO_NEWAPI_BASE_URL || "").trim().replace(/\/+$/, "");
    const token = (process.env.VOZEB_PRO_NEWAPI_TOKEN || "").trim();
    return { baseUrl, token };
}

export function isNewApiHealthConfigured() {
    const { baseUrl, token } = config();
    return Boolean(baseUrl && token);
}

function statusOf(rate: number, latency: number): ModelHealth["status"] {
    if (rate < 50) return "down";
    if (rate < 95 || latency > SLOW_THRESHOLD_MS) return "degraded";
    return "healthy";
}

/** 拉取每个模型的性能指标，按模型名索引 */
export async function getNewApiModelHealth(): Promise<ModelHealthMap> {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
    if (inflight) return inflight;

    inflight = (async () => {
        try {
            const { baseUrl, token } = config();
            if (!baseUrl || !token) {
                cache = { at: Date.now(), data: {} };
                return cache.data;
            }
            const response = await fetch(`${baseUrl}/api/perf-metrics/summary?hours=24`, {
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
                const latency = Number(item.avg_latency_ms) || 0;
                const series = item.recent_success_series || [];
                map[name] = {
                    status: statusOf(rate, latency),
                    successRate: rate,
                    avgLatencyMs: latency || null,
                    avgTps: Number(item.avg_tps) || null,
                    sampleCount: series.length,
                };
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
