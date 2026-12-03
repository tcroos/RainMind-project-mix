import type { CanvasNodeData } from "../types";
import { canvasNodesBounds, type CanvasBounds } from "./canvas-spatial-index";

/** 组框相对成员外接矩形的世界坐标边距（与 canvas-surface 画组框用的同一组值） */
export const GROUP_FRAME_PADDING_X = 18;
export const GROUP_FRAME_PADDING_Y = 22;
export const GROUP_NAME_MAX_LENGTH = 40;

/**
 * 手动打组的纯函数集合。
 *
 * 同组节点共用一个 metadata.groupId：选中其中一个即选中整组、拖动其中一个即整组移动。
 * 它与批量生成产生的 batchChildIds 是两套机制，互不干扰。
 */

/** 取选中节点的共同 groupId；仅当所有节点都存在且属于同一个非空组时返回，否则返回 null。 */
export function commonGroupId(nodes: CanvasNodeData[], ids: Iterable<string>): string | null {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    let shared: string | null = null;
    let count = 0;
    for (const id of ids) {
        const groupId = byId.get(id)?.metadata?.groupId;
        if (!groupId) return null;
        if (count === 0) shared = groupId;
        else if (shared !== groupId) return null;
        count += 1;
    }
    return count > 0 ? shared : null;
}

/**
 * 组的显示名：用户改过名（成员上的 metadata.groupName）就用它；
 * 否则按节点里首次出现的顺序编号「组 1」「组 2」…（编号只数未命名的组，命名的组不占号）。
 */
export function buildGroupLabels(nodes: CanvasNodeData[]): Map<string, string> {
    const labels = new Map<string, string>();
    const named = new Map<string, string>();
    for (const node of nodes) {
        const groupId = node.metadata?.groupId;
        const groupName = node.metadata?.groupName?.trim();
        if (groupId && groupName && !named.has(groupId)) named.set(groupId, groupName);
    }
    let unnamed = 0;
    for (const node of nodes) {
        const groupId = node.metadata?.groupId;
        if (!groupId || labels.has(groupId)) continue;
        const name = named.get(groupId);
        labels.set(groupId, name || `组 ${++unnamed}`);
    }
    return labels;
}

/** 组改名：写到该组所有成员的 metadata.groupName；空名 = 恢复默认「组 N」。名字没变时原样返回同一引用 */
export function renameNodeGroup(nodes: CanvasNodeData[], groupId: string, input: string): CanvasNodeData[] {
    const value = Array.from(input.replace(/\s+/g, " ").trim()).slice(0, GROUP_NAME_MAX_LENGTH).join("");
    let changed = false;
    const next = nodes.map((node) => {
        if (node.metadata?.groupId !== groupId) return node;
        if ((node.metadata.groupName || "") === value) return node;
        changed = true;
        const metadata = { ...node.metadata };
        if (value) metadata.groupName = value;
        else delete metadata.groupName;
        return { ...node, metadata };
    });
    return changed ? next : nodes;
}

/** 组框的世界坐标范围：成员外接矩形 + 固定边距 */
export function groupFrameBounds(members: readonly CanvasNodeData[]): CanvasBounds {
    return canvasNodesBounds(members, GROUP_FRAME_PADDING_X, GROUP_FRAME_PADDING_Y);
}

const FRAME_CLEARANCE = 24;

function overlaps(bounds: CanvasBounds, node: CanvasNodeData) {
    return node.position.x < bounds.right && node.position.x + node.width > bounds.left && node.position.y < bounds.bottom && node.position.y + node.height > bounds.top;
}

/**
 * 组框只框成员（第六批 D4）：打组时，凡是和新组框有重叠的非成员节点，
 * 沿「挪动距离最短」的方向推到组框外（再留 24px 间隙），返回位置更新。
 * 其它组的成员按整组一起推，不把别的组拆开。
 */
export function clearNonMembersFromGroupFrame(nodes: CanvasNodeData[], memberIds: Iterable<string>): Array<{ id: string; position: { x: number; y: number } }> {
    const members = new Set(memberIds);
    const memberNodes = nodes.filter((node) => members.has(node.id));
    if (memberNodes.length < 2) return [];
    const frame = groupFrameBounds(memberNodes);
    /* 按「搬运单位」聚合：没有组的节点各自一份，同一别组的成员合成一份 */
    const units = new Map<string, CanvasNodeData[]>();
    for (const node of nodes) {
        if (members.has(node.id)) continue;
        const key = node.metadata?.groupId ? `g:${node.metadata.groupId}` : `n:${node.id}`;
        const list = units.get(key);
        if (list) list.push(node);
        else units.set(key, [node]);
    }
    const updates: Array<{ id: string; position: { x: number; y: number } }> = [];
    units.forEach((unitNodes) => {
        if (!unitNodes.some((node) => overlaps(frame, node))) return;
        const box = canvasNodesBounds(unitNodes, 0, 0);
        const moves = [
            { dx: frame.right + FRAME_CLEARANCE - box.left, dy: 0 },
            { dx: frame.left - FRAME_CLEARANCE - box.right, dy: 0 },
            { dx: 0, dy: frame.bottom + FRAME_CLEARANCE - box.top },
            { dx: 0, dy: frame.top - FRAME_CLEARANCE - box.bottom },
        ];
        const best = moves.reduce((a, b) => (Math.abs(a.dx) + Math.abs(a.dy) <= Math.abs(b.dx) + Math.abs(b.dy) ? a : b));
        for (const node of unitNodes) updates.push({ id: node.id, position: { x: node.position.x + best.dx, y: node.position.y + best.dy } });
    });
    return updates;
}

/** 取某个组的全部成员 id（保持 nodes 中的顺序）。 */
export function groupMemberIds(nodes: CanvasNodeData[], groupId: string): string[] {
    return nodes.filter((node) => node.metadata?.groupId === groupId).map((node) => node.id);
}

/** 选中集扩展：把选中节点所在组的其它成员一并纳入选中。 */
export function expandGroupSelection(nodes: CanvasNodeData[], ids: Iterable<string>): Set<string> {
    const result = new Set(ids);
    const groups = new Set<string>();
    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const id of result) {
        const groupId = byId.get(id)?.metadata?.groupId;
        if (groupId) groups.add(groupId);
    }
    if (!groups.size) return result;
    for (const node of nodes) {
        if (node.metadata?.groupId && groups.has(node.metadata.groupId)) result.add(node.id);
    }
    return result;
}

/**
 * 清理成员不足两个的组：把节点拽去别的组、或只解组了半组时，
 * 剩下的单个节点不该继续带着一个看不见却仍会联动的 groupId。
 */
function pruneSingletonGroups(nodes: CanvasNodeData[]): CanvasNodeData[] {
    const counts = new Map<string, number>();
    for (const node of nodes) {
        const groupId = node.metadata?.groupId;
        if (groupId) counts.set(groupId, (counts.get(groupId) || 0) + 1);
    }
    if ([...counts.values()].every((count) => count >= 2)) return nodes;
    return nodes.map((node) => {
        const groupId = node.metadata?.groupId;
        if (!groupId || (counts.get(groupId) || 0) >= 2) return node;
        const metadata = { ...node.metadata };
        delete metadata.groupId;
        delete metadata.groupName;
        return { ...node, metadata };
    });
}

/**
 * 生成打组 / 解组后的节点数组。
 * groupId 传字符串表示打组（写入所有选中节点），传 null 表示解组（仅清除选中节点的 groupId）。
 */
export function applyNodeGroup(nodes: CanvasNodeData[], ids: Iterable<string>, groupId: string | null): CanvasNodeData[] {
    const targets = new Set(ids);
    const next = nodes.map((node) => {
        if (!targets.has(node.id)) return node;
        const metadata = { ...node.metadata };
        /* 组名跟着组走：解组或换进新组都不带旧组名 */
        if (metadata.groupId !== groupId) delete metadata.groupName;
        if (groupId === null) delete metadata.groupId;
        else metadata.groupId = groupId;
        return { ...node, metadata };
    });
    return pruneSingletonGroups(next);
}
