/**
 * 画布 Agent「本次改动」日志与一键撤销。
 *
 * 每个 Agent run 对画布做的改动（新建 / 更新 / 删除节点、新建 / 删除连线、整理排版改坐标、重画后替换内容）都记成一份日志：
 * 节点按 id 记「本 run 第一次碰它之前」的样子（before，null = 本 run 新建）与「本 run 最后一次改完」的样子（after，null = 本 run 删掉）。
 * 浏览器应用 ops 时记一份（applyAgentOps 前后对比），服务端写回（关页后补写结果节点）时也记一份，两份按节点合并。
 *
 * 撤销只回退这一份日志：对每个节点先看用户之后有没有改过它（标题、位置、内容 / 提示词、分组与 after 不一致即视为改过），
 * 改过就跳过并列进冲突，没改过才恢复 before（新建的删掉、删掉的放回、改过的恢复原样）。连线同理：只删本 run 新建、且两端仍在的连线。
 *
 * 纯函数，浏览器与服务端共用；不依赖 React / 数据库。
 */
import type { CanvasConnection, CanvasNodeData } from "@/app/(user)/canvas/types";

export type CanvasAgentJournalNodeEntry = { id: string; before: CanvasNodeData | null; after: CanvasNodeData | null };
export type CanvasAgentRunJournal = {
    runId: string;
    nodes: CanvasAgentJournalNodeEntry[];
    /** 本 run 新建的连线 */
    connectionsAdded: CanvasConnection[];
    /** 本 run 删掉的连线（撤销时放回） */
    connectionsRemoved: CanvasConnection[];
    updatedAt: number;
};
export type CanvasAgentUndoConflict = { id: string; title: string; reason: "user_edited" | "user_deleted" | "occupied" };
export type CanvasAgentUndoResult = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 实际回退的节点 id */
    revertedNodeIds: string[];
    removedNodeIds: string[];
    restoredNodeIds: string[];
    conflicts: CanvasAgentUndoConflict[];
    connectionsRemoved: number;
    connectionsRestored: number;
};

/** 日志节点上限：超过后丢弃最早的条目（极端情况下撤销不完整，但不会无限增长）。 */
export const CANVAS_AGENT_JOURNAL_NODE_LIMIT = 200;
const CONNECTION_LIMIT = 400;
/** 位置偏差在这个范围内不算用户移动（图片加载后按真实比例微调尺寸 / 居中会带来小位移）。 */
const POSITION_TOLERANCE = 4;

export function emptyCanvasAgentRunJournal(runId: string, now = Date.now()): CanvasAgentRunJournal {
    return { runId, nodes: [], connectionsAdded: [], connectionsRemoved: [], updatedAt: now };
}

export function isCanvasAgentRunJournalEmpty(journal: CanvasAgentRunJournal | undefined | null) {
    return !journal || (!journal.nodes.length && !journal.connectionsAdded.length && !journal.connectionsRemoved.length);
}

const connectionKey = (connection: Pick<CanvasConnection, "fromNodeId" | "toNodeId">) => `${connection.fromNodeId}->${connection.toNodeId}`;

/**
 * 把一次「应用 ops」前后的画布差异记进日志。before / after 是整张画布的节点与连线；
 * 同一节点多次改动只保留最早的 before 与最新的 after；本 run 新建后又删掉的节点直接从日志里去掉。
 */
export function recordCanvasAgentJournal(
    journal: CanvasAgentRunJournal,
    before: { nodes: CanvasNodeData[]; connections: CanvasConnection[] },
    after: { nodes: CanvasNodeData[]; connections: CanvasConnection[] },
    now = Date.now(),
): CanvasAgentRunJournal {
    const beforeNodes = new Map(before.nodes.map((node) => [node.id, node] as const));
    const afterNodes = new Map(after.nodes.map((node) => [node.id, node] as const));
    const entries = new Map(journal.nodes.map((entry) => [entry.id, entry] as const));
    let changed = false;
    for (const id of new Set([...beforeNodes.keys(), ...afterNodes.keys()])) {
        const previous = beforeNodes.get(id) || null;
        const next = afterNodes.get(id) || null;
        if (previous === next || (previous && next && sameNode(previous, next))) continue;
        changed = true;
        const existing = entries.get(id);
        const entry = existing ? { ...existing, after: next } : { id, before: previous, after: next };
        if (entry.before === null && entry.after === null) entries.delete(id);
        else entries.set(id, entry);
    }
    const beforeConnections = new Map(before.connections.map((connection) => [connectionKey(connection), connection] as const));
    const afterConnections = new Map(after.connections.map((connection) => [connectionKey(connection), connection] as const));
    const added = new Map(journal.connectionsAdded.map((connection) => [connectionKey(connection), connection] as const));
    const removed = new Map(journal.connectionsRemoved.map((connection) => [connectionKey(connection), connection] as const));
    for (const [key, connection] of afterConnections) {
        if (beforeConnections.has(key)) continue;
        changed = true;
        if (removed.has(key)) removed.delete(key);
        else added.set(key, connection);
    }
    for (const [key, connection] of beforeConnections) {
        if (afterConnections.has(key)) continue;
        changed = true;
        if (added.has(key)) added.delete(key);
        else removed.set(key, connection);
    }
    if (!changed) return journal;
    return {
        runId: journal.runId,
        nodes: [...entries.values()].slice(-CANVAS_AGENT_JOURNAL_NODE_LIMIT),
        connectionsAdded: [...added.values()].slice(-CONNECTION_LIMIT),
        connectionsRemoved: [...removed.values()].slice(-CONNECTION_LIMIT),
        updatedAt: now,
    };
}

/**
 * 合并两份同一 run 的日志（浏览器记的 + 服务端写回记的）：同一节点 before 取 primary（先发生的一方）的，after 取较新的一方。
 * 连线取并集。
 */
export function mergeCanvasAgentRunJournals(primary: CanvasAgentRunJournal | undefined | null, secondary: CanvasAgentRunJournal | undefined | null): CanvasAgentRunJournal | undefined {
    if (!primary) return secondary || undefined;
    if (!secondary) return primary;
    const newer = secondary.updatedAt >= primary.updatedAt ? secondary : primary;
    const entries = new Map(primary.nodes.map((entry) => [entry.id, entry] as const));
    for (const entry of secondary.nodes) {
        const existing = entries.get(entry.id);
        if (!existing) entries.set(entry.id, entry);
        else entries.set(entry.id, { id: entry.id, before: existing.before ?? entry.before, after: newer === secondary ? entry.after : existing.after });
    }
    const union = (left: CanvasConnection[], right: CanvasConnection[]) => [...new Map([...left, ...right].map((connection) => [connectionKey(connection), connection] as const)).values()];
    return {
        runId: primary.runId,
        nodes: [...entries.values()].slice(-CANVAS_AGENT_JOURNAL_NODE_LIMIT),
        connectionsAdded: union(primary.connectionsAdded, secondary.connectionsAdded).slice(-CONNECTION_LIMIT),
        connectionsRemoved: union(primary.connectionsRemoved, secondary.connectionsRemoved).slice(-CONNECTION_LIMIT),
        updatedAt: Math.max(primary.updatedAt, secondary.updatedAt),
    };
}

/**
 * 用户可见、会被用户亲手改动的字段指纹：标题、位置、内容 / 提示词、分组。
 * 尺寸、状态、任务元数据等由画布或生成流程自动维护的字段不参与比较，避免把自动调整误判为用户编辑。
 */
export function canvasAgentUserFingerprint(node: CanvasNodeData) {
    const metadata = node.metadata || {};
    return JSON.stringify([node.type, node.title || "", metadata.content || "", metadata.composerContent || "", metadata.groupId || "", metadata.versionIndex ?? null]);
}

function samePosition(left: CanvasNodeData, right: CanvasNodeData) {
    return Math.abs(left.position.x - right.position.x) <= POSITION_TOLERANCE && Math.abs(left.position.y - right.position.y) <= POSITION_TOLERANCE;
}

/** 用户之后有没有改过这个节点（与本 run 最后写下的样子比较）。 */
export function canvasAgentNodeEditedSince(current: CanvasNodeData, recorded: CanvasNodeData) {
    return canvasAgentUserFingerprint(current) !== canvasAgentUserFingerprint(recorded) || !samePosition(current, recorded);
}

/** 按日志计算撤销后的画布；不修改入参。 */
export function computeCanvasAgentRunUndo(journal: CanvasAgentRunJournal, nodes: CanvasNodeData[], connections: CanvasConnection[]): CanvasAgentUndoResult {
    const current = new Map(nodes.map((node) => [node.id, node] as const));
    const removeIds = new Set<string>();
    const replace = new Map<string, CanvasNodeData>();
    const restore: CanvasNodeData[] = [];
    const conflicts: CanvasAgentUndoConflict[] = [];
    const title = (entry: CanvasAgentJournalNodeEntry) => entry.after?.title || entry.before?.title || entry.id;
    for (const entry of journal.nodes) {
        const node = current.get(entry.id);
        if (entry.after === null) {
            // 本 run 删掉的节点：画布上仍没有才放回；同 id 已被占用（用户又建了）就跳过。
            if (!entry.before) continue;
            if (node) conflicts.push({ id: entry.id, title: title(entry), reason: "occupied" });
            else restore.push(entry.before);
            continue;
        }
        if (!node) {
            // 本 run 新建 / 改过的节点被用户删了：新建的本来就要删，算已撤销；改过的无法恢复，提示一下。
            if (entry.before) conflicts.push({ id: entry.id, title: title(entry), reason: "user_deleted" });
            continue;
        }
        if (canvasAgentNodeEditedSince(node, entry.after)) {
            conflicts.push({ id: entry.id, title: title(entry), reason: "user_edited" });
            continue;
        }
        if (entry.before === null) removeIds.add(entry.id);
        else replace.set(entry.id, entry.before);
    }
    const nextNodes = [...nodes.filter((node) => !removeIds.has(node.id)).map((node) => replace.get(node.id) || node), ...restore];
    const present = new Set(nextNodes.map((node) => node.id));
    const addedKeys = new Set(journal.connectionsAdded.map(connectionKey));
    let connectionsRemoved = 0;
    let nextConnections = connections.filter((connection) => {
        const drop = !present.has(connection.fromNodeId) || !present.has(connection.toNodeId) || addedKeys.has(connectionKey(connection));
        // 只统计本 run 自己加的连线（两端节点被删而顺带删掉的连线不计）
        if (drop && addedKeys.has(connectionKey(connection))) connectionsRemoved += 1;
        return !drop;
    });
    const existingKeys = new Set(nextConnections.map(connectionKey));
    let connectionsRestored = 0;
    for (const connection of journal.connectionsRemoved) {
        if (existingKeys.has(connectionKey(connection)) || !present.has(connection.fromNodeId) || !present.has(connection.toNodeId)) continue;
        nextConnections = [...nextConnections, connection];
        existingKeys.add(connectionKey(connection));
        connectionsRestored += 1;
    }
    return {
        nodes: nextNodes,
        connections: nextConnections,
        revertedNodeIds: [...removeIds, ...replace.keys(), ...restore.map((node) => node.id)],
        removedNodeIds: [...removeIds],
        restoredNodeIds: [...replace.keys(), ...restore.map((node) => node.id)],
        conflicts,
        connectionsRemoved,
        connectionsRestored,
    };
}

/** 撤销结果写成一次增量 mutation（服务端直接改数据库里的画布用）。 */
export function canvasAgentUndoMutationPatch(before: { nodes: CanvasNodeData[]; connections: CanvasConnection[] }, result: Pick<CanvasAgentUndoResult, "nodes" | "connections">) {
    const beforeNodes = new Map(before.nodes.map((node) => [node.id, node] as const));
    const afterIds = new Set(result.nodes.map((node) => node.id));
    const nodeUpserts = result.nodes.filter((node) => {
        const previous = beforeNodes.get(node.id);
        return !previous || !sameNode(previous, node);
    });
    const nodeDeletes = before.nodes.filter((node) => !afterIds.has(node.id)).map((node) => node.id);
    const afterConnectionIds = new Set(result.connections.map((connection) => connection.id));
    const beforeConnectionIds = new Set(before.connections.map((connection) => connection.id));
    return {
        nodeUpserts,
        nodeDeletes,
        connectionUpserts: result.connections.filter((connection) => !beforeConnectionIds.has(connection.id)),
        connectionDeletes: before.connections.filter((connection) => !afterConnectionIds.has(connection.id)).map((connection) => connection.id),
    };
}

/** 校验 / 收敛外部传入的日志（API 入参、localStorage 读取）。 */
export function normalizeCanvasAgentRunJournal(value: unknown, runId: string): CanvasAgentRunJournal | undefined {
    if (!value || typeof value !== "object") return undefined;
    const input = value as Record<string, unknown>;
    const node = (item: unknown): CanvasNodeData | null => {
        if (!item || typeof item !== "object") return null;
        const record = item as Record<string, unknown>;
        const position = record.position as { x?: unknown; y?: unknown } | undefined;
        if (typeof record.id !== "string" || typeof record.type !== "string" || !position || !Number.isFinite(Number(position.x)) || !Number.isFinite(Number(position.y))) return null;
        return item as CanvasNodeData;
    };
    const nodes = (Array.isArray(input.nodes) ? input.nodes : []).flatMap((item): CanvasAgentJournalNodeEntry[] => {
        if (!item || typeof item !== "object") return [];
        const record = item as Record<string, unknown>;
        if (typeof record.id !== "string" || !record.id) return [];
        const before = node(record.before);
        const after = node(record.after);
        if (!before && !after) return [];
        return [{ id: record.id, before, after }];
    });
    const connections = (list: unknown) =>
        (Array.isArray(list) ? list : []).flatMap((item): CanvasConnection[] => {
            const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
            return typeof record.fromNodeId === "string" && typeof record.toNodeId === "string" ? [{ id: typeof record.id === "string" && record.id ? record.id : connectionKey(record as CanvasConnection), fromNodeId: record.fromNodeId, toNodeId: record.toNodeId }] : [];
        });
    return {
        runId,
        nodes: nodes.slice(-CANVAS_AGENT_JOURNAL_NODE_LIMIT),
        connectionsAdded: connections(input.connectionsAdded).slice(-CONNECTION_LIMIT),
        connectionsRemoved: connections(input.connectionsRemoved).slice(-CONNECTION_LIMIT),
        updatedAt: Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : Date.now(),
    };
}

function sameNode(left: CanvasNodeData, right: CanvasNodeData) {
    return left === right || JSON.stringify(left) === JSON.stringify(right);
}
