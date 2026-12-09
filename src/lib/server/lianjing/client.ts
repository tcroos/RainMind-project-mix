import { signStudioTicket } from "@/lib/server/studio-ticket";

/**
 * 连镜引擎适配层：RainMind 服务端 → 连镜 /api/v1 的 HTTP 客户端。
 *
 * 鉴权桥：/create 场景不在 iframe 里，用户是 RainMind 会话；调连镜需要连镜 JWT。
 * 复用 M1 票据机制——服务端用 STUDIO_SSO_SECRET 签发 studio ticket，向连镜
 * sso-exchange 换取该用户的 token（15 分钟有效），按用户缓存到过期。
 *
 * 模型/渠道配置全部在连镜后台维护，RainMind 不存副本；本层只做"读取与转发"。
 */

const enabled = () => process.env.LIANJING_ENGINE_ENABLED === "true";
const apiBase = () => (process.env.LIANJING_API_BASE || "http://127.0.0.1:8080").replace(/\/+$/, "");
const ssoSecret = () => process.env.STUDIO_SSO_SECRET?.trim() || "";

/** 连镜会话（来自 sso-exchange 响应） */
type LianjingSession = { token: string; expire_at: number };

/** 用户 → 连镜 token 的进程内缓存 */
const tokenCache = new Map<string, { token: string; expireAt: number }>();

const TOKEN_LEEWAY_MS = 30_000; // 提前 30 秒视为过期，避免边界请求失败

function isCacheValid(entry: { token: string; expireAt: number } | undefined): entry is { token: string; expireAt: number } {
    return Boolean(entry && entry.expireAt > Date.now() + TOKEN_LEEWAY_MS);
}

/**
 * 为 RainMind 用户换取连镜 token。
 * 连镜侧按 external_user_id 复用既有 SSO 账号（换号天然隔离），票据 60 秒一次性。
 * 失败原因（未配置密钥/连镜不可达/交换拒绝）直接抛错，由调用方决定如何呈现。
 */
export async function getLianjingToken(userId: string, displayName: string): Promise<string> {
    const cached = tokenCache.get(userId);
    if (isCacheValid(cached)) return cached.token;

    const secret = ssoSecret();
    if (!secret || Buffer.byteLength(secret) < 32) throw new Error("连镜引擎未配置 STUDIO_SSO_SECRET");
    const ticket = signStudioTicket({ userId, displayName: (displayName || "").slice(0, 64) }, secret);

    const response = await fetch(`${apiBase()}/api/v1/auth/sso-exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket }),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`连镜 SSO 交换失败（HTTP ${response.status}）`);
    const payload = (await response.json()) as { code?: number; data?: LianjingSession } | null;
    const session = payload?.data;
    if (!session || typeof session.token !== "string" || !Number.isSafeInteger(session.expire_at)) {
        throw new Error("连镜 SSO 交换响应无效");
    }
    const entry = { token: session.token, expireAt: session.expire_at * 1000 };
    tokenCache.set(userId, entry);
    return entry.token;
}

/** 带连镜 token 的 JSON 请求；返回解析后的 data 或抛出带状态码的错误。 */
export async function lianjingFetch<T>(token: string, path: string, init?: { method?: string; body?: unknown; timeoutMs?: number; headers?: Record<string, string> }): Promise<T> {
    const response = await fetch(`${apiBase()}${path}`, {
        method: init?.method || "GET",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            ...(init?.headers || {}),
        },
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
        cache: "no-store",
        signal: AbortSignal.timeout(init?.timeoutMs ?? 30_000),
    });
    const payload = (await response.json().catch(() => null)) as { code?: number; msg?: string; data?: T } | null;
    if (!response.ok || !payload || typeof payload.code !== "number" || payload.code !== 0) {
        throw Object.assign(new Error(payload?.msg || `连镜接口失败（HTTP ${response.status}）`), { status: response.status, code: payload?.code });
    }
    return payload.data as T;
}

/** 连镜原始文件流（产物代理用）。失败返回 null 由调用方转 404。 */
export async function lianjingFetchFile(token: string, path: string): Promise<Response | null> {
    try {
        const response = await fetch(`${apiBase()}${path}`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: AbortSignal.timeout(30_000),
        });
        return response.ok ? response : null;
    } catch {
        return null;
    }
}

export function lianjingEngineEnabled(): boolean {
    return enabled();
}

export function invalidateLianjingToken(userId: string): void {
    tokenCache.delete(userId);
}

/** 连镜模型视图（GET /api/v1/models?kind=... 的元素），按需映射见 contract.ts。 */
export type LianjingModel = {
    key: string;
    label?: string;
    kind?: string;
    pricing?: Record<string, unknown>;
    capabilities?: Record<string, unknown>;
    [key: string]: unknown;
};

export async function listLianjingModels(token: string, kind?: string): Promise<LianjingModel[]> {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : "";
    return lianjingFetch<LianjingModel[]>(token, `/api/v1/models${query}`);
}
