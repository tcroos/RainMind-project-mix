/**
 * New-API 渠道健康数据源。
 *
 * 设计：jialing/siyu 的 new-api 是唯一网关，渠道状态与响应时间是现成的健康真相。
 * 本模块只做「拉取 + 缓存 + 按上游模型名建索引」，不做探测、不改渠道状态。
 * 环境变量（不进代码库，写在 .env.local）：
 *   VOZEB_PRO_NEWAPI_BASE_URL  例 http://127.0.0.1:13002
 *   VOZEB_PRO_NEWAPI_TOKEN     例 nap_xxx
 */

export type ModelHealth = {
    status: "healthy" | "degraded" | "down" | "unknown";
    responseTimeMs: number | null;
    testedAt: number | null;
    channelName?: string;
};

export type ModelHealthMap = Record<string, ModelHealth>;

type NewApiChannel = {
    id: number;
    name: string;
    status: number;
    response_time?: number;
    test_time?: number;
    models?: string;
};

const CACHE_TTL_MS = 5 * 60 * 1000;
const SLOW_THRESHOLD_MS = 3000; // 超过 3s 标记为变慢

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

function statusOf(channel: NewApiChannel): ModelHealth["status"] {
    if (channel.status === 2) return "down";
    if (!channel.test_time) return "unknown";
    const ms = Number(channel.response_time) || 0;
    if (ms > SLOW_THRESHOLD_MS) return "degraded";
    return "healthy";
}

function parseModels(value: string | undefined): string[] {
    if (!value) return [];
    return value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
}

/** 拉取并聚合渠道健康数据，按上游模型名索引。失败时返回空 map（前端显示 unknown），不影响主流程。 */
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
            const response = await fetch(`${baseUrl}/api/channel/?page=1&per_page=200`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(8000),
                cache: "no-store",
            });
            if (!response.ok) throw new Error(`new-api HTTP ${response.status}`);
            const payload = (await response.json()) as { data?: { items?: NewApiChannel[] } };
            const channels = payload?.data?.items || [];

            const map: ModelHealthMap = {};
            for (const channel of channels) {
                if (channel.status === 2 || !channel.test_time) continue;
                const health: ModelHealth = {
                    status: statusOf(channel),
                    responseTimeMs: Number(channel.response_time) || null,
                    testedAt: Number(channel.test_time) || null,
                    channelName: channel.name,
                };
                for (const model of parseModels(channel.models)) {
                    // 同名模型出现在多个渠道时，取更差的那个，避免乐观误判
                    const current = map[model];
                    if (!current || rank(health.status) > rank(current.status)) map[model] = health;
                }
            }
            cache = { at: Date.now(), data: map };
            return map;
        } catch {
            // 网关不可达时沿用旧缓存（即使过期），总比全部 unknown 好
            if (cache) return cache.data;
            cache = { at: Date.now(), data: {} };
            return cache.data;
        } finally {
            inflight = null;
        }
    })();

    return inflight;
}

function rank(status: ModelHealth["status"]) {
    return { unknown: 0, healthy: 1, degraded: 2, down: 3 }[status];
}

/** 强制刷新（管理后台手动点"立即检测"时用） */
export function clearNewApiHealthCache() {
    cache = null;
}
