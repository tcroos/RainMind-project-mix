import { isCanvasImageNodeType, type CanvasConnection, type CanvasNodeData } from "../types";
import { isAgentInternalNode } from "./canvas-auto-layout";

/**
 * 空节点「图生图」建议：决定点下去之后怎么拿到参考图。
 * - connected：目标节点已经连着一张有内容的图片，直接填提示词即可；
 * - single：画布上只有一张可用的图，直接连上；
 * - choose：有多张图，让用户在画布图片里挑（也可以上传新图）；
 * - upload：画布上还没有图，直接弹出上传。
 */
export type CanvasReferencePick = { kind: "connected" } | { kind: "single"; sourceId: string } | { kind: "choose"; sourceIds: string[] } | { kind: "upload" };

export const IMAGE_TO_IMAGE_SUGGESTION_PROMPT = "参考原图的人物与构图，转换为电影感色调，柔和的自然光，保留主体特征";

export function isUsableReferenceImage(node: CanvasNodeData) {
    if (!isCanvasImageNodeType(node.type) || !node.metadata?.content) return false;
    if (node.metadata.status === "loading" || node.metadata.status === "error" || node.metadata.uploadState) return false;
    /* 批量结果只给根节点（显示的是主图），展开的子节点不重复列 */
    if (node.metadata.batchRootId) return false;
    return !isAgentInternalNode(node);
}

export function resolveImageReferencePick(nodes: CanvasNodeData[], connections: CanvasConnection[], targetId: string): CanvasReferencePick {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const connected = connections.some((connection) => connection.toNodeId === targetId && Boolean(byId.get(connection.fromNodeId)?.metadata?.content) && isCanvasImageNodeType(byId.get(connection.fromNodeId)?.type));
    if (connected) return { kind: "connected" };
    const sourceIds = nodes.filter((node) => node.id !== targetId && isUsableReferenceImage(node)).map((node) => node.id);
    if (!sourceIds.length) return { kind: "upload" };
    if (sourceIds.length === 1) return { kind: "single", sourceId: sourceIds[0] };
    return { kind: "choose", sourceIds };
}

/** 上传的新参考图放在目标节点左侧（中心点），和「+ 引用该节点生成」的左→右阅读方向一致 */
export function referenceUploadAnchor(target: Pick<CanvasNodeData, "position" | "width" | "height">, gap = 80, referenceWidth = 280) {
    return { x: target.position.x - gap - referenceWidth / 2, y: target.position.y + target.height / 2 };
}
