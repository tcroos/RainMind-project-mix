import { appStorageKey } from "@/lib/storage-keys";

/**
 * 首页「Agent 画布」：先新建一块画布，把用户的需求（和选中的 Skill）存进 sessionStorage，
 * 画布页打开后读出来、展开 Agent 面板并自动发送一次，然后删掉这条记录。
 */
export type CanvasAgentSeedImage = { url: string; title?: string; width?: number; height?: number; storageKey?: string; mimeType?: string };
/** images：首页上传/选中的参考图。画布打开后先落成图片节点并选中，Agent 这一轮就以它们为参考（以前直接丢了）。 */
export type CanvasAgentSeed = { prompt: string; skillId?: string; images?: CanvasAgentSeedImage[]; /** 首页选的规划（对话）模型：画布这一轮沿用；不填用后台默认文本模型。 */ plannerModelId?: string };

const MAX_SEED_IMAGES = 8;

/** 只保留可长期访问的服务端地址：blob:/data: 跨页面失效，也不能塞进 sessionStorage。 */
function seedImages(value: unknown): CanvasAgentSeedImage[] {
    if (!Array.isArray(value)) return [];
    return value
        .flatMap((item) => {
            const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
            const url = typeof record.url === "string" ? record.url.trim() : "";
            if (!url || url.startsWith("blob:") || url.startsWith("data:")) return [];
            const number = (field: unknown) => (typeof field === "number" && Number.isFinite(field) && field > 0 ? field : undefined);
            return [
                {
                    url,
                    ...(typeof record.title === "string" && record.title.trim() ? { title: record.title.trim().slice(0, 80) } : {}),
                    ...(number(record.width) ? { width: number(record.width) } : {}),
                    ...(number(record.height) ? { height: number(record.height) } : {}),
                    ...(typeof record.storageKey === "string" && record.storageKey ? { storageKey: record.storageKey } : {}),
                    ...(typeof record.mimeType === "string" && record.mimeType ? { mimeType: record.mimeType } : {}),
                },
            ];
        })
        .slice(0, MAX_SEED_IMAGES);
}

export function canvasAgentSeedKey(projectId: string) {
    return `${appStorageKey("canvas_agent_seed")}:${projectId}`;
}

export function writeCanvasAgentSeed(projectId: string, seed: CanvasAgentSeed) {
    try {
        const images = seedImages(seed.images);
        window.sessionStorage.setItem(
            canvasAgentSeedKey(projectId),
            JSON.stringify({ prompt: seed.prompt, ...(seed.skillId ? { skillId: seed.skillId } : {}), ...(seed.plannerModelId?.trim() ? { plannerModelId: seed.plannerModelId.trim() } : {}), ...(images.length ? { images } : {}) }),
        );
    } catch {
        /* 无痕模式写不进 sessionStorage：画布照常打开，只是不自动发送 */
    }
}

export function takeCanvasAgentSeed(projectId: string): CanvasAgentSeed | null {
    try {
        const key = canvasAgentSeedKey(projectId);
        const raw = window.sessionStorage.getItem(key);
        if (!raw) return null;
        window.sessionStorage.removeItem(key);
        const parsed = raw.startsWith("{") ? (JSON.parse(raw) as CanvasAgentSeed) : { prompt: raw };
        const images = seedImages(parsed.images);
        return parsed.prompt?.trim()
            ? { prompt: parsed.prompt.trim(), skillId: parsed.skillId || undefined, ...(typeof parsed.plannerModelId === "string" && parsed.plannerModelId.trim() ? { plannerModelId: parsed.plannerModelId.trim() } : {}), ...(images.length ? { images } : {}) }
            : null;
    } catch {
        return null;
    }
}
