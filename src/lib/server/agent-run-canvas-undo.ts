/**
 * 「撤销本次」的服务端部分。
 *
 * - 浏览器把自己应用 ops 时记下的改动日志上报（canvas-journal），与服务端写回记下的日志合并存在 run.canvasJournal；
 * - 浏览器撤销（mode=client）：先取合并后的日志（mode=plan），在本地画布上回退并由自动保存落库，再回报结果；
 * - 服务端撤销（mode=server）：浏览器没开着画布时，直接按日志改数据库里的画布项目（带 baseUpdatedAt 乐观锁，冲突重算一次）。
 *
 * 用户之后改过的节点一律跳过并列进冲突（规则见 lib/canvas-agent-run-journal.ts）。
 */
import { canvasAgentUndoMutationPatch, computeCanvasAgentRunUndo, isCanvasAgentRunJournalEmpty, mergeCanvasAgentRunJournals, normalizeCanvasAgentRunJournal, type CanvasAgentRunJournal, type CanvasAgentUndoConflict } from "@/lib/canvas-agent-run-journal";
import { getAgentRun, updateAgentRunById, type AgentRun, type AgentRunCanvasUndo } from "./agent-run-store";
import { CanvasProjectStoreError, getCanvasProject, updateCanvasProjectMutationPatch } from "./canvas-project-store";

export const AGENT_RUN_UNDO_STATUSES = ["completed", "failed", "cancelled"] as const;
const UNDO_STATUSES = new Set<string>(AGENT_RUN_UNDO_STATUSES);
const CONFLICT_REASONS = new Set(["user_edited", "user_deleted", "occupied"]);

export class AgentRunUndoError extends Error {
    constructor(
        message: string,
        public readonly status = 409,
    ) {
        super(message);
    }
}

export function agentRunUndoAvailability(run: Pick<AgentRun, "surface" | "status" | "canvasUndo">) {
    if (run.surface !== "canvas") return { ok: false as const, message: "只有画布 Agent 支持撤销本次" };
    if (!UNDO_STATUSES.has(run.status)) return { ok: false as const, message: "任务结束后才能撤销本次改动" };
    if (run.canvasUndo) return { ok: false as const, message: "本次改动已经撤销过" };
    return { ok: true as const };
}

/** 合并浏览器上报的日志：浏览器记的先发生（before 以它为准），服务端写回记的在后。 */
export async function mergeClientAgentRunJournal(run: AgentRun, value: unknown, deps: { updateRun?: typeof updateAgentRunById } = {}) {
    const journal = normalizeCanvasAgentRunJournal(value, run.id);
    if (!journal || isCanvasAgentRunJournalEmpty(journal)) return run.canvasJournal;
    const merged = mergeCanvasAgentRunJournals(journal, run.canvasJournal);
    const updateRun = deps.updateRun || updateAgentRunById;
    await updateRun(run.id, { canvasJournal: merged });
    return merged;
}

export function normalizeClientUndoResult(value: unknown): Pick<AgentRunCanvasUndo, "revertedNodeIds" | "conflicts"> {
    const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const ids = Array.isArray(input.revertedNodeIds) ? input.revertedNodeIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200).slice(0, 200) : [];
    const conflicts = (Array.isArray(input.conflicts) ? input.conflicts : []).flatMap((item): CanvasAgentUndoConflict[] => {
        const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        const reason = String(record.reason || "");
        return typeof record.id === "string" && CONFLICT_REASONS.has(reason) ? [{ id: record.id.slice(0, 200), title: String(record.title || record.id).slice(0, 80), reason: reason as CanvasAgentUndoConflict["reason"] }] : [];
    });
    return { revertedNodeIds: ids, conflicts: conflicts.slice(0, 100) };
}

export async function recordAgentRunUndo(run: AgentRun, undo: AgentRunCanvasUndo, deps: { updateRun?: typeof updateAgentRunById } = {}) {
    const updateRun = deps.updateRun || updateAgentRunById;
    const updated = await updateRun(
        run.id,
        { canvasUndo: undo },
        { type: "run.canvas.undone", data: { mode: undo.mode, revertedCount: undo.revertedNodeIds.length, conflicts: undo.conflicts.slice(0, 20).map(({ title, reason }) => ({ title, reason })) } },
        [...AGENT_RUN_UNDO_STATUSES],
    );
    if (!updated) throw new AgentRunUndoError("Agent 状态已变化，请刷新后重试");
    return updated;
}

type ServerUndoDeps = {
    getRun?: typeof getAgentRun;
    getProject?: typeof getCanvasProject;
    patchProject?: typeof updateCanvasProjectMutationPatch;
    updateRun?: typeof updateAgentRunById;
    now?: () => number;
};

/** 服务端撤销：按日志直接回退数据库里的画布项目。 */
export async function undoAgentRunCanvasOnServer(runId: string, deps: ServerUndoDeps = {}) {
    const run = await (deps.getRun || getAgentRun)(runId);
    if (!run) throw new AgentRunUndoError("Agent 任务不存在", 404);
    const availability = agentRunUndoAvailability(run);
    if (!availability.ok) throw new AgentRunUndoError(availability.message);
    if (!run.projectId) throw new AgentRunUndoError("画布不存在", 404);
    const journal: CanvasAgentRunJournal | undefined = run.canvasJournal;
    if (isCanvasAgentRunJournalEmpty(journal)) throw new AgentRunUndoError("本次没有可撤销的画布改动");
    const getProject = deps.getProject || getCanvasProject;
    const patchProject = deps.patchProject || updateCanvasProjectMutationPatch;
    const now = deps.now || Date.now;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const project = await getProject(run.projectId, run.userId);
        if (!project) throw new AgentRunUndoError("画布不存在", 404);
        const before = { nodes: project.nodes || [], connections: project.connections || [] };
        const result = computeCanvasAgentRunUndo(journal!, before.nodes, before.connections);
        const patch = canvasAgentUndoMutationPatch(before, result);
        const empty = !patch.nodeUpserts.length && !patch.nodeDeletes.length && !patch.connectionUpserts.length && !patch.connectionDeletes.length;
        try {
            if (!empty)
                await patchProject(run.userId, run.projectId, {
                    mutationId: `agent-undo-${run.id}-${attempt}`,
                    baseUpdatedAt: project.updatedAt,
                    ...(patch.nodeUpserts.length ? { nodeUpserts: patch.nodeUpserts } : {}),
                    ...(patch.nodeDeletes.length ? { nodeDeletes: patch.nodeDeletes } : {}),
                    ...(patch.connectionUpserts.length ? { connectionUpserts: patch.connectionUpserts } : {}),
                    ...(patch.connectionDeletes.length ? { connectionDeletes: patch.connectionDeletes } : {}),
                });
            const undo: AgentRunCanvasUndo = { at: now(), mode: "server", revertedNodeIds: result.revertedNodeIds.slice(0, 200), conflicts: result.conflicts.slice(0, 100) };
            return { run: await recordAgentRunUndo(run, undo, deps), undo, result };
        } catch (error) {
            if (error instanceof CanvasProjectStoreError && error.status === 409 && attempt === 0) continue;
            throw error instanceof AgentRunUndoError ? error : new AgentRunUndoError(error instanceof Error ? error.message.slice(0, 200) : "撤销失败");
        }
    }
    throw new AgentRunUndoError("画布正在保存，请稍后再试");
}
