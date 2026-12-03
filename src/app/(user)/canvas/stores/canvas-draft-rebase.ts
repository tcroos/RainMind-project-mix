import { canvasValuesEqual } from "@/lib/canvas-project-mutation";

import type { CanvasNodeData, CanvasNodeMetadata } from "../types";

/**
 * 本地草稿里「由服务端/生成任务推进」的节点字段。
 *
 * 草稿是在关页/保存失败的那一刻拍下的快照；之后生成任务可能已经在服务端落了结果。
 * 这些字段不是用户在本机编辑出来的，恢复草稿时不能拿旧快照把它们改回去（否则会把已出的图改回「生成中」）。
 */
export const CANVAS_GENERATION_RESULT_KEYS = [
    "status",
    "task",
    "errorDetails",
    "content",
    "storageKey",
    "remoteUrl",
    "serverUrl",
    "mimeType",
    "bytes",
    "durationMs",
    "naturalWidth",
    "naturalHeight",
    "videoStorageDiagnostic",
    "videoTaskRequest",
    "videoTask",
    "imageTask",
    "textTask",
    "audioTask",
    "uploadState",
] as const satisfies readonly (keyof CanvasNodeMetadata)[];

/**
 * 草稿写下时它所基于的服务端版本（只记必要部分）：
 * - baseNodeIds：基线里有哪些节点（区分「用户删了」和「别处新加的」）；
 * - baseNodes：草稿里被用户改过的那些节点在基线里的样子（三方合并用）。
 * 老版本写的草稿没有这两项，走启发式变基。
 */
export type CanvasDraftBase = { baseNodeIds?: string[]; baseNodes?: CanvasNodeData[] };

const TERMINAL_STATUSES = new Set(["success", "error", "cancelled", "needs_review"]);

function taskIdOf(metadata: CanvasNodeMetadata | undefined) {
    return metadata?.task?.taskId || metadata?.imageTask?.id || metadata?.videoTask?.id || metadata?.textTask?.id || metadata?.audioTask?.id || undefined;
}

/**
 * 这个节点的生成状态/结果是否应以服务端为准：
 * - 服务端已出结果（success），草稿还不是 success → 服务端为准；
 * - 两边是同一个任务的同一个终态 → 服务端为准（只差簿记字段）；
 * - 草稿是 loading（等结果），服务端同一个任务已到终态（失败/取消/待审核）→ 服务端为准。
 * 草稿里用户自己发起了另一个任务（任务 id 不同且草稿在 loading）时不覆盖，那是用户的新操作。
 */
export function serverGenerationIsAhead(serverNode: CanvasNodeData, draftNode: CanvasNodeData) {
    const server = serverNode.metadata;
    const draft = draftNode.metadata;
    if (!server?.status || !TERMINAL_STATUSES.has(server.status)) return false;
    const draftStatus = draft?.status;
    const draftTaskId = taskIdOf(draft);
    const serverTaskId = taskIdOf(server);
    // 同一个任务、同一个终态：两边描述的是同一个结果，簿记字段（task.updatedAt、refundStatus 等）以服务端为准，
    // 否则客户端与 worker 各自写的 task.updatedAt 不同也会被当成「未保存的改动」（3001 实测）
    if (draftStatus === server.status) return Boolean(draftTaskId && serverTaskId && draftTaskId === serverTaskId);
    if (draftStatus === "loading") {
        // 草稿在等的就是服务端这个任务（或草稿里根本没有任务 id 可比）
        return !draftTaskId || !serverTaskId || draftTaskId === serverTaskId;
    }
    // 草稿不在生成中：只有服务端是 success 才以服务端为准（结果已经落地，不允许倒退成 idle/error）
    return server.status === "success" && (!draftTaskId || !serverTaskId || draftTaskId === serverTaskId);
}

/** 生成结果不倒退：服务端更新时，生成相关字段与随结果变化的尺寸/位置都以服务端为准 */
function keepServerGeneration(serverNode: CanvasNodeData, node: CanvasNodeData, takeGeometry: boolean): CanvasNodeData {
    if (!serverGenerationIsAhead(serverNode, node)) return node;
    const alreadySame =
        CANVAS_GENERATION_RESULT_KEYS.every((key) => canvasValuesEqual(node.metadata?.[key], serverNode.metadata?.[key])) &&
        (!takeGeometry || (node.width === serverNode.width && node.height === serverNode.height));
    if (alreadySame) return node;
    const metadata: CanvasNodeMetadata = { ...(node.metadata || {}) };
    const server = serverNode.metadata || {};
    for (const key of CANVAS_GENERATION_RESULT_KEYS) {
        if (key in server && server[key] !== undefined) (metadata as Record<string, unknown>)[key] = server[key];
        else delete (metadata as Record<string, unknown>)[key];
    }
    // 结果落地时节点会按成图比例调整尺寸；用户没动过尺寸时尺寸跟着结果走
    return takeGeometry ? { ...node, width: serverNode.width, height: serverNode.height, metadata } : { ...node, metadata };
}

const NODE_FIELDS = ["type", "title", "position", "width", "height"] as const;

/** 三方合并：以服务端节点为底，只叠加用户相对基线改过的字段 */
function mergeNode(serverNode: CanvasNodeData, draftNode: CanvasNodeData, baseNode: CanvasNodeData): CanvasNodeData {
    const merged: CanvasNodeData = { ...serverNode };
    let sizeEdited = false;
    for (const field of NODE_FIELDS) {
        if (canvasValuesEqual(draftNode[field], baseNode[field])) continue;
        (merged as Record<string, unknown>)[field] = draftNode[field];
        if (field === "width" || field === "height") sizeEdited = true;
    }
    const draftMeta = (draftNode.metadata || {}) as Record<string, unknown>;
    const baseMeta = (baseNode.metadata || {}) as Record<string, unknown>;
    const metadata = { ...((serverNode.metadata || {}) as Record<string, unknown>) };
    let metadataEdited = false;
    for (const key of new Set([...Object.keys(draftMeta), ...Object.keys(baseMeta)])) {
        if (canvasValuesEqual(draftMeta[key], baseMeta[key])) continue;
        metadataEdited = true;
        if (draftMeta[key] === undefined) delete metadata[key];
        else metadata[key] = draftMeta[key];
    }
    if (metadataEdited || serverNode.metadata) merged.metadata = metadata as CanvasNodeMetadata;
    return keepServerGeneration(serverNode, merged, !sizeEdited);
}

/**
 * 把草稿节点「变基」到服务端当前版本上：用户在草稿里的编辑保留，服务端推进的内容（生成结果、别处新增的节点）不倒退、不丢。
 * - 有基线信息（新草稿）：三方合并。草稿里没改过的节点直接用服务端版本；改过的节点只叠加改过的字段；
 *   基线里没有、服务端新出现的节点保留；基线里有、草稿里删掉的节点保持删除。
 * - 没有基线信息（旧草稿）：只做生成结果不倒退的启发式变基。
 * 没有变化时原样返回同一个数组，便于调用方判断。
 */
export function rebaseDraftNodesOnServer(draftNodes: CanvasNodeData[], serverNodes: CanvasNodeData[], base: CanvasDraftBase = {}): CanvasNodeData[] {
    const serverById = new Map(serverNodes.map((node) => [node.id, node]));
    const baseIds = base.baseNodeIds ? new Set(base.baseNodeIds) : null;
    const baseById = new Map((base.baseNodes || []).map((node) => [node.id, node]));
    let changed = false;
    const rebased = draftNodes.map((draftNode) => {
        const serverNode = serverById.get(draftNode.id);
        if (!serverNode) return draftNode;
        let next: CanvasNodeData;
        const baseNode = baseById.get(draftNode.id);
        if (baseNode) next = mergeNode(serverNode, draftNode, baseNode);
        else if (baseIds?.has(draftNode.id)) next = serverNode; // 草稿里没动过这个节点：服务端版本为准
        else next = keepServerGeneration(serverNode, draftNode, true);
        if (next !== draftNode) changed = true;
        return next;
    });
    if (baseIds) {
        const draftIds = new Set(draftNodes.map((node) => node.id));
        // 草稿写下之后才在服务端出现的节点（别的标签页、生成批次、Agent 插入）：保留，不能因为恢复草稿被删掉
        const addedOnServer = serverNodes.filter((node) => !draftIds.has(node.id) && !baseIds.has(node.id));
        if (addedOnServer.length) {
            rebased.push(...addedOnServer);
            changed = true;
        }
    }
    return changed ? rebased : draftNodes;
}

/**
 * 恢复草稿时真正会「覆盖别人改动」的节点：用户在草稿里改过的字段，服务端在草稿之后也改了、而且改得不一样。
 *
 * 只看 updatedAt 会误报：单标签页里本页关闭时的 keepalive 保存、生成任务写回结果都会推进 updatedAt，
 * 弹窗却说「这个画布在别处也有更新」。生成结果字段恢复时本来就以服务端为准（见 keepServerGeneration），不算冲突。
 * 返回 null 表示草稿没有基线信息（老版本写的），无法判断。
 */
export function draftConflictingNodeIds(draftNodes: CanvasNodeData[], serverNodes: CanvasNodeData[], base: CanvasDraftBase = {}): string[] | null {
    if (!base.baseNodeIds) return null;
    const serverById = new Map(serverNodes.map((node) => [node.id, node]));
    const draftById = new Map(draftNodes.map((node) => [node.id, node]));
    const generationKeys = new Set<string>(CANVAS_GENERATION_RESULT_KEYS);
    const conflicts: string[] = [];
    for (const baseNode of base.baseNodes || []) {
        const draftNode = draftById.get(baseNode.id);
        if (!draftNode) continue;
        const serverNode = serverById.get(baseNode.id);
        // 用户改过的节点在服务端已被删掉：恢复会把它加回来
        if (!serverNode) {
            conflicts.push(baseNode.id);
            continue;
        }
        const clash = (draftValue: unknown, serverValue: unknown, baseValue: unknown) => !canvasValuesEqual(draftValue, baseValue) && !canvasValuesEqual(serverValue, baseValue) && !canvasValuesEqual(draftValue, serverValue);
        const fieldClash = NODE_FIELDS.some((field) => clash(draftNode[field], serverNode[field], baseNode[field]));
        const draftMeta = (draftNode.metadata || {}) as Record<string, unknown>;
        const serverMeta = (serverNode.metadata || {}) as Record<string, unknown>;
        const baseMeta = (baseNode.metadata || {}) as Record<string, unknown>;
        const metaClash = [...new Set([...Object.keys(draftMeta), ...Object.keys(baseMeta)])].some((key) => !generationKeys.has(key) && clash(draftMeta[key], serverMeta[key], baseMeta[key]));
        if (fieldClash || metaClash) conflicts.push(baseNode.id);
    }
    return conflicts;
}
