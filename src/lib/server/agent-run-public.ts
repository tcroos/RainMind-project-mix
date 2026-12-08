import { isVideoWorkflowStage, normalizeVideoWorkflowShots, publicVideoWorkflow, VIDEO_WORKFLOW_STAGE_LABELS } from "./agent-video-workflow";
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
        deleteConfirmation: run.deleteConfirmation ? { digest: run.deleteConfirmation.digest, message: run.deleteConfirmation.message, nodes: run.deleteConfirmation.nodes.map(({ title, type, ref, action }) => ({ title, type, ...(ref ? { ref } : {}), ...(action === "overwrite" ? { action } : {}) })) } : undefined,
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
        ...(publicPendingQuestion(run) ? { pendingQuestion: publicPendingQuestion(run) } : {}),
        ...(run.videoWorkflow ? { videoWorkflow: publicVideoWorkflow(run.videoWorkflow, run.status === "completed" ? (run.videoWorkflow.nextStage ?? null) : run.videoWorkflow.stage) } : {}),
        ...(run.budget ? { budget: { limitPoints: run.budget.limitPoints, source: run.budget.source } } : {}),
        ...(run.budgetConfirmation ? { budgetConfirmation: { ...run.budgetConfirmation } } : {}),
        ...(run.usage ? { usage: publicAgentRunUsage(run) } : {}),
        ...(run.surface === "canvas" ? { canvasJournalNodeCount: run.canvasJournal?.nodes.length || 0 } : {}),
        ...(run.canvasUndo ? { canvasUndo: { at: run.canvasUndo.at, mode: run.canvasUndo.mode, revertedCount: run.canvasUndo.revertedNodeIds.length, conflicts: run.canvasUndo.conflicts.slice(0, 20).map(({ title, reason }) => ({ title, reason })) } } : {}),
        timings: run.timings,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
    };
}

/** 用量的同步部分（文本 token 与积分、规划时的预计）；生成任务积分由 GET 详情接口汇总后覆盖。 */
export function publicAgentRunUsage(run: Pick<AgentRun, "usage" | "budget">) {
    const usage = run.usage!;
    return {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        ...(usage.estimatedTokens ? { estimatedTokens: true } : {}),
        textPoints: usage.textPoints,
        spentPoints: usage.textPoints,
        ...(usage.estimatedTaskPoints !== undefined ? { estimatedPoints: Number((usage.textPoints + usage.estimatedTaskPoints).toFixed(2)) } : {}),
        ...(run.budget?.limitPoints ? { budgetPoints: run.budget.limitPoints } : {}),
    };
}

/** 正在等用户回答的反问（刷新后面板据此恢复问答卡片）。 */
export function publicPendingQuestion(run: Pick<AgentRun, "questions">) {
    const question = [...(run.questions || [])].reverse().find((item) => !item.answeredAt && !item.timedOut);
    return question ? { id: question.id, questions: publicQuestionItems(question.questions), expiresAt: question.expiresAt } : undefined;
}

function publicQuestionItems(value: unknown) {
    return arrayValue(value)
        .map(recordValue)
        .filter((item) => textValue(item.id) && textValue(item.question))
        .slice(0, 3)
        .map((item) => {
            const options = arrayValue(item.options).map(textValue).filter(Boolean).slice(0, 6).map((option) => clip(option, 40));
            const choices = arrayValue(item.choices)
                .map(recordValue)
                .filter((choice) => textValue(choice.label))
                .slice(0, 6)
                .map((choice) => ({ label: clip(textValue(choice.label), 40), ...(textValue(choice.description) ? { description: clip(textValue(choice.description), 80) } : {}), ...(choice.recommended === true ? { recommended: true } : {}) }));
            const shots = normalizeVideoWorkflowShots(item.shots);
            return {
                id: clip(textValue(item.id), 24),
                question: clip(textValue(item.question), 200),
                ...(options.length ? { options } : {}),
                ...(choices.length ? { choices } : {}),
                ...(item.multiSelect === true ? { multiSelect: true } : {}),
                ...(isVideoWorkflowStage(item.stage) ? { stage: item.stage, stageLabel: VIDEO_WORKFLOW_STAGE_LABELS[item.stage] } : {}),
                ...(shots.length ? { shots } : {}),
            };
        });
}

/** 回答的公开形态：文字 + 回答方式（你来定 / 剩下的你定）+ 分镜镜数。 */
function publicQuestionAnswers(value: unknown) {
    return arrayValue(value)
        .map(recordValue)
        .filter((item) => textValue(item.id) && textValue(item.answer))
        .slice(0, 3)
        .map((item) => ({
            id: clip(textValue(item.id), 24),
            answer: clip(textValue(item.answer), 500),
            ...(item.mode === "delegate" || item.mode === "autopilot" ? { mode: item.mode } : {}),
            ...(arrayValue(item.shots).length ? { shotCount: arrayValue(item.shots).length } : {}),
        }));
}

function publicAutoApproved(value: unknown) {
    const data = recordValue(value);
    const points = Number(data.points);
    const maxAutoPoints = Number(data.maxAutoPoints);
    return Number.isFinite(points) && Number.isFinite(maxAutoPoints) ? { points, maxAutoPoints } : undefined;
}

export function publicAgentRunSnapshot(run: AgentRun) {
    const value = publicAgentRun(run);
    return { id: value.id, status: value.status, tasks: value.tasks, videoQuoteDigest: value.videoQuoteDigest, deleteConfirmation: value.deleteConfirmation, ...(value.budgetConfirmation ? { budgetConfirmation: value.budgetConfirmation } : {}), videoQuoteTotalPoints: value.videoQuoteTotalPoints, videoQuotes: value.videoQuotes, cancellation: value.cancellation, timings: value.timings, updatedAt: value.updatedAt };
}

export function publicAgentRunEvent(event: CreativeRunEvent): CreativeRunEvent {
    if (event.type.startsWith("run.planning.")) return { ...event, data: publicPlanningEventData(event.type, event.data) };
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
        return { ...event, data: { ...(textValue(data.reply) ? { reply: textValue(data.reply) } : {}), ...(data.deleteConfirmed === true ? { deleteConfirmed: true } : {}), ...(data.quoteConfirmed === true ? { quoteConfirmed: true } : {}), ...(data.budgetConfirmed === true ? { budgetConfirmed: true } : {}), ...(publicAutoApproved(data.autoApproved) ? { autoApproved: publicAutoApproved(data.autoApproved) } : {}), ...(decisions.length ? { decisions } : {}), ops: publicCanvasOps(arrayValue(data.ops)) } };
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
                    return { title: textValue(item.title), type: textValue(item.type), ...(textValue(item.ref) ? { ref: textValue(item.ref) } : {}), ...(item.action === "overwrite" ? { action: "overwrite" } : {}) };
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
        // 并行分路追加的一致性要求（LANE_CONSISTENCY_MARKER）。
        "\n\n分路一致性要求：",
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

/**
 * 规划过程事件的公开形态（白名单）：
 * - thinking：模型真实返回的推理增量（服务端已合并节流、抹掉与提示词逐字相同的片段），单条 ≤2000 字；
 * - tool_call / tool_result：只读工具名 + 简短摘要，不含节点原文与工具结果原文；
 * - plan_item / plan_draft_reset：计划草稿条目（类型、标题/提示词前 80 字、序号）。
 * 其余 run.planning.*（如 repairing 的校验细节）一律不下发 data；任何计费、Skill 正文、系统提示词字段都不会出现在这里。
 */
export function publicPlanningEventData(type: string, value: unknown) {
    const data = recordValue(value);
    const round = Number.isInteger(data.round) && (data.round as number) >= 0 ? { round: data.round as number } : {};
    if (type === "run.planning.thinking") {
        const text = typeof data.text === "string" ? data.text.slice(0, 2000) : "";
        return text ? { text, ...round } : undefined;
    }
    if (type === "run.planning.tool_call" || type === "run.planning.tool_result") {
        const name = PUBLIC_PLANNER_TOOLS.has(textValue(data.name)) ? textValue(data.name) : "tool";
        return {
            id: clip(textValue(data.id), 80),
            name,
            summary: clip(textValue(data.summary), type === "run.planning.tool_call" ? 120 : 160),
            ...(type === "run.planning.tool_result" ? { ok: data.ok === true } : {}),
            ...round,
        };
    }
    if (type === "run.planning.steer") {
        const status = textValue(data.status) === "applied" ? "applied" : "queued";
        const ids = Array.isArray(data.ids) ? data.ids.map(textValue).filter(Boolean).slice(0, 10).map((id) => clip(id, 40)) : undefined;
        return { status, ...(textValue(data.id) ? { id: clip(textValue(data.id), 40) } : {}), ...(ids ? { ids } : {}), ...(status === "queued" ? { text: clip(textValue(data.text), 1000) } : {}) };
    }
    if (type === "run.planning.question") {
        const status = ["pending", "answered", "skipped", "timeout"].includes(textValue(data.status)) ? textValue(data.status) : "pending";
        const answers = publicQuestionAnswers(data.answers);
        return {
            id: clip(textValue(data.id), 40),
            status,
            ...(status === "pending" ? { questions: publicQuestionItems(data.questions), ...(Number.isFinite(Number(data.expiresAt)) ? { expiresAt: Number(data.expiresAt) } : {}) } : {}),
            ...(answers.length ? { answers } : {}),
            ...(Array.isArray(data.steerIds) ? { steerIds: data.steerIds.map(textValue).filter(Boolean).slice(0, 10) } : {}),
        };
    }
    if (type === "run.planning.plan_item") return publicPlanDraftItem(data) ? { ...publicPlanDraftItem(data)!, ...round } : undefined;
    if (type === "run.planning.plan_draft_reset") {
        const reason = ["observation", "repair", "failover", "final", "steer"].includes(textValue(data.reason)) ? textValue(data.reason) : "observation";
        const items = Array.isArray(data.items) ? data.items.map(recordValue).map(publicPlanDraftItem).filter(Boolean).slice(0, 30) : undefined;
        return { reason, ...(items ? { items } : {}), ...round };
    }
    return undefined;
}

const PUBLIC_PLANNER_TOOLS = new Set(["read_canvas", "read_nodes", "view_images", "ask_user"]);
const PLAN_DRAFT_KINDS = new Set(["decision", "deliverable", "canvasAction"]);

function publicPlanDraftItem(item: Record<string, unknown>) {
    const kind = textValue(item.kind);
    const title = clip(textValue(item.title), 80);
    const index = Number(item.index);
    if (!PLAN_DRAFT_KINDS.has(kind) || !title || !Number.isInteger(index) || index < 0) return undefined;
    return { kind, index, title, ...(textValue(item.type) ? { type: clip(textValue(item.type), 24) } : {}) };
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
