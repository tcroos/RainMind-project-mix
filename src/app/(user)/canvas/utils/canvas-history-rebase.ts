import type { CanvasNodeData } from "../types";

/**
 * 撤销历史与「生成结果回写」的分离。
 *
 * 撤销栈记录的是整张画布的快照。生成任务（图片/视频/音频/文本、上传）完成时由运行时把结果写回节点，
 * 以前这一步也被当成一次「用户编辑」压进撤销栈：Ctrl+Z 把节点退回「生成中 + 旧 taskId」，
 * 任务轮询随即又把结果写回来，撤销在两态之间来回跳，永远撤不到用户自己的操作（审查 QA Q3 / t6）。
 *
 * 规则：节点在上一个快照里处于「进行中」（status=loading 或 uploadState=uploading），
 * 并且这次变化改了它的状态/内容/上传态——这部分变化归运行时所有：
 *  1. 不单独形成一步撤销；
 *  2. 同时把这些字段补写进撤销栈（past/future）里所有含该节点的快照，撤销/重做都不会让已出结果倒退。
 * 同一时间窗里混着用户编辑（拖动、改其它节点、增删节点）时，只把用户那部分压成一步。
 * 位置（position）永远不算运行时字段。
 */

export type CanvasHistoryLike = { nodes: CanvasNodeData[] };
export type CanvasHistoryStack<T extends CanvasHistoryLike> = { past: T[]; future: T[] };

type NodePatch = { top: Partial<Pick<CanvasNodeData, "type" | "title" | "width" | "height">>; metadata: Record<string, unknown> };

const RUNTIME_TOP_KEYS = ["type", "title", "width", "height"] as const;
/**
 * 任务簿记字段：只由运行时（提交/轮询/续跑/保存时派生的 task 状态、退款状态）写，用户界面上没有任何操作直接改它们。
 * 节点的一次变化如果只动了这些键，同样归运行时（实测：结果回来后还会再写两次 task.updatedAt / taskId / refundStatus，
 * 修前每次都成了一步「按了没反应」的撤销）。
 */
const TASK_BOOKKEEPING_KEYS = new Set(["task", "imageTask", "videoTask", "videoTaskRequest", "audioTask", "textTask", "refundStatus"]);
const HISTORY_LIMIT = 50;

export function isNodeInFlight(node: CanvasNodeData | undefined) {
    return node?.metadata?.status === "loading" || node?.metadata?.uploadState === "uploading";
}

/** 结构相等（忽略值为 undefined 的键，与 JSON 落盘语义一致） */
export function historyValuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    if (Array.isArray(left)) {
        const r = right as unknown[];
        return left.length === r.length && left.every((item, index) => historyValuesEqual(item, r[index]));
    }
    const l = left as Record<string, unknown>;
    const r = right as Record<string, unknown>;
    const keys = new Set([...Object.keys(l), ...Object.keys(r)]);
    for (const key of keys) {
        if (l[key] === undefined && r[key] === undefined) continue;
        if (!historyValuesEqual(l[key], r[key])) return false;
    }
    return true;
}

/** 找出「进行中 → 有结果」这类运行时回写，按节点给出要补写的字段 */
export function runtimeNodePatches(previous: CanvasNodeData[], next: CanvasNodeData[]) {
    const patches = new Map<string, NodePatch>();
    if (previous === next) return patches;
    const previousById = new Map(previous.map((node) => [node.id, node]));
    for (const node of next) {
        const before = previousById.get(node.id);
        if (!before || before === node) continue;
        const beforeMeta = (before.metadata || {}) as Record<string, unknown>;
        const afterMeta = (node.metadata || {}) as Record<string, unknown>;
        const metadata: Record<string, unknown> = {};
        new Set([...Object.keys(beforeMeta), ...Object.keys(afterMeta)]).forEach((key) => {
            if (!historyValuesEqual(beforeMeta[key], afterMeta[key])) metadata[key] = afterMeta[key];
        });
        const top: NodePatch["top"] = {};
        RUNTIME_TOP_KEYS.forEach((key) => {
            if (!historyValuesEqual(before[key], node[key])) (top as Record<string, unknown>)[key] = node[key];
        });
        const changedKeys = Object.keys(metadata);
        /* ① 进行中的节点出了结果（状态/内容/上传态变了）；② 只动了任务簿记字段、位置尺寸等都没变 */
        const settled = isNodeInFlight(before) && ["status", "content", "uploadState"].some((key) => key in metadata);
        const bookkeepingOnly =
            changedKeys.length > 0 && changedKeys.every((key) => TASK_BOOKKEEPING_KEYS.has(key)) && !Object.keys(top).length && historyValuesEqual(before.position, node.position);
        if (!settled && !bookkeepingOnly) continue;
        patches.set(node.id, { top, metadata });
    }
    return patches;
}

/** 把运行时字段补写进一组节点；没有命中时原样返回（保持引用，便于快速比较） */
export function applyNodePatches(nodes: CanvasNodeData[], patches: Map<string, NodePatch>) {
    if (!patches.size) return nodes;
    let changed = false;
    const next = nodes.map((node) => {
        const patch = patches.get(node.id);
        if (!patch) return node;
        changed = true;
        return { ...node, ...patch.top, metadata: { ...node.metadata, ...patch.metadata } } as CanvasNodeData;
    });
    return changed ? next : nodes;
}

function rebaseEntry<T extends CanvasHistoryLike>(entry: T, patches: Map<string, NodePatch>): T {
    const nodes = applyNodePatches(entry.nodes, patches);
    return nodes === entry.nodes ? entry : { ...entry, nodes };
}

/** 两个快照除节点外的字段是否相同（按引用，和原来的提交判断一致），节点按结构比较 */
function sameEntry<T extends CanvasHistoryLike>(left: T, right: T) {
    const l = left as Record<string, unknown>;
    const r = right as Record<string, unknown>;
    for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) {
        if (key === "nodes") continue;
        if (l[key] !== r[key]) return false;
    }
    if (left.nodes === right.nodes) return true;
    if (left.nodes.length !== right.nodes.length) return false;
    return left.nodes.every((node, index) => node === right.nodes[index] || historyValuesEqual(node, right.nodes[index]));
}

/**
 * 提交一步撤销历史（取代原来的「无条件把 last 压栈」）。
 * - last：上一次提交的快照；current：现在的画布。
 * - 返回新的 past/future 与新的 last，pushed 表示这次是否形成了一步用户可撤销的操作。
 */
export function commitCanvasHistory<T extends CanvasHistoryLike>(stack: CanvasHistoryStack<T>, last: T, current: T): { stack: CanvasHistoryStack<T>; last: T; pushed: boolean } {
    const patches = runtimeNodePatches(last.nodes, current.nodes);
    /* 只有亚像素级的位置抖动（图片按原始比例重排后取整，实测 x 426.5→426）：不是用户操作，不成一步 */
    if (!patches.size && isSubPixelNudge(last, current)) return { stack, last: current, pushed: false };
    if (!patches.size) {
        return { stack: { past: [...stack.past.slice(-(HISTORY_LIMIT - 1)), last], future: [] }, last: current, pushed: true };
    }
    const past = stack.past.map((entry) => rebaseEntry(entry, patches));
    const future = stack.future.map((entry) => rebaseEntry(entry, patches));
    const rebasedLast = rebaseEntry(last, patches);
    if (sameEntry(rebasedLast, current) || isSubPixelNudge(rebasedLast, current)) {
        /* 纯运行时回写：不成一步，撤销栈里的快照都已补上结果 */
        return { stack: { past: dropNoopSteps(past, current), future: dropNoopRedoSteps(future, current) }, last: current, pushed: false };
    }
    /* 运行时回写 + 用户编辑混在同一窗口：只把用户那部分压成一步 */
    return { stack: { past: dropNoopSteps([...past.slice(-(HISTORY_LIMIT - 1)), rebasedLast], current), future: [] }, last: current, pushed: true };
}

/**
 * 补写之后，「点生成」那几步（状态 idle→loading、写 taskId 等）会变得和后一个快照一模一样，
 * 留着就是按了 Ctrl+Z 却什么也没变的空步。从栈顶往下，丢掉与「后一个快照」相同的项。
 * entries 按时间顺序排列，after 是紧跟在最后一项之后的状态。
 */
function dropNoopSteps<T extends CanvasHistoryLike>(entries: T[], after: T) {
    const kept: T[] = [];
    let next = after;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (sameEntry(entry, next)) continue;
        kept.push(entry);
        next = entry;
    }
    return kept.reverse();
}

/** 重做栈（栈顶 = 下一步要重做的状态）同理：丢掉与「前一个状态」相同的项 */
function dropNoopRedoSteps<T extends CanvasHistoryLike>(future: T[], current: T) {
    const kept: T[] = [];
    let previous = current;
    for (let index = future.length - 1; index >= 0; index -= 1) {
        const entry = future[index];
        if (sameEntry(entry, previous)) continue;
        kept.push(entry);
        previous = entry;
    }
    return kept.reverse();
}

/** 两个快照只差节点位置、且每个节点的位移都不到 1 个世界单位 */
export function isSubPixelNudge<T extends CanvasHistoryLike>(last: T, current: T) {
    if (last.nodes === current.nodes || last.nodes.length !== current.nodes.length) return false;
    const l = last as Record<string, unknown>;
    const r = current as Record<string, unknown>;
    for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) if (key !== "nodes" && l[key] !== r[key]) return false;
    let moved = false;
    for (let index = 0; index < current.nodes.length; index += 1) {
        const before = last.nodes[index];
        const after = current.nodes[index];
        if (before === after) continue;
        if (before.id !== after.id) return false;
        const { position: beforePosition, ...beforeRest } = before;
        const { position: afterPosition, ...afterRest } = after;
        if (!historyValuesEqual(beforeRest, afterRest)) return false;
        if (Math.abs(beforePosition.x - afterPosition.x) >= 1 || Math.abs(beforePosition.y - afterPosition.y) >= 1) return false;
        moved = true;
    }
    return moved;
}

/**
 * 「已删除 · 撤销」按钮点下去时，撤销会回到哪个快照：
 * 历史提交还在 180ms 防抖里时是 last（undoCanvas 会先把它压栈再弹出），否则是 past 栈顶。
 */
export function deletedNodesUndoTarget<T extends CanvasHistoryLike>(stack: CanvasHistoryStack<T>, last: T | null, commitPending: boolean) {
    if (commitPending) return last;
    return stack.past[stack.past.length - 1] || null;
}
