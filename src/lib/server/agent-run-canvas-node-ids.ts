import type { AgentRunTask } from "@/lib/server/agent-run-store";
import { agentTaskCopies } from "@/lib/server/agent-run-validation";

export function agentCanvasTaskNodeId(runId: string, taskIndex: number) {
    return `task-${runId}-${taskIndex}`;
}

/**
 * 任务的产物节点 id。重画（replaceNodeId）时产物就是被重画的那个已有节点：原位替换，旧内容存进节点版本。
 */
export function agentCanvasOutputNodeIds(runId: string, taskIndex: number, task: Pick<AgentRunTask, "type" | "count"> & { replaceNodeId?: string }) {
    if (task.replaceNodeId && task.type !== "text") return [task.replaceNodeId];
    return Array.from({ length: agentTaskCopies(task.type, task.count) }, (_, copyIndex) => `output-${runId}-${taskIndex}-${copyIndex}`);
}

/** 第 resultIndex 份结果落在哪个节点：在计划的产物节点内用计划 id（含重画目标），超出时按序号新建。 */
export function agentCanvasResultNodeId(runId: string, taskIndex: number, task: Pick<AgentRunTask, "type" | "count"> & { replaceNodeId?: string }, resultIndex: number) {
    return agentCanvasOutputNodeIds(runId, taskIndex, task)[resultIndex] || `output-${runId}-${taskIndex}-${resultIndex}`;
}
