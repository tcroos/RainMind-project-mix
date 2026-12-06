import { readJsonDataFile, writeJsonDataFile } from "@/lib/server/data-adapter";
import { decryptSecretValue, encryptSecretValue } from "@/lib/server/secret-crypto";

const NEWAPI_CONFIG_FILE = "newapi-config.json";

export type NewApiConfig = {
    baseUrl: string;
    token: string;
};

type StoredConfig = {
    baseUrl?: string;
    tokenCiphertext?: string;
};

const CACHE_MS = 5_000;
let cache: { value: NewApiConfig; expiresAt: number } | undefined;
let inflight: Promise<NewApiConfig> | undefined;

function normalize(input: unknown): StoredConfig {
    const source = input && typeof input === "object" && !Array.isArray(input) ? (input as StoredConfig) : {};
    return {
        baseUrl: typeof source.baseUrl === "string" ? source.baseUrl.trim().replace(/\/+$/, "") : "",
        tokenCiphertext: typeof source.tokenCiphertext === "string" ? source.tokenCiphertext : "",
    };
}

async function readStored(): Promise<StoredConfig> {
    return normalize(await readJsonDataFile<unknown>(NEWAPI_CONFIG_FILE, {}));
}

async function writeStored(value: StoredConfig): Promise<void> {
    await writeJsonDataFile(NEWAPI_CONFIG_FILE, value);
    cache = undefined;
    inflight = undefined;
}

/** 读取配置：数据库优先，未配置时回退环境变量。token 解密。 */
export async function getNewApiConfig(): Promise<NewApiConfig> {
    if (cache && Date.now() < cache.expiresAt) return cache.value;
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            const stored = await readStored();
            const token = stored.tokenCiphertext ? decryptSecretValue(stored.tokenCiphertext) : "";
            const value: NewApiConfig = {
                baseUrl: stored.baseUrl || (process.env.VOZEB_PRO_NEWAPI_BASE_URL || "").trim().replace(/\/+$/, ""),
                token: token || (process.env.VOZEB_PRO_NEWAPI_TOKEN || "").trim(),
            };
            cache = { value, expiresAt: Date.now() + CACHE_MS };
            return value;
        } finally {
            inflight = undefined;
        }
    })();
    return inflight;
}

/** 保存配置：token 加密存储。传空 token 表示清空。 */
export async function saveNewApiConfig(input: { baseUrl: string; token: string }): Promise<void> {
    const baseUrl = (input.baseUrl || "").trim().replace(/\/+$/, "");
    const existing = await readStored();
    const tokenCiphertext = input.token ? encryptSecretValue(input.token.trim()) : "";
    await writeStored({ baseUrl, tokenCiphertext: tokenCiphertext || (input.token ? existing.tokenCiphertext : "") });
}

/** 给前端展示的摘要：token 只显示是否已配置，不回传明文 */
export async function getNewApiConfigSummary(): Promise<{ baseUrl: string; tokenConfigured: boolean; source: "database" | "environment" | "none" }> {
    const stored = await readStored();
    const config = await getNewApiConfig();
    const source = stored.baseUrl || stored.tokenCiphertext ? "database" : config.baseUrl || config.token ? "environment" : "none";
    return { baseUrl: config.baseUrl, tokenConfigured: Boolean(config.token), source };
}
