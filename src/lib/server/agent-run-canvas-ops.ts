import type { AgentRunTask } from "@/lib/server/agent-run-store";
import type { AgentPlan } from "@/lib/server/agent-run-validation";

import { agentCanvasOutputNodeIds, agentCanvasResultNodeId, agentCanvasTaskNodeId } from "./agent-run-canvas-node-ids";
import { agentTaskResultItems } from "./agent-run-result-items";
import { agentRunCanvasSnapshot } from "./agent-run-canvas-snapshot";
import { canvasSnapshotNodes, canvasTaskSourceNodeIds, cleanCanvasNodePrompt } from "./agent-run-task-input";

const WORK_COLUMN_X = 400;
const OUTPUT_COLUMN_X = 800;
const START_Y = 96;
const ROW_GAP = 300;
/** 与画布 nodeSizeFromRatio 一致：媒体节点短边 330，按画幅换算长边；没有画幅时用节点默认尺寸。 */
const MEDIA_SHORT_EDGE = 330;
const OUTPUT_GAP_X = 48;
const OUTPUT_GAP_Y = 96;
const TASK_NODE_HEIGHT = 210;
const BELOW_EXISTING_GAP = 160;

export function estimateAgentOutputSize(task: Pick<AgentRunTask, "type" | "ratio">) {
    if (task.type === "audio") return { width: 340, height: 120 };
    const match = /^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)/u.exec(task.ratio || "");
    const ratio = match ? Number(match[1]) / Math.max(1, Number(match[2])) : 0;
    if (!ratio || ratio < 0.25 || ratio > 4) return { width: 587, height: 330 };
    return ratio >= 1 ? { width: Math.round(MEDIA_SHORT_EDGE * ratio), height: MEDIA_SHORT_EDGE } : { width: MEDIA_SHORT_EDGE, height: Math.round(MEDIA_SHORT_EDGE / ratio) };
}

/**
 * 本轮产物的版式：按依赖分层，同一层（互不依赖的产物，如一组系列海报）横排成一行，依赖上一层的放到下一行；
 * 同一任务的多份产物紧挨着横排；行高按本行最高的产物算（竖版海报不会压到下一行）。
 * 文本任务也占一格（文本结果在完成时按任务节点位置落下，任务节点就放在这一格）。
 * 画布上已有内容时整块放在已有内容下方，不与用户的节点交错。
 */
export function agentRunOutputLayout(tasks: Array<Pick<AgentRunTask, "type" | "ratio" | "count"> & { id?: string; dependencies?: string[] }>, outputCounts: number[], snapshot: unknown) {
    const placed = agentRunCanvasSnapshot(snapshot).nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
    const originY = placed.length ? Math.round(Math.max(...placed.map((node) => node.y! + (node.height || 240)))) + BELOW_EXISTING_GAP : START_Y;
    const originX = placed.length ? Math.round(Math.min(...placed.map((node) => node.x!))) : 0;
    const indexById = new Map(tasks.map((task, index) => [task.id, index]));
    const depth: number[] = [];
    const depthOf = (index: number, seen: Set<number> = new Set()): number => {
        if (depth[index] !== undefined) return depth[index]!;
        if (seen.has(index)) return 0;
        seen.add(index);
        const parents = (tasks[index]?.dependencies || []).map((id) => indexById.get(id)).filter((value): value is number => value !== undefined && value !== index);
        depth[index] = parents.length ? Math.max(...parents.map((parent) => depthOf(parent, seen))) + 1 : 0;
        return depth[index]!;
    };
    tasks.forEach((_, index) => depthOf(index));
    const levels = [...new Set(depth)].sort((left, right) => left - right);
    const result: Array<{ taskY: number; taskX: number; slotted: boolean; outputs: Array<{ x: number; y: number }>; originX: number }> = [];
    let y = originY;
    for (const level of levels) {
        let x = originX + OUTPUT_COLUMN_X;
        let rowHeight = 0;
        tasks.forEach((task, index) => {
            if (depth[index] !== level) return;
            const text = task.type === "text";
            const size = text ? { width: 340, height: 240 } : estimateAgentOutputSize(task);
            const count = text ? 1 : outputCounts[index] || 0;
            const outputs = text ? [] : Array.from({ length: count }, (_, copyIndex) => ({ x: x + copyIndex * (size.width + OUTPUT_GAP_X), y }));
            result[index] = text ? { taskY: y, taskX: x, slotted: true, outputs, originX } : { taskY: y, taskX: originX + WORK_COLUMN_X, slotted: false, outputs, originX };
            if (count) {
                x += count * (size.width + OUTPUT_GAP_X);
                rowHeight = Math.max(rowHeight, size.height);
            }
        });
        y += Math.max(rowHeight, TASK_NODE_HEIGHT) + OUTPUT_GAP_Y;
    }
    return result;
}

export function planToOps(plan: AgentPlan, tasks: AgentRunTask[], runId: string, snapshot: unknown) {
    const snapshotNodeMap = canvasSnapshotNodes(snapshot);
    if (tasks.length === 1 && tasks[0]?.type === "text" && tasks[0].targetNodeId && snapshotNodeMap.get(tasks[0].targetNodeId)?.type === "text") return [];
    const briefId = `brief-${runId}`;
    const brandId = `brand-${runId}`;
    const ops: Array<Record<string, unknown>> = [
        {
            type: "add_node",
            id: briefId,
            nodeType: "brief",
            title: "创作简报",
            position: { x: 0, y: START_Y },
            metadata: { agentRunId: runId, agentBrief: { ...plan.foundation.brief, deliverables: plan.deliverables } },
        },
        { type: "add_node", id: brandId, nodeType: "brand-kit", title: "视觉方向", position: { x: 0, y: START_Y + 320 }, metadata: { agentRunId: runId, brandKit: { ...plan.foundation.direction, approvedNodeIds: [], rejectedNodeIds: [] } } },
    ];
    const taskNodeIds = new Map(tasks.map((task, index) => [task.id, agentCanvasTaskNodeId(runId, index)]));
    const existingNodeIds = new Set(snapshotNodeMap.keys());
    // 重画任务的产物就是原节点（原位替换），不占产物行的位置。
    const layout = agentRunOutputLayout(tasks, tasks.map((task, index) => (task.type === "text" || task.replaceNodeId ? 0 : agentCanvasOutputNodeIds(runId, index, task).length)), snapshot);
    const originX = layout[0]?.originX ?? 0;
    const originY = Math.min(...layout.map((item) => item.taskY), Number.POSITIVE_INFINITY);
    ops[0]!.position = { x: originX, y: Number.isFinite(originY) ? originY : START_Y };
    ops[1]!.position = { x: originX, y: (Number.isFinite(originY) ? originY : START_Y) + 320 };
    /* 媒体任务的任务节点（画布上隐藏）在左侧工作列依次排开，不占产物行的位置 */
    let workColumnY = Number.isFinite(originY) ? originY : START_Y;

    tasks.forEach((task, index) => {
        const taskNodeId = agentCanvasTaskNodeId(runId, index);
        const targetNodeId = task.targetNodeId && existingNodeIds.has(task.targetNodeId) ? task.targetNodeId : undefined;
        const outputNodeIds = task.type === "text" ? [] : agentCanvasOutputNodeIds(runId, index, task);
        const sourceNodeIds = canvasTaskSourceNodeIds(task, existingNodeIds);
        ops.push(
            {
                type: "add_node",
                id: taskNodeId,
                nodeType: "task",
                title: task.title,
                position: layout[index]?.slotted ? { x: layout[index]!.taskX, y: layout[index]!.taskY } : { x: originX + WORK_COLUMN_X, y: (workColumnY += index ? TASK_NODE_HEIGHT + OUTPUT_GAP_X : 0) },
                metadata: {
                    agentRunId: runId,
                    agentTaskId: task.id,
                    targetNodeId,
                    model: task.model,
                    prompt: task.prompt,
                    agentTaskType: task.type,
                    agentTaskStatus: "ready",
                    agentTaskAttempts: 0,
                    agentTaskDependencies: task.dependencies,
                    agentTaskOutputNodeIds: outputNodeIds,
                },
            },
            { type: "connect_nodes", fromNodeId: briefId, toNodeId: taskNodeId },
            { type: "connect_nodes", fromNodeId: brandId, toNodeId: taskNodeId },
        );
        if (targetNodeId) ops.push({ type: "connect_nodes", fromNodeId: targetNodeId, toNodeId: taskNodeId });
        for (const dependency of task.dependencies) {
            const dependencyNodeId = taskNodeIds.get(dependency);
            if (dependencyNodeId) ops.push({ type: "connect_nodes", fromNodeId: dependencyNodeId, toNodeId: taskNodeId });
        }
        outputNodeIds.forEach((outputNodeId, copyIndex) => {
            if (outputNodeId === task.replaceNodeId) {
                // 重画：不新建节点，原节点进入生成中；archiveVersion=seed 先把当前内容记成第 1 版（之后结果到达时追加新版本）。
                ops.push(
                    { type: "update_node", id: outputNodeId, archiveVersion: "seed", metadata: { ...outputMetadata(runId, task, "loading"), agentRedrawRunId: runId } },
                    { type: "connect_nodes", fromNodeId: taskNodeId, toNodeId: outputNodeId },
                );
                return;
            }
            ops.push(
                {
                    type: "add_node",
                    id: outputNodeId,
                    nodeType: task.type,
                    title: outputNodeIds.length > 1 ? `${task.title} ${copyIndex + 1}` : task.title,
                    position: layout[index]?.outputs[copyIndex] || { x: OUTPUT_COLUMN_X + copyIndex * 380, y: START_Y + index * ROW_GAP },
                    metadata: outputMetadata(runId, task, "loading"),
                },
                { type: "connect_nodes", fromNodeId: taskNodeId, toNodeId: outputNodeId },
                ...sourceNodeIds.filter((sourceNodeId) => sourceNodeId !== outputNodeId).map((sourceNodeId) => ({ type: "connect_nodes", fromNodeId: sourceNodeId, toNodeId: outputNodeId })),
            );
        });
    });
    return ops;
}

export function taskCanvasEventOps(runId: string, index: number, task: AgentRunTask, eventType: string, childTaskId?: string) {
    if (eventType === "task.completed") return taskResultOps(runId, index, task);
    if (eventType === "task.child.completed" || eventType === "task.child.failed") return taskChildResultOps(runId, index, task, eventType, childTaskId);
    if (!new Set(["task.running", "task.created", "task.needs_review", "task.failed"]).has(eventType)) return null;
    const taskNodeId = agentCanvasTaskNodeId(runId, index);
    const nodeIds = task.type === "text" ? [] : agentCanvasOutputNodeIds(runId, index, task);
    const failed = eventType === "task.failed";
    const needsReview = eventType === "task.needs_review";
    const taskIds = task.taskIds?.length ? task.taskIds : task.taskId ? [task.taskId] : undefined;
    const partialFailure = failed && task.type !== "text" && task.childTasks?.some((child) => child.status === "completed") ? failedTaskOutputOps(runId, index, task) : null;
    const ops: Array<Record<string, unknown>> = [
        {
            type: "update_node",
            id: taskNodeId,
            metadata: {
                agentTaskStatus: failed ? "failed" : needsReview ? "needs_review" : "running",
                agentTaskAttempts: task.attempts,
                agentTaskError: failed || needsReview ? task.error : "",
                agentTaskOutputNodeIds: nodeIds,
                agentGenerationTaskIds: taskIds || [],
            },
        },
        ...(partialFailure?.ops ||
            nodeIds.map((id) => ({
                type: "update_node",
                id,
                metadata: {
                    ...outputMetadata(runId, task, failed ? "error" : needsReview ? "needs_review" : "loading"),
                    errorDetails: failed ? task.error || "生成任务失败" : needsReview ? task.error || "上游创建结果待确认" : undefined,
                    agentGenerationTaskIds: taskIds || [],
                },
            }))),
    ];
    return { nodeIds: partialFailure?.nodeIds || nodeIds, ops };
}

function taskChildResultOps(runId: string, index: number, task: AgentRunTask, eventType: string, childTaskId?: string) {
    if (task.type === "text") return null;
    const childIndex = task.childTasks?.findIndex((child) => child.id === childTaskId) ?? -1;
    const outputNodeId = childIndex >= 0 ? agentCanvasOutputNodeIds(runId, index, task)[childIndex] : undefined;
    if (!outputNodeId) return null;
    const child = task.childTasks?.[childIndex];
    const sourceNodeIds = canvasTaskSourceNodeIds(task).filter((sourceNodeId) => sourceNodeId !== outputNodeId);
    const failed = eventType === "task.child.failed";
    const replacing = outputNodeId === task.replaceNodeId;
    const completedCount = task.childTasks?.filter((item) => item.status === "completed").length || 0;
    const failedCount = task.childTasks?.filter((item) => item.status === "failed").length || 0;
    return {
        nodeIds: [outputNodeId],
        ops: [
            {
                type: "update_node",
                id: outputNodeId,
                ...(replacing && !failed ? { archiveVersion: true } : {}),
                metadata: failed
                    ? { ...outputMetadata(runId, task, "error"), errorDetails: child?.error || "生成任务失败", agentGenerationTaskIds: child?.id ? [child.id] : [] }
                    : { ...completedMediaMetadata(task, agentTaskResultItems(child?.result)[0] || {}), agentRunId: runId, agentTaskId: task.id, agentTaskType: task.type, agentGenerationTaskIds: child?.id ? [child.id] : [], ...(replacing ? { agentRedrawRunId: "" } : {}) },
            },
            {
                type: "update_node",
                id: agentCanvasTaskNodeId(runId, index),
                metadata: { agentTaskStatus: "running", agentTaskCompletedCount: completedCount, agentTaskFailedCount: failedCount },
            },
            ...sourceNodeIds.map((sourceNodeId) => ({ type: "connect_nodes", fromNodeId: sourceNodeId, toNodeId: outputNodeId })),
        ],
    };
}

export function cancelledRunCanvasOps(runId: string, tasks: AgentRunTask[]) {
    return tasks.flatMap((task, index) => {
        if (task.status !== "cancelled") return [];
        const outputNodeIds = task.type === "text" ? [] : agentCanvasOutputNodeIds(runId, index, task);
        return [
            {
                type: "update_node",
                id: agentCanvasTaskNodeId(runId, index),
                metadata: { agentTaskStatus: "cancelled", agentTaskError: "任务已取消" },
            },
            ...outputNodeIds.map((id) => ({
                type: "update_node",
                id,
                // 重画取消：原节点内容没动，恢复成正常展示。
                metadata: id === task.replaceNodeId ? { status: "success", agentTaskStatus: "cancelled", errorDetails: "", agentRedrawRunId: "" } : { status: "cancelled", agentTaskStatus: "cancelled", errorDetails: "任务已取消" },
            })),
        ];
    });
}

export function taskResultOps(runId: string, index: number, task: AgentRunTask) {
    const taskNodeId = agentCanvasTaskNodeId(runId, index);
    const results = agentTaskResultItems(task.result);
    if (task.type === "text" && task.targetNodeId) {
        const content = String(results[0]?.content || "").trim();
        const nodeIds = [task.targetNodeId];
        return {
            nodeIds,
            ops: [
                { type: "update_node", id: task.targetNodeId, metadata: { content, prompt: content, status: "success", agentRunId: runId } },
                { type: "select_nodes", ids: nodeIds },
            ],
        };
    }

    const plannedNodeIds = agentCanvasOutputNodeIds(runId, index, task);
    const nodeIds = results.map((_, resultIndex) => agentCanvasResultNodeId(runId, index, task, resultIndex));
    const allSourceNodeIds = canvasTaskSourceNodeIds(task);
    const ops: Array<Record<string, unknown>> = results.flatMap((record, resultIndex) => {
        const outputNodeId = nodeIds[resultIndex];
        const sourceNodeIds = allSourceNodeIds.filter((sourceNodeId) => sourceNodeId !== outputNodeId);
        const replacing = outputNodeId === task.replaceNodeId;
        const metadata = task.type === "text" ? { content: String(record.content || ""), status: "success" } : completedMediaMetadata(task, record);
        const nodeOp =
            task.type === "text"
                ? {
                      type: "add_node",
                      id: outputNodeId,
                      nodeType: task.type,
                      title: results.length > 1 ? `${task.title} ${resultIndex + 1}` : task.title,
                      position: { x: OUTPUT_COLUMN_X + resultIndex * 380, y: START_Y + index * ROW_GAP },
                      // 浏览器按任务节点的实际位置摆放（任务节点在已有内容下方时，文本结果跟着它走）；position 只是写回兜底。
                      placeNear: { nodeId: agentCanvasTaskNodeId(runId, index), dx: resultIndex * (340 + OUTPUT_GAP_X), dy: 0 },
                      metadata: { ...metadata, agentRunId: runId, agentTaskId: task.id, agentTaskType: task.type },
                  }
                : plannedNodeIds.includes(outputNodeId)
                  ? {
                        type: "update_node",
                        id: outputNodeId,
                        // 重画保留原节点名（用户可能改过名）；新内容追加为最新版本。
                        ...(replacing ? { archiveVersion: true } : { patch: { title: results.length > 1 ? `${task.title} ${resultIndex + 1}` : task.title } }),
                        metadata: { ...metadata, agentRunId: runId, agentTaskId: task.id, agentTaskType: task.type, agentGenerationTaskIds: task.taskIds?.length ? task.taskIds : task.taskId ? [task.taskId] : [], ...(replacing ? { agentRedrawRunId: "" } : {}) },
                    }
                  : {
                        type: "add_node",
                        id: outputNodeId,
                        nodeType: task.type,
                        title: `${task.title} ${resultIndex + 1}`,
                        position: { x: OUTPUT_COLUMN_X + resultIndex * 380, y: START_Y + index * ROW_GAP },
                        metadata: { ...metadata, agentRunId: runId, agentTaskId: task.id, agentTaskType: task.type, agentGenerationTaskIds: task.taskIds?.length ? task.taskIds : task.taskId ? [task.taskId] : [] },
                    };
        return [nodeOp, { type: "connect_nodes", fromNodeId: taskNodeId, toNodeId: outputNodeId }, ...sourceNodeIds.map((sourceNodeId) => ({ type: "connect_nodes", fromNodeId: sourceNodeId, toNodeId: outputNodeId }))];
    });
    ops.push({ type: "update_node", id: taskNodeId, metadata: { agentTaskStatus: "completed", agentTaskOutputNodeIds: nodeIds, agentTaskAttempts: task.attempts, agentTaskError: "" } });
    // 不再自动选中新文本结果：选中会把它变成下一句话的引用（输入框上方冒出一个引用标签），用户并没要求。
    return { nodeIds, ops };
}

function outputMetadata(runId: string, task: AgentRunTask, status: "loading" | "needs_review" | "error") {
    return {
        agentRunId: runId,
        agentTaskId: task.id,
        agentTaskType: task.type,
        model: task.model,
        // 产物节点上展示 / 可编辑的提示词：去掉内部上下文块（实测重画后节点提示词里露出「基于画布已有节点进行局部修改」「使用本轮画布引用」）。
        prompt: cleanCanvasNodePrompt(task.prompt) || task.prompt,
        size: task.ratio,
        quality: task.quality,
        count: task.count,
        seconds: task.seconds ? String(task.seconds) : undefined,
        audioVoice: task.voice,
        audioFormat: task.format,
        status,
        errorDetails: "",
    };
}

function completedMediaMetadata(task: AgentRunTask, record: Record<string, unknown>) {
    const content = [record.serverUrl, record.dataUrl, record.remoteUrl, record.url].find((item) => typeof item === "string" && item.trim());
    return {
        content: typeof content === "string" ? content : "",
        storageKey: text(record.storageKey),
        remoteUrl: text(record.remoteUrl) || (typeof record.url === "string" && /^https?:\/\//i.test(record.url) ? record.url : undefined),
        serverUrl: text(record.serverUrl) || (typeof record.url === "string" && !/^https?:\/\//i.test(record.url) ? record.url : undefined),
        mimeType: text(record.mimeType),
        naturalWidth: positiveNumber(record.width),
        naturalHeight: positiveNumber(record.height),
        bytes: positiveNumber(record.bytes),
        durationMs: positiveNumber(record.durationMs),
        size: task.ratio,
        status: "success",
        errorDetails: "",
    };
}

function positiveNumber(value: unknown) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : undefined;
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() || undefined : undefined;
}

function failedTaskOutputOps(runId: string, index: number, task: AgentRunTask) {
    const plannedCount = agentCanvasOutputNodeIds(runId, index, task).length;
    const entries: Array<{ status: "completed"; result: Record<string, unknown>; taskId: string } | { status: "failed"; error: string; taskId: string }> = [];
    for (const child of task.childTasks || []) {
        if (child.status === "completed") entries.push(...agentTaskResultItems(child.result).map((result) => ({ status: "completed" as const, result, taskId: child.id })));
        else entries.push({ status: "failed", error: child.error || task.error || "生成任务失败", taskId: child.id });
    }
    const missingChildren = Math.max(0, plannedCount - (task.childTasks?.length || 0));
    entries.push(...Array.from({ length: missingChildren }, () => ({ status: "failed" as const, error: task.error || "生成任务失败", taskId: "" })));
    const nodeIds = entries.map((_, resultIndex) => agentCanvasResultNodeId(runId, index, task, resultIndex));
    const allSourceNodeIds = canvasTaskSourceNodeIds(task);
    const ops = entries.flatMap((entry, resultIndex) => {
        const id = nodeIds[resultIndex];
        const sourceNodeIds = allSourceNodeIds.filter((sourceNodeId) => sourceNodeId !== id);
        const replacing = id === task.replaceNodeId;
        const metadata =
            entry.status === "completed"
                ? { ...completedMediaMetadata(task, entry.result), agentRunId: runId, agentTaskId: task.id, agentTaskType: task.type, agentGenerationTaskIds: entry.taskId ? [entry.taskId] : [], ...(replacing ? { agentRedrawRunId: "" } : {}) }
                : { ...outputMetadata(runId, task, "error"), errorDetails: entry.error, agentGenerationTaskIds: entry.taskId ? [entry.taskId] : [] };
        const nodeOp =
            resultIndex < plannedCount
                ? { type: "update_node", id, ...(replacing ? (entry.status === "completed" ? { archiveVersion: true } : {}) : { patch: { title: entries.length > 1 ? `${task.title} ${resultIndex + 1}` : task.title } }), metadata }
                : { type: "add_node", id, nodeType: task.type, title: `${task.title} ${resultIndex + 1}`, position: { x: OUTPUT_COLUMN_X + resultIndex * 380, y: START_Y + index * ROW_GAP }, metadata };
        return [nodeOp, { type: "connect_nodes", fromNodeId: agentCanvasTaskNodeId(runId, index), toNodeId: id }, ...sourceNodeIds.map((sourceNodeId) => ({ type: "connect_nodes", fromNodeId: sourceNodeId, toNodeId: id }))];
    });
    return { nodeIds, ops };
}
