/**
 * 画布 Agent 结果的服务端写回。
 *
 * 以前 Agent 的画布操作（计划占位节点、任务完成后的结果节点）只在浏览器里应用，再由画布自动保存落库；
 * 用户提交后关掉页面，结果就只存在 run 的事件里，要等下次打开画布由 B1 重放补齐。现在 run 进入终态后：
 *
 * 1. 等一个宽限期（默认 20 秒），给仍开着画布的浏览器时间应用结果并回报 canvas-applied；
 * 2. 浏览器已回报接手 → 跳过（结果由画布自动保存落库，服务端不抢写，避免触发 409 冲突）；
 * 3. 否则把该 run 全部事件里的画布数据操作按顺序应用到数据库里的画布项目，但只写「本 run 的结果节点」：
 *    画布上缺失的节点、或仍处于生成中 / 待核的本 run 节点。用户已有的节点、已经定稿的结果一律不动；
 *    删除、选中、视口、生成、图像工具这类操作不在服务端执行。
 * 4. 写入走画布的增量 mutation（带 baseUpdatedAt 乐观锁），冲突时重读重算一次。
 */
import { applyCanvasAgentOps, type CanvasAgentOp } from "@/app/(user)/canvas/utils/canvas-agent-ops";
import type { CanvasConnection, CanvasNodeData } from "@/app/(user)/canvas/types";
import type { CanvasProject, CanvasProjectMutation } from "@/lib/canvas-project-contract";
import { getAgentRun, updateAgentRunById, type AgentRun, type AgentRunCanvasWriteback } from "./agent-run-store";
import { CanvasProjectStoreError, getCanvasProject, updateCanvasProjectMutationPatch } from "./canvas-project-store";
import { CREATIVE_RUN_EVENT_BATCH_SIZE, listCreativeRunEvents } from "./creative-runtime-store";
import { emptyCanvasAgentRunJournal, mergeCanvasAgentRunJournals, recordCanvasAgentJournal } from "@/lib/canvas-agent-run-journal";

export const CANVAS_WRITEBACK_GRACE_MS = 20_000;
const WRITEBACK_STATUSES = new Set(["completed", "failed", "cancelled"]);
/** 服务端只执行纯数据操作；delete_* 需要用户在浏览器里确认过的上下文，这里也不执行。 */
const WRITEBACK_OPS = new Set(["add_node", "update_node", "connect_nodes", "group_nodes"]);
const PENDING_NODE_STATUSES = new Set(["loading", "needs_review"]);

const scheduled = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleAgentRunCanvasWriteback(runId: string, delayMs = CANVAS_WRITEBACK_GRACE_MS) {
    if (scheduled.has(runId)) return;
    const timer = setTimeout(() => {
        scheduled.delete(runId);
        void writeBackAgentRunCanvas(runId).catch((error: unknown) => console.error("Agent canvas writeback failed", runId, error instanceof Error ? error.message : error));
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    scheduled.set(runId, timer);
}

export function cancelScheduledAgentRunCanvasWriteback(runId: string) {
    const timer = scheduled.get(runId);
    if (timer) clearTimeout(timer);
    scheduled.delete(runId);
}

/** run 事件里的画布数据操作（计划 canvas.ops + 每个任务事件附带的 ops），按事件顺序展开。 */
export function collectRunCanvasWritebackOps(events: Array<{ type: string; data?: unknown }>) {
    const ops: CanvasAgentOp[] = [];
    for (const event of events) {
        const data = event.data && typeof event.data === "object" ? (event.data as { ops?: unknown }) : undefined;
        if (!Array.isArray(data?.ops)) continue;
        for (const op of data.ops) if (op && typeof op === "object" && WRITEBACK_OPS.has(String((op as { type?: unknown }).type))) ops.push(op as CanvasAgentOp);
    }
    return ops;
}

/**
 * 计算写回的增量：先把全部操作应用到当前画布，再只挑出允许写的节点——
 * 当前画布上不存在的节点（关页前占位都没保存上），或带本 run 标记且仍在生成中 / 待核的节点。
 */
export function computeCanvasWriteback(project: Pick<CanvasProject, "id" | "title" | "nodes" | "connections">, runId: string, ops: CanvasAgentOp[]) {
    const before = new Map((project.nodes || []).map((node) => [node.id, node] as const));
    // 重画目标（原位替换的已有节点）：浏览器没来得及应用计划时它还带着上一轮的 run 标记，也要允许写；本 run 已定稿的除外。
    const redrawIds = new Set(ops.flatMap((op) => (op.type === "update_node" && (op as { archiveVersion?: unknown }).archiveVersion ? [op.id] : [])));
    const writable = (id: string) => {
        const current = before.get(id);
        if (!current) return true;
        const metadata = (current.metadata || {}) as Record<string, unknown>;
        if (metadata.agentRunId === runId && PENDING_NODE_STATUSES.has(String(metadata.status || ""))) return true;
        return redrawIds.has(id) && !(metadata.agentRunId === runId && metadata.status === "success" && !metadata.agentRedrawRunId);
    };
    const scopedOps = ops.filter((op) => {
        if (op.type === "add_node") return Boolean(op.id) && writable(op.id!);
        if (op.type === "update_node") return writable(op.id);
        return true;
    });
    if (!scopedOps.length) return undefined;
    const next = applyCanvasAgentOps(
        { projectId: project.id, title: project.title, nodes: project.nodes || [], connections: project.connections || [], selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } },
        scopedOps,
    );
    const nodeUpserts: CanvasNodeData[] = next.nodes.filter((node) => {
        const previous = before.get(node.id);
        if (previous && !writable(node.id)) return false;
        return !previous || JSON.stringify(previous) !== JSON.stringify(node);
    });
    const beforeConnections = new Set((project.connections || []).map((connection) => `${connection.fromNodeId}->${connection.toNodeId}`));
    const connectionUpserts: CanvasConnection[] = next.connections.filter((connection) => !beforeConnections.has(`${connection.fromNodeId}->${connection.toNodeId}`));
    if (!nodeUpserts.length && !connectionUpserts.length) return undefined;
    return { nodeUpserts, connectionUpserts };
}

type WritebackDeps = {
    getRun?: typeof getAgentRun;
    listEvents?: typeof listCreativeRunEvents;
    getProject?: typeof getCanvasProject;
    patchProject?: typeof updateCanvasProjectMutationPatch;
    updateRun?: typeof updateAgentRunById;
    now?: () => number;
};

export async function writeBackAgentRunCanvas(runId: string, deps: WritebackDeps = {}): Promise<AgentRunCanvasWriteback | undefined> {
    const getRun = deps.getRun || getAgentRun;
    const now = deps.now || Date.now;
    const run = await getRun(runId);
    if (!run || run.surface !== "canvas" || !run.projectId || !WRITEBACK_STATUSES.has(run.status) || run.canvasWriteback) return undefined;
    if (run.canvasClientAppliedAt) return record(run, { status: "skipped", reason: "browser_applied", at: now() }, deps);
    const ops = collectRunCanvasWritebackOps(await listAllEvents(runId, deps.listEvents || listCreativeRunEvents));
    if (!ops.length) return record(run, { status: "skipped", reason: "no_canvas_ops", at: now() }, deps);
    const getProject = deps.getProject || getCanvasProject;
    const patchProject = deps.patchProject || updateCanvasProjectMutationPatch;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const project = await getProject(run.projectId, run.userId);
        if (!project) return record(run, { status: "skipped", reason: "project_missing", at: now() }, deps);
        const change = computeCanvasWriteback(project, run.id, ops);
        if (!change) return record(run, { status: "skipped", reason: "already_applied", at: now() }, deps);
        const mutation: CanvasProjectMutation = {
            mutationId: `agent-writeback-${run.id}-${attempt}`,
            baseUpdatedAt: project.updatedAt,
            nodeUpserts: change.nodeUpserts,
            ...(change.connectionUpserts.length ? { connectionUpserts: change.connectionUpserts } : {}),
        };
        try {
            await patchProject(run.userId, run.projectId, mutation);
            // 写回也记进本 run 的改动日志：「撤销本次」能回退服务端补写的节点。
            const nextNodes = [...(project.nodes || []).filter((node) => !change.nodeUpserts.some((item) => item.id === node.id)), ...change.nodeUpserts];
            const journal = recordCanvasAgentJournal(emptyCanvasAgentRunJournal(run.id, now()), { nodes: project.nodes || [], connections: project.connections || [] }, { nodes: nextNodes, connections: [...(project.connections || []), ...change.connectionUpserts] }, now());
            return record(run, { status: "written", nodeIds: change.nodeUpserts.map((node) => node.id).slice(0, 50), at: now() }, deps, mergeCanvasAgentRunJournals(run.canvasJournal, journal));
        } catch (error) {
            // 409：浏览器在这期间保存了画布，重读后重算（多半已经由浏览器应用，会落到 already_applied）。
            if (error instanceof CanvasProjectStoreError && error.status === 409 && attempt === 0) continue;
            return record(run, { status: "failed", reason: error instanceof Error ? error.message.slice(0, 200) : "写回失败", at: now() }, deps);
        }
    }
    return record(run, { status: "failed", reason: "conflict", at: now() }, deps);
}

async function listAllEvents(runId: string, listEvents: typeof listCreativeRunEvents) {
    const events: Array<{ id: string; type: string; data?: unknown }> = [];
    let cursor = "";
    for (let page = 0; page < 40; page += 1) {
        const batch = (await listEvents(runId, cursor)) as Array<{ id: string; type: string; data?: unknown }>;
        events.push(...batch);
        if (batch.length < CREATIVE_RUN_EVENT_BATCH_SIZE) break;
        cursor = String(batch[batch.length - 1]!.id);
    }
    return events;
}

async function record(run: AgentRun, writeback: AgentRunCanvasWriteback, deps: WritebackDeps, canvasJournal?: AgentRun["canvasJournal"]) {
    const updateRun = deps.updateRun || updateAgentRunById;
    await updateRun(run.id, { canvasWriteback: writeback, ...(canvasJournal ? { canvasJournal } : {}) }, writeback.status === "written" ? { type: "run.canvas.written", data: { nodeIds: writeback.nodeIds } } : undefined, ["completed", "failed", "cancelled"]);
    return writeback;
}
