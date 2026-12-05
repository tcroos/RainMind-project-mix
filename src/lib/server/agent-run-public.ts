import type { CreativeRunEvent } from "@/lib/creative-runtime-contract";
import { toSafeGenerationErrorMessage } from "./generation-errors";
import type { AgentRun, AgentRunTask } from "./agent-run-store";

export function publicAgentRun(run: AgentRun) {
    return {
        id: run.id,
        conversationId: run.conversationId,
        inputMessageId: run.inputMessageId,
        assistantMessageId: run.assistantMessageId,
        surface: run.surface,
        projectId: run.projectId,
        status: run.status,
        prompt: run.publicPrompt || run.prompt,
        referencedAssetIds: run.referencedAssetIds || [],
        selectedSkillIds: run.selectedSkillIds,
        requestedModelIds: run.requestedModelIds,
        generationPreferences: run.generationPreferences,
        videoQuoteDigest: run.videoQuoteDigest,
        deleteConfirmation: run.deleteConfirmation ? { digest: run.deleteConfirmation.digest, message: run.deleteConfirmation.message, nodes: run.deleteConfirmation.nodes.map(({ title, type, ref }) => ({ title, type, ...(ref ? { ref } : {}) })) } : undefined,
        videoQuoteTotalPoints: Number((run.tasks || []).flatMap((task) => task.videoQuotes || []).reduce((sum, item) => sum + item.quote.points, 0).toFixed(2)),
        videoQuotes: (run.tasks || []).flatMap((task) => (task.videoQuotes || []).map(({ copyIndex, quote }) => ({
            targetId: quote.targetId || "",
            taskId: task.id,
            copyIndex,
            title: task.title,
            model: task.model || "",
            outputSeconds: quote.outputSeconds,
            referenceSeconds: quote.referenceSeconds,
            totalSeconds: quote.totalSeconds,
            points: quote.points,
        }))),
        assetIds: run.assetIds || [],
        ...(run.decisions?.length ? { decisions: publicAgentRunDecisions(run.decisions) } : {}),
        tasks: (run.tasks || []).map(publicAgentRunTask),
        cancellation: run.cancellation ? { pendingCount: run.cancellation.pendingChildTaskIds.length } : undefined,
        ...(run.imageToolResults?.length
            ? { imageToolResults: run.imageToolResults.map(({ nodeId, tool, status, error, reportedAt }) => ({ nodeId, tool, status, ...(error ? { error: clip(toSafeGenerationErrorMessage(error, "图像工具执行失败"), 200) } : {}), reportedAt })) }
            : {}),
        ...(run.correctionRound ? { correctionRound: run.correctionRound } : {}),
        timings: run.timings,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
    };
}

export function publicAgentRunSnapshot(run: AgentRun) {
    const value = publicAgentRun(run);
    return { id: value.id, status: value.status, tasks: value.tasks, videoQuoteDigest: value.videoQuoteDigest, deleteConfirmation: value.deleteConfirmation, videoQuoteTotalPoints: value.videoQuoteTotalPoints, videoQuotes: value.videoQuotes, cancellation: value.cancellation, timings: value.timings, updatedAt: value.updatedAt };
}

export function publicAgentRunEvent(event: CreativeRunEvent): CreativeRunEvent {
    if (event.type.startsWith("run.planning.")) return { ...event, data: undefined };
    // 复盘只放行给用户看的结论：summary（≤200 字）+ 最多 3 条 issues[].message；correction、taskId、评分等内部字段不下发。
    if (event.type === "run.review.needs_revision") return { ...event, data: publicReviewSuggestion(recordValue(event.data).review) };
    // 自纠偏：告诉用户「复盘发现问题、正在按建议重做 N 项」，同样只给结论，不下发修正提示词与任务内部字段。
    if (event.type === "run.review.correcting") {
        const data = recordValue(event.data);
        const suggestion = publicReviewSuggestion(data.review);
        const round = Number(data.round);
        return { ...event, data: { ...(suggestion || { issues: [] }), taskCount: arrayValue(data.taskIds).length, ...(Number.isFinite(round) && round > 0 ? { round } : {}) } };
    }
    if (event.type.startsWith("run.review.")) return { ...event, data: undefined };
    if (event.type === "run.image_tool.reported") {
        const data = recordValue(event.data);
        const status = textValue(data.status);
        return { ...event, data: { tool: textValue(data.tool), nodeId: textValue(data.nodeId), status, ...(status === "failed" && textValue(data.error) ? { error: clip(toSafeGenerationErrorMessage(textValue(data.error), "图像工具执行失败"), 200) } : {}) } };
    }
    if (event.type === "run.cancel.pending") return { ...event, data: { pendingCount: arrayValue(recordValue(event.data).pendingTaskIds).length } };
    if (event.type === "canvas.ops") {
        const data = recordValue(event.data);
        const decisions = publicAgentRunDecisions(arrayValue(data.decisions));
        return { ...event, data: { ...(textValue(data.reply) ? { reply: textValue(data.reply) } : {}), ...(data.deleteConfirmed === true ? { deleteConfirmed: true } : {}), ...(decisions.length ? { decisions } : {}), ops: publicCanvasOps(arrayValue(data.ops)) } };
    }
    if (event.type === "run.delete_confirmation_required") {
        const data = recordValue(event.data);
        return {
            ...event,
            data: {
                deleteDigest: textValue(data.deleteDigest),
                message: textValue(data.message),
                ...(textValue(data.quoteDigest) ? { quoteDigest: textValue(data.quoteDigest) } : {}),
                ...(textValue(data.reply) ? { reply: textValue(data.reply) } : {}),
                nodes: arrayValue(data.nodes).map((node) => {
                    const item = recordValue(node);
                    return { title: textValue(item.title), type: textValue(item.type), ...(textValue(item.ref) ? { ref: textValue(item.ref) } : {}) };
                }),
            },
        };
    }
    return event;
}

function publicAgentRunTask(task: AgentRunTask) {
    const optimizedPrompt = task.optimizedPrompt?.trim() || publicPromptFromExecutionPrompt(task.prompt);
    return {
        id: task.id,
        title: task.title,
        type: task.type,
        model: task.model,
        optimizedPrompt: optimizedPrompt || undefined,
        ratio: task.ratio,
        quality: task.quality,
        seconds: task.seconds,
        voice: task.voice,
        format: task.format,
        generateAudio: task.generateAudio,
        watermark: task.watermark,
        speed: task.speed,
        count: task.count,
        status: task.status,
        error: task.error ? toSafeGenerationErrorMessage(task.error, "生成任务失败") : undefined,
    };
}

function publicPromptFromExecutionPrompt(prompt: string | undefined) {
    if (!prompt) return "";
    const markers = [
        "\n\n统一创作约束：",
        "\n\n执行以下已选 Skill 约束：",
        "\n\n严格输出要求：",
        "\n\n基于画布已有节点进行局部修改：",
        "\n\n使用已引用创作资产：",
        "\n\n请保持与以下已完成产物一致，并将依赖媒体作为真实生成参考：",
        // 执行阶段自纠偏追加的修正段落（REVIEW_CORRECTION_MARKER）。
        "\n\n复盘修正要求：",
        // 历史记录兼容：直选模型模式在 2026-12-03 之前会拼该段内部上下文，新运行不再拼。
        "\n\n以下为内部执行上下文，只用于理解连续创作关系和指代；",
    ];
    const boundary = markers.reduce((earliest, marker) => {
        const index = prompt.indexOf(marker);
        return index >= 0 && (earliest < 0 || index < earliest) ? index : earliest;
    }, -1);
    return boundary >= 0 ? prompt.slice(0, boundary).trim() : "";
}

function publicCanvasOps(value: unknown[]) {
    const ops = value.map(recordValue);
    const internalNodeIds = new Set(ops.flatMap((op) => (op.type === "add_node" && (op.nodeType === "brief" || op.nodeType === "brand-kit") && typeof op.id === "string" ? [op.id] : [])));
    return ops
        .filter((op) => {
            if (typeof op.id === "string" && internalNodeIds.has(op.id)) return false;
            if (op.type === "connect_nodes" && ((typeof op.fromNodeId === "string" && internalNodeIds.has(op.fromNodeId)) || (typeof op.toNodeId === "string" && internalNodeIds.has(op.toNodeId)))) return false;
            return true;
        })
        .map((op) => {
            const metadata = recordValue(op.metadata);
            if (!Object.keys(metadata).length) return op;
            const { prompt: _prompt, agentBrief: _agentBrief, brandKit: _brandKit, foundation: _foundation, review: _review, resolvedPrompt: _resolvedPrompt, ...publicMetadata } = metadata;
            return { ...op, metadata: publicMetadata };
        });
}

/** 决策摘要公开形态：最多 6 条，只留 label / value / reason，reason 截到 80 字。 */
export function publicAgentRunDecisions(value: unknown[]) {
    return value
        .map(recordValue)
        .filter((item) => textValue(item.label) && textValue(item.value))
        .slice(0, 6)
        .map((item) => ({ label: clip(textValue(item.label), 40), value: clip(textValue(item.value), 80), ...(textValue(item.reason) ? { reason: clip(textValue(item.reason), 80) } : {}) }));
}

function publicReviewSuggestion(value: unknown) {
    const review = recordValue(value);
    const summary = clip(textValue(review.summary), 200);
    const issues = arrayValue(review.issues)
        .map((issue) => clip(textValue(recordValue(issue).message), 200))
        .filter(Boolean)
        .slice(0, 3)
        .map((message) => ({ message }));
    return summary || issues.length ? { ...(summary ? { summary } : {}), issues } : undefined;
}

function clip(value: string, max: number) {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function recordValue(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function arrayValue(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function textValue(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
