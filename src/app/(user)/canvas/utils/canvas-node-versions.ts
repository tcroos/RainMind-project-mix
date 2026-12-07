/**
 * 节点版本：Agent 重画（或重新生成）已有节点时原位替换内容，旧内容留在 metadata.versions 里，用户可以在节点上切回。
 *
 * versions 保存全部版本（含当前），versionIndex 指向当前展示的那一版。第一次替换时把替换前的内容补成第 1 版。
 * 只记录媒体相关字段（地址、存储键、尺寸、时长、提示词、模型）；切换版本时把这些字段整体换到节点上。
 */
import type { CanvasNodeData, CanvasNodeMetadata } from "../types";

export const CANVAS_NODE_VERSION_LIMIT = 12;

export type CanvasNodeVersion = {
    content: string;
    storageKey?: string;
    serverUrl?: string;
    remoteUrl?: string;
    mimeType?: string;
    naturalWidth?: number;
    naturalHeight?: number;
    durationMs?: number;
    bytes?: number;
    prompt?: string;
    model?: string;
    agentRunId?: string;
    createdAt: number;
};

const VERSION_FIELDS = ["content", "storageKey", "serverUrl", "remoteUrl", "mimeType", "naturalWidth", "naturalHeight", "durationMs", "bytes", "prompt", "model", "agentRunId"] as const;

export function canvasNodeVersionFromMetadata(metadata: CanvasNodeMetadata | undefined, createdAt = Date.now()): CanvasNodeVersion | undefined {
    const content = typeof metadata?.content === "string" ? metadata.content.trim() : "";
    if (!content) return undefined;
    const version: CanvasNodeVersion = { content, createdAt };
    for (const field of VERSION_FIELDS) {
        if (field === "content") continue;
        const value = metadata?.[field];
        if (value !== undefined && value !== null && value !== "") (version as Record<string, unknown>)[field] = value;
    }
    return version;
}

/**
 * 计算替换后的版本列表：当前内容（若还不在列表里）补进去，新内容追加为最新一版并设为当前。
 * 新内容与当前一致（重放同一事件）时返回 undefined，调用方不改版本。
 */
export function archiveCanvasNodeVersion(current: CanvasNodeMetadata | undefined, incoming: CanvasNodeMetadata | undefined, now = Date.now()): Pick<CanvasNodeMetadata, "versions" | "versionIndex"> | undefined {
    const next = canvasNodeVersionFromMetadata({ ...current, ...incoming }, now);
    if (!next) return undefined;
    const existing = Array.isArray(current?.versions) ? current!.versions.filter((item) => item && typeof item.content === "string" && item.content) : [];
    if (existing.some((item) => item.content === next.content)) {
        const index = existing.findIndex((item) => item.content === next.content);
        return { versions: existing, versionIndex: index };
    }
    const previous = canvasNodeVersionFromMetadata(current, now - 1);
    const seeded = previous && !existing.some((item) => item.content === previous.content) ? [...existing, previous] : existing;
    const versions = [...seeded, next].slice(-CANVAS_NODE_VERSION_LIMIT);
    return { versions, versionIndex: versions.length - 1 };
}

/** 重画开始：当前内容还不在版本列表里时补成一版（不切换当前版本）；没有内容或已记录时返回 undefined。 */
export function seedCanvasNodeVersion(current: CanvasNodeMetadata | undefined, now = Date.now()): Pick<CanvasNodeMetadata, "versions" | "versionIndex"> | undefined {
    const version = canvasNodeVersionFromMetadata(current, now);
    if (!version) return undefined;
    const existing = Array.isArray(current?.versions) ? current!.versions.filter((item) => item && typeof item.content === "string" && item.content) : [];
    const found = existing.findIndex((item) => item.content === version.content);
    if (found >= 0) return found === current?.versionIndex ? undefined : { versions: existing, versionIndex: found };
    const versions = [...existing, version].slice(-CANVAS_NODE_VERSION_LIMIT);
    return { versions, versionIndex: versions.length - 1 };
}

/** 切到第 index 版：把该版本的媒体字段换到节点上；越界或无版本时原样返回。 */
export function switchCanvasNodeVersion(node: CanvasNodeData, index: number): CanvasNodeData {
    const versions = node.metadata?.versions || [];
    const version = versions[index];
    if (!version || index === node.metadata?.versionIndex) return node;
    const metadata: CanvasNodeMetadata = { ...node.metadata, versionIndex: index, status: "success", errorDetails: "" };
    for (const field of VERSION_FIELDS) (metadata as Record<string, unknown>)[field] = version[field];
    return { ...node, metadata };
}

export function canvasNodeVersionCount(node: Pick<CanvasNodeData, "metadata"> | undefined) {
    return node?.metadata?.versions?.length || 0;
}

export function canvasNodeCurrentVersionIndex(node: Pick<CanvasNodeData, "metadata"> | undefined) {
    const count = canvasNodeVersionCount(node);
    if (!count) return -1;
    const index = Number(node?.metadata?.versionIndex);
    return Number.isInteger(index) && index >= 0 && index < count ? index : count - 1;
}
