/**
 * 浏览器里的「撤销本次」：
 * 1. 先把防抖中的本地日志报上去，再向服务端取合并后的日志（phase=plan，含服务端写回补的节点）；
 * 2. 本地日志与服务端日志合并（本地先发生，before 以本地为准），在当前画布上计算回退结果；
 * 3. 换上回退后的画布（自动保存落库），回报服务端（phase=client）记下已撤销与冲突。
 * 用户之后改过的节点跳过并列为冲突（规则见 lib/canvas-agent-run-journal.ts）。
 */
import { computeCanvasAgentRunUndo, isCanvasAgentRunJournalEmpty, mergeCanvasAgentRunJournals, normalizeCanvasAgentRunJournal, type CanvasAgentUndoResult } from "@/lib/canvas-agent-run-journal";
import { undoCreativeAgentRunCanvas } from "@/services/api/creative";
import type { CanvasConnection, CanvasNodeData } from "../types";
import { clearLocalCanvasAgentJournal, flushCanvasAgentJournal, readLocalCanvasAgentJournal } from "./canvas-agent-run-journal-client";

export class CanvasAgentUndoEmptyError extends Error {
    constructor() {
        super("本次没有可撤销的画布改动");
    }
}

export async function undoCanvasAgentRunInBrowser(input: {
    runId: string;
    current: () => { nodes: CanvasNodeData[]; connections: CanvasConnection[] };
    onRestore: (nodes: CanvasNodeData[], connections: CanvasConnection[]) => void;
    api?: typeof undoCreativeAgentRunCanvas;
}): Promise<Pick<CanvasAgentUndoResult, "revertedNodeIds" | "conflicts">> {
    const api = input.api || undoCreativeAgentRunCanvas;
    await flushCanvasAgentJournal(input.runId);
    const plan = await api(input.runId, { phase: "plan" });
    const journal = mergeCanvasAgentRunJournals(readLocalCanvasAgentJournal(input.runId), normalizeCanvasAgentRunJournal(plan.journal, input.runId));
    if (!journal || isCanvasAgentRunJournalEmpty(journal)) throw new CanvasAgentUndoEmptyError();
    const { nodes, connections } = input.current();
    const result = computeCanvasAgentRunUndo(journal, nodes, connections);
    if (result.revertedNodeIds.length || result.connectionsRemoved || result.connectionsRestored) input.onRestore(result.nodes, result.connections);
    const summary = { revertedNodeIds: result.revertedNodeIds, conflicts: result.conflicts };
    await api(input.runId, { phase: "client", result: summary });
    clearLocalCanvasAgentJournal(input.runId);
    return summary;
}

/** 这一轮有没有本地记下的画布改动（决定是否显示「撤销本次」；服务端日志在点击时再取）。 */
export function hasLocalCanvasAgentChanges(runId: string | undefined) {
    return Boolean(runId && !isCanvasAgentRunJournalEmpty(readLocalCanvasAgentJournal(runId)));
}
