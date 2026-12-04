/**
 * 复制 / 粘贴 / 创建副本时克隆节点用的纯函数。
 *
 * 克隆出来的节点是一个「新的、静止的」节点：不能继续挂在原节点的生成任务、轮询、Agent 运行、
 * 批量生成根/子节点或分层批次上，否则恢复任务的 effect 会让两个节点轮询同一个 task，
 * 批量子节点还会指回原来的 root。手动打组（groupId）在整组一起被克隆时映射成新组，否则去掉。
 */
import { nanoid } from "nanoid";

import type { CanvasConnection, CanvasNodeData, CanvasNodeMetadata, Position } from "../types";

export const CANVAS_CLONE_TITLE_SUFFIX = " 副本";

/** 克隆节点时必须清掉的任务 / 轮询 / Agent / 批量相关字段。 */
const CLONE_STRIPPED_METADATA_KEYS = [
    "task",
    "imageTask",
    "videoTask",
    "videoTaskRequest",
    "audioTask",
    "textTask",
    "uploadState",
    "errorDetails",
    "agentRunId",
    "agentTaskId",
    "agentGenerationTaskIds",
    "agentTaskStatus",
    "agentTaskDependencies",
    "agentTaskOutputNodeIds",
    "agentTaskAttempts",
    "agentTaskError",
    "imageLayerTaskId",
    "imageLayerBatch",
    "batchRootId",
    "batchChildIds",
    "primaryImageId",
    "groupId",
] as const satisfies ReadonlyArray<keyof CanvasNodeMetadata>;

export function sanitizeClonedNodeMetadata(metadata: CanvasNodeMetadata | undefined, groupId?: string): CanvasNodeMetadata | undefined {
    if (!metadata) return undefined;
    const next: CanvasNodeMetadata = structuredClone(metadata);
    for (const key of CLONE_STRIPPED_METADATA_KEYS) delete next[key];
    next.status = metadata.content ? "success" : "idle";
    if (metadata.isBatchRoot) next.isBatchRoot = false;
    if (metadata.imageBatchExpanded !== undefined) next.imageBatchExpanded = false;
    if (groupId) next.groupId = groupId;
    /* 不再属于任何组的副本不带旧组名（组名只对 groupId 有意义） */
    else delete next.groupName;
    return next;
}

export function cloneNodeTitle(title: string) {
    const base = title.replace(/ Copy$/, "");
    return base.endsWith(CANVAS_CLONE_TITLE_SUFFIX) ? base : `${base}${CANVAS_CLONE_TITLE_SUFFIX}`;
}

/**
 * 克隆一组节点：新 id、按 offset 平移、清理元数据、只保留两端都在这组里的连线（重映射到新 id）。
 * 同一 groupId 下被一起克隆的节点 ≥2 个时映射成同一个新组，只有 1 个则不再属于任何组。
 */
export function cloneCanvasNodes(
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    offset: Position,
    createId: (node: CanvasNodeData) => string = (node) => `${node.type}-${nanoid()}`,
    createConnectionId: () => string = () => `conn-${nanoid()}`,
    createGroupId: () => string = () => `group-${nanoid()}`,
) {
    const groupCounts = new Map<string, number>();
    nodes.forEach((node) => {
        const groupId = node.metadata?.groupId;
        if (groupId) groupCounts.set(groupId, (groupCounts.get(groupId) || 0) + 1);
    });
    const groupMap = new Map<string, string>();
    groupCounts.forEach((count, groupId) => {
        if (count >= 2) groupMap.set(groupId, createGroupId());
    });

    const idMap = new Map<string, string>();
    const clonedNodes = nodes.map((node): CanvasNodeData => {
        const id = createId(node);
        idMap.set(node.id, id);
        const groupId = node.metadata?.groupId ? groupMap.get(node.metadata.groupId) : undefined;
        return {
            ...node,
            id,
            title: cloneNodeTitle(node.title),
            position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
            metadata: sanitizeClonedNodeMetadata(node.metadata, groupId),
        };
    });

    const clonedConnections = connections.flatMap((connection): CanvasConnection[] => {
        const fromNodeId = idMap.get(connection.fromNodeId);
        const toNodeId = idMap.get(connection.toNodeId);
        if (!fromNodeId || !toNodeId) return [];
        return [{ ...connection, id: createConnectionId(), fromNodeId, toNodeId }];
    });

    return { nodes: clonedNodes, connections: clonedConnections, idMap };
}
