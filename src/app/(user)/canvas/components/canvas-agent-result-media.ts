import { CanvasNodeType, isCanvasImageNodeType, type CanvasNodeData } from "../types";
import type { CanvasAgentResultCard, CanvasAgentResultMedia } from "./canvas-agent-chat-ui";

/** Agent 结果节点 → 对话里的缩略图；只有已经有可显示地址的图片/视频节点才给（生成中/失败的不给，仍走定位按钮）。 */
export function canvasAgentResultMedia(node: CanvasNodeData | undefined): CanvasAgentResultMedia | undefined {
    if (!node) return undefined;
    const isVideo = node.type === CanvasNodeType.Video;
    if (!isVideo && !isCanvasImageNodeType(node.type)) return undefined;
    if (node.metadata?.status === "error" || node.metadata?.status === "loading") return undefined;
    const url = [node.metadata?.serverUrl, node.metadata?.remoteUrl, node.metadata?.content].find((value): value is string => typeof value === "string" && /^(https?:|\/|data:image\/|blob:)/.test(value.trim()));
    return url ? { url, type: isVideo ? "video" : "image", title: node.title } : undefined;
}

/** Agent 结果节点 → 对话里的结果卡：图片/视频/音频/文本都给，生成中、失败也给（卡片上显示状态）；节点不在画布上时不给。 */
export function canvasAgentResultCard(node: CanvasNodeData | undefined): CanvasAgentResultCard | undefined {
    if (!node) return undefined;
    const status = node.metadata?.status === "error" ? "error" : node.metadata?.status === "loading" ? "loading" : "ready";
    if (node.type === CanvasNodeType.Text) {
        const content = typeof node.metadata?.content === "string" ? node.metadata.content.trim() : "";
        return { nodeId: node.id, kind: "text", title: node.title, content, status: content ? "ready" : status };
    }
    if (node.type === CanvasNodeType.Audio) {
        const url = [node.metadata?.serverUrl, node.metadata?.remoteUrl, node.metadata?.content].find((value): value is string => typeof value === "string" && /^(https?:|\/|blob:)/.test(value.trim()));
        return { nodeId: node.id, kind: "audio", title: node.title, url, status: url ? status : status === "ready" ? "loading" : status };
    }
    const isVideo = node.type === CanvasNodeType.Video;
    if (!isVideo && !isCanvasImageNodeType(node.type)) return undefined;
    const media = canvasAgentResultMedia(node);
    return { nodeId: node.id, kind: isVideo ? "video" : "image", title: node.title, url: media?.url, status: media ? "ready" : status === "ready" ? "loading" : status };
}
