import { CanvasNodeType, isCanvasImageNodeType, type CanvasNodeData } from "../types";
import type { CanvasAgentResultMedia } from "./canvas-agent-chat-ui";

/** Agent 结果节点 → 对话里的缩略图；只有已经有可显示地址的图片/视频节点才给（生成中/失败的不给，仍走定位按钮）。 */
export function canvasAgentResultMedia(node: CanvasNodeData | undefined): CanvasAgentResultMedia | undefined {
    if (!node) return undefined;
    const isVideo = node.type === CanvasNodeType.Video;
    if (!isVideo && !isCanvasImageNodeType(node.type)) return undefined;
    if (node.metadata?.status === "error" || node.metadata?.status === "loading") return undefined;
    const url = [node.metadata?.serverUrl, node.metadata?.remoteUrl, node.metadata?.content].find((value): value is string => typeof value === "string" && /^(https?:|\/|data:image\/|blob:)/.test(value.trim()));
    return url ? { url, type: isVideo ? "video" : "image", title: node.title } : undefined;
}
