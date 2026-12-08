import { nanoid } from "nanoid";
import type { CreativeFoundation, CreativeReview } from "@/lib/creative-agent-contract";
import { CreativeRuntimeInputError, type CreativeGenerationPreferences, type CreativeProjectHandoffPlan, type CreativeRunRequest, type CreativeSurface } from "@/lib/creative-runtime-contract";
import { videoFrameAssetIds, type VideoReferenceRole } from "@/lib/video-reference-contract";
import { createCreativeRunBundle, getCreativeAssetsByIds, getCreativeRunByClientRequestId, mutateCreativeRun } from "./creative-runtime-store";
import { getStoredGenerationTask, queryStoredGenerationTasks } from "./generation-task-store";
import { cancelledRunCanvasOps, taskCanvasEventOps } from "./agent-run-canvas-ops";
import { agentRequirementAcknowledgement } from "@/lib/agent-requirement-acknowledgement";
import { agentTaskCompletionMessage } from "./agent-run-messages";
import type { AgentRunPlannerAudit } from "./agent-run-audit";
import { AGENT_REQUEST_SCHEMA } from "./agent-prompt-json";
import { canvasFullReadSnapshot, normalizeAgentRunCanvasSnapshot, selectedCanvasNodeIds } from "./agent-run-canvas-snapshot";
import { getDramaProject } from "./drama-project-store";
import type { VideoGenerationQuote } from "@/lib/video-generation-quote";
import type { VideoWorkflowShot, VideoWorkflowStage, VideoWorkflowState } from "./agent-video-workflow";
import type { CanvasAgentRunJournal } from "@/lib/canvas-agent-run-journal";
import type { PlanningLoopCheckpoint } from "./agent-planning-loop";

export type AgentRunStatus = "planning" | "running" | "awaiting_confirmation" | "paused" | "completed" | "failed" | "cancelled";
export type AgentRunReviewStatus = "review_pending" | "reviewing" | "review_completed" | "review_unavailable";
export type AgentRunFailureStage = "planning" | "task_execution" | "refund";
export type AgentRunSteer = { id: string; text: string; createdAt: number; appliedAt?: number };
/** 结构化候选：模型现场生成的选项（短标签 + 可选一句说明 + 是否推荐）。 */
export type AgentRunQuestionChoice = { label: string; description?: string; recommended?: boolean };
export type AgentRunQuestionItem = {
    id: string;
    question: string;
    /** 旧形态：纯文本候选（结构化候选的 label 也会同步写在这里，兼容只认 options 的旧前端）。 */
    options?: string[];
    choices?: AgentRunQuestionChoice[];
    multiSelect?: boolean;
    /** 视频引导工作流的阶段（定方向 / 故事梗概 / …），前端用于标注。 */
    stage?: VideoWorkflowStage;
    /** 分镜编辑：模型给出的分镜，用户在卡片里改时长、增删镜头后作为回答交回。 */
    shots?: VideoWorkflowShot[];
};
/** 回答方式：选项或自填（默认）；delegate=这个问题你来定；autopilot=剩下的你定。 */
export type AgentRunQuestionAnswer = { id: string; answer: string; mode?: "delegate" | "autopilot"; shots?: VideoWorkflowShot[] };
export type AgentRunQuestion = {
    id: string;
    questions: AgentRunQuestionItem[];
    askedAt: number;
    expiresAt: number;
    answeredAt?: number;
    answers?: AgentRunQuestionAnswer[];
    /** 用户选择跳过：交给模型自行判断。 */
    skipped?: boolean;
    timedOut?: boolean;
    /** 发起提问的 ask_user 工具调用 id：服务重启后续跑时据此接着等同一个问题，不重复提问。 */
    toolCallId?: string;
};

/**
 * 规划检查点（见 agent-planning-loop.ts 的 PlanningLoopCheckpoint）：只在同一规划输入（digest）、同一渠道与模型下续用；
 * 计划落库后不再使用（有任务的 run 恢复时直接继续执行任务）。
 */
export type AgentRunPlanningCheckpoint = { digest: string; channelId: string; upstreamModel: string; savedAt: number; /** 开始规划时补进输入的交互上下文（之前的插话与回答），续跑时原样复用。 */ interaction?: string; loop: PlanningLoopCheckpoint };
export type AgentRunCandidateFailure = { channelId: string; upstreamModel: string; error: string; /** 上游原文摘录（≤500 字，仅服务端 / 管理排查用，不进公开层） */ rawExcerpt?: string };
export type AgentRunReference = {
    assetId?: string;
    nodeId?: string;
    sourceTaskId?: string;
    url: string;
    type: "image" | "video" | "audio";
    role?: VideoReferenceRole;
};
export type AgentRunChildTask = {
    id: string;
    status: "pending" | "needs_review" | "completed" | "failed" | "cancelled";
    attempt: number;
    copyIndex?: number;
    result?: unknown;
    error?: string;
};
export type AgentRunTask = {
    id: string;
    targetNodeId?: string;
    /** 重画：结果原位替换这个已有节点（旧内容进节点版本，可切回），不再在旁边新建产物节点。 */
    replaceNodeId?: string;
    referenceAssetId?: string;
    referenceUrl?: string;
    referenceType?: "image" | "video" | "audio";
    references?: AgentRunReference[];
    title: string;
    type: "text" | "image" | "video" | "audio";
    model?: string;
    optimizedPrompt?: string;
    /** 规划引用的用户原话键（current / history-N），服务端回填原文到 sourcePrompt。 */
    sourcePromptId?: string;
    sourcePrompt?: string;
    promptStrategy?: "keep" | "optimize";
    /** 配音声音风格说明（不朗读）。 */
    voiceStyle?: string;
    prompt: string;
    count: number;
    ratio?: string;
    quality?: string;
    sizeMode?: "auto" | "ratio" | "custom";
    resolution?: string;
    style?: string;
    outputFormat?: string;
    background?: "auto" | "opaque" | "transparent";
    moderation?: string;
    responseFormat?: "url" | "b64_json";
    seconds?: number;
    voice?: string;
    format?: string;
    generateAudio?: boolean;
    watermark?: boolean;
    speed?: number;
    dependencies: string[];
    status: "ready" | "running" | "needs_review" | "completed" | "failed" | "cancelled";
    attempts: number;
    taskId?: string;
    taskIds?: string[];
    childTasks?: AgentRunChildTask[];
    videoQuotes?: Array<{ copyIndex: number; quote: VideoGenerationQuote }>;
    assetIds?: string[];
    result?: unknown;
    error?: string;
    /** 并行分路（见 agent-run-lanes.ts）：多镜头 / 批量图片阶段每个任务一路，带本路阶段与重试次数，时间线据此画分路卡。 */
    lane?: AgentRunTaskLane;
    /** 生成后的看图自检（见 agent-run-self-check.ts）：是否符合分镜 / 简报，问题与修正建议。 */
    selfCheck?: AgentRunTaskSelfCheck;
};
export type AgentRunTaskLane = {
    /** 分路编号（= 计划顺序，从 0 起）。 */
    index: number;
    /** 本次并行的总路数与并发上限。 */
    total: number;
    concurrency: number;
    phase: "queued" | "refine" | "generate" | "check" | "retry" | "done" | "failed";
    /** 本路自动重试次数（失败重试 + 自检重画）。 */
    retries: number;
};
export type AgentRunTaskSelfCheck = {
    status: "passed" | "failed" | "skipped";
    /** 给用户看的问题（中文短句，≤3 条）。 */
    issues: string[];
    /** 重画时追加到提示词的修正要求。 */
    correction?: string;
    /** 第几轮自检（重画后会再检一次）。 */
    round: number;
    /** 没有执行时的原因（模型不能看图 / 取不到画面…）。 */
    reason?: string;
};
/** 每个会话的风险策略：costly（计价生成）是否在阈值内自动执行，不弹报价确认。 */
export type AgentRunRiskPolicy = { autoExecuteCostly: boolean; maxAutoPoints: number };
export type AgentRun = {
    id: string;
    userId: string;
    conversationId: string;
    clientRequestId: string;
    surface: CreativeSurface;
    projectId?: string;
    inputMessageId: string;
    assistantMessageId: string;
    prompt: string;
    publicPrompt?: string;
    snapshot?: unknown;
    /**
     * 画布：提交时的完整快照（有选区时 snapshot 只给选区外节点留轮廓；这里保留全部节点文本），只给规划阶段的只读工具
     * （read_canvas / read_nodes / view_images）查询，不进规划上下文预算。无选区时与 snapshot 相同，不重复存储。
     */
    canvasReadSnapshot?: unknown;
    referencedAssetIds: string[];
    selectedSkillIds?: string[];
    requestedModelIds?: string[];
    /** 本轮指定的规划（对话）模型；不填用后台默认文本模型。只影响规划，不影响生成模型。 */
    plannerModelId?: string;
    /** 明确要求绕过智能规划、按原话直接用 requestedModelIds 生成（旧「直选模型」语义）。 */
    bypassPlanning?: boolean;
    requestedImageSize?: string;
    generationPreferences?: CreativeGenerationPreferences;
    /** 会话级「自动执行」：计价任务合计不超过阈值时跳过报价确认（删除 / 覆盖等破坏性操作始终要确认）。 */
    riskPolicy?: AgentRunRiskPolicy;
    videoQuoteDigest?: string;
    /**
     * Canvas plan ops held back while the run waits for video quote confirmation. They are emitted as the
     * `canvas.ops` event when the quote is confirmed, so the canvas gets its output placeholders before results land.
     */
    pendingCanvasPlan?: { ops: Array<Record<string, unknown>>; reply?: string };
    /**
     * 规划里含破坏性操作（删除节点 / 覆盖用户自己节点的内容）：服务端强制二次确认，确认前所有画布操作暂存在 pendingCanvasPlan。
     * nodes[].action 缺省为 delete（旧数据）。
     */
    deleteConfirmation?: { digest: string; nodes: Array<{ id: string; ref?: string; title: string; type: string; action?: "delete" | "overwrite" }>; message: string };
    assetIds: string[];
    status: AgentRunStatus;
    executionId?: string;
    tasks: AgentRunTask[];
    foundation?: CreativeFoundation;
    /** 规划模型给出的 2–6 条可验证决策摘要（选择了什么、为什么）；公开层截断 reason 后下发给前端折叠展示。 */
    decisions?: AgentRunDecision[];
    projectHandoff?: CreativeProjectHandoffPlan;
    projectHandoffEmitted?: boolean;
    review?: CreativeReview;
    reviewed: boolean;
    reviewStatus?: AgentRunReviewStatus;
    reviewAttempts?: number;
    /** 执行阶段自纠偏：复盘 needs_revision 后按复盘修正重做了几轮（上限见 MAX_REVIEW_CORRECTION_ROUNDS）。 */
    correctionRound?: number;
    /** 画布图像工具（run_image_tool）在浏览器里的执行结果回写；最多保留最近 20 条。 */
    imageToolResults?: AgentRunImageToolResult[];
    /** 规划期间浏览器推送的画布当前内容（含尚未自动保存的编辑），只给规划只读工具读；不下发给前端。 */
    liveCanvas?: { snapshot: unknown; reportedAt: number };
    /** 浏览器确认已把本 run 的最终结果应用到画布（之后由画布自动保存落库），服务端据此跳过结果写回。 */
    canvasClientAppliedAt?: number;
    /** 服务端画布写回：run 结束而没有浏览器接手时，把结果节点直接写进画布项目。 */
    canvasWriteback?: AgentRunCanvasWriteback;
    /** 本 run 对画布的改动日志（浏览器应用 ops 时上报 + 服务端写回时记录），「撤销本次」据此回退。 */
    canvasJournal?: CanvasAgentRunJournal;
    /** 「撤销本次」的结果：回退了多少节点、哪些因用户之后改过而跳过。 */
    canvasUndo?: AgentRunCanvasUndo;
    /** 本次预算（积分）：会话里设置的上限；规划后预计花费超出时停下等用户确认。 */
    budget?: AgentRunBudget;
    /** 预计花费超出预算：确认前停在 awaiting_confirmation（与视频报价 / 删除确认共用暂存的画布计划）。 */
    budgetConfirmation?: AgentRunBudgetConfirmation;
    /** 本 run 的用量：规划 / 复盘的文本 token 与积分花费（任务积分在汇总时按生成任务记录累加）。 */
    usage?: AgentRunUsage;
    /** 运行中插话：规划期间用户追加的要求；下一轮规划读到后标记 appliedAt。 */
    steers?: AgentRunSteer[];
    /** 反问：规划模型通过 ask_user 向用户提的问题与回答（含超时未答）。 */
    questions?: AgentRunQuestion[];
    /** 视频引导创作工作流状态（链式 run：每个 run 推进一个阶段，见 agent-video-workflow.ts）。 */
    videoWorkflow?: VideoWorkflowState;
    /** 规划检查点：服务重启后从这里续跑规划（不重复观察、不重复提问）。 */
    planningCheckpoint?: AgentRunPlanningCheckpoint;
    plannerContext?: AgentRunPlannerContextSummary;
    promptSchemaVersion?: typeof AGENT_REQUEST_SCHEMA;
    promptTransport?: "json" | "legacy";
    contextDigest?: string;
    plannerStreamMode?: "stream" | "complete";
    plannerStreamFallbackReason?: string;
    plannerAudit?: AgentRunPlannerAudit;
    cancellation?: AgentRunCancellation;
    failure?: string;
    failureStage?: AgentRunFailureStage;
    candidateFailures?: AgentRunCandidateFailure[];
    timings?: AgentRunTimings;
    createdAt: number;
    updatedAt: number;
};
export type AgentRunDecision = { label: string; value: string; reason: string };
export type AgentRunCanvasUndo = { at: number; mode: "client" | "server"; revertedNodeIds: string[]; conflicts: Array<{ id: string; title: string; reason: string }> };
export type AgentRunBudget = { limitPoints: number; source: "conversation" | "default" };
export type AgentRunBudgetConfirmation = { digest: string; estimatedPoints: number; limitPoints: number; spentPoints: number };
export type AgentRunUsage = {
    inputTokens: number;
    outputTokens: number;
    /** 上游没有返回 usage 时按字符数估算的部分（展示时加「约」）。 */
    estimatedTokens?: boolean;
    /** 规划 / 复盘等文本调用已扣的积分（退费后扣减）。 */
    textPoints: number;
    /** 规划后预计的生成任务积分（图片按模型定价、视频按报价）。 */
    estimatedTaskPoints?: number;
};
export type AgentRunCanvasWriteback = { status: "written" | "skipped" | "failed"; reason?: string; nodeIds?: string[]; at: number };
export type AgentRunImageToolResult = { nodeId: string; tool: string; status: "completed" | "failed" | "awaiting_user"; error?: string; reportedAt: number };
export type AgentRunCancellation = {
    requestedAt: number;
    pendingChildTaskIds: string[];
    lastError?: string;
};
export type AgentRunPlannerContextSummary = {
    serializedChars: number;
    kept: { modelIds: string[]; skillIds: string[]; assetIds: string[]; recentMessageSequences: number[] };
    omitted: { modelIds: string[]; skillIds: string[]; assetIds: string[]; recentMessageSequences: number[]; /** 长期摘要里被截掉的更早消息条数（trimContextSummary 的「更早 k 条已省略」） */ summaryMessageCount?: number };
};
export type AgentRunTimings = {
    requestAcceptedAt: number;
    /** 执行器第一次认领该 run 的时刻：requestAcceptedAt → executorClaimedAt 即排队段（并发上限 / worker 轮询等待）。 */
    executorClaimedAt?: number;
    planningStartedAt?: number;
    plannerFirstByteAt?: number;
    planningCompletedAt?: number;
    /** 第一个子任务离开 Agent 并发队列、开始向生成接口提交的时刻：planningCompletedAt → firstTaskDispatchedAt 为任务排队段。 */
    firstTaskDispatchedAt?: number;
    firstTaskSubmittedAt?: number;
    firstResultReadyAt?: number;
    allResultsReadyAt?: number;
    reviewCompletedAt?: number;
    runCompletedAt?: number;
};
const TTL = 365 * 24 * 60 * 60 * 1000;

export async function createAgentRun(userId: string, input: CreativeRunRequest) {
    await assertVideoFrameAssets(userId, input);
    const now = Date.now();
    const conversationId = input.conversationId || `conversation-${nanoid()}`;
    const snapshot = input.surface === "canvas" ? normalizeAgentRunCanvasSnapshot(input.snapshot, input.projectId) : input.surface === "drama" && input.projectId ? await resolveDramaRunSnapshot(userId, input.projectId, input.snapshot) : input.snapshot;
    const canvasReadSnapshot = input.surface === "canvas" ? canvasFullReadSnapshot(input.snapshot, input.projectId) : undefined;
    const run: AgentRun = {
        id: `agent-${nanoid()}`,
        userId,
        conversationId,
        clientRequestId: input.clientRequestId,
        surface: input.surface,
        projectId: input.projectId,
        inputMessageId: `message-${nanoid()}`,
        assistantMessageId: `message-${nanoid()}`,
        prompt: input.prompt,
        promptSchemaVersion: AGENT_REQUEST_SCHEMA,
        promptTransport: "json",
        ...(input.publicPrompt ? { publicPrompt: input.publicPrompt } : {}),
        snapshot,
        ...(canvasReadSnapshot ? { canvasReadSnapshot } : {}),
        referencedAssetIds: input.assetIds,
        selectedSkillIds: input.skillIds,
        ...(input.modelIds.length ? { requestedModelIds: input.modelIds } : {}),
        ...(input.plannerModelId ? { plannerModelId: input.plannerModelId } : {}),
        ...(input.bypassPlanning ? { bypassPlanning: true } : {}),
        ...(input.preferences ? { generationPreferences: input.preferences } : {}),
        ...(input.budgetPoints ? { budget: { limitPoints: input.budgetPoints, source: input.budgetSource || "default" } } : {}),
        ...(input.riskPolicy ? { riskPolicy: input.riskPolicy } : {}),
        assetIds: [],
        status: "planning",
        tasks: [],
        reviewed: false,
        timings: { requestAcceptedAt: now },
        createdAt: now,
        updatedAt: now,
    };
    const publicPrompt = input.publicPrompt || input.prompt;
    return createCreativeRunBundle(userId, {
        run,
        conversationId: input.conversationId,
        prompt: publicPrompt,
        title: publicPrompt.slice(0, 48),
        assetIds: input.assetIds,
        acknowledgement: agentRequirementAcknowledgement(publicPrompt, input.surface, input.assetIds.length > 0 || (input.surface === "canvas" && selectedCanvasNodeIds(snapshot).length > 0)),
        ttlMs: TTL,
    });
}

async function resolveDramaRunSnapshot(userId: string, projectId: string, requestSnapshot: unknown) {
    const project = await getDramaProject(projectId.trim(), userId);
    if (!project) throw new CreativeRuntimeInputError("短剧项目不存在", 404);
    const transient = record(requestSnapshot);
    const activeEpisode = project.episodes.find((episode) => episode.id === project.activeEpisodeId) || project.episodes[0];
    const suppliedEpisode = record(transient.episode);
    const episode = activeEpisode && suppliedEpisode.id === activeEpisode.id ? suppliedEpisode : activeEpisode;
    return {
        ...project,
        ...(typeof transient.currentStage === "string" && transient.currentStage.trim() ? { currentStage: transient.currentStage.trim() } : {}),
        ...(typeof transient.selectedShotId === "string" && transient.selectedShotId.trim() ? { selectedShotId: transient.selectedShotId.trim() } : {}),
        ...(Array.isArray(transient.currentTurnReferences) ? { currentTurnReferences: transient.currentTurnReferences } : {}),
        project: {
            id: project.id,
            title: project.title,
            summary: project.summary,
            style: project.style,
            ratio: project.ratio,
            status: project.status,
            activeEpisodeId: project.activeEpisodeId,
            defaultVideoMode: project.defaultVideoMode,
        },
        ...(episode ? { episode } : {}),
    };
}

async function assertVideoFrameAssets(userId: string, input: CreativeRunRequest) {
    const frameIds = videoFrameAssetIds(input.preferences?.video);
    if (!frameIds.length) return;
    const assets = await getCreativeAssetsByIds(frameIds, userId);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    for (const id of frameIds) {
        const asset = byId.get(id);
        if (!asset || asset.userId !== userId || asset.status !== "ready") throw new CreativeRuntimeInputError("视频首尾帧图片不存在或已失效");
        if (asset.type !== "image") throw new CreativeRuntimeInputError("视频首尾帧只能使用图片素材");
    }
}

export const getAgentRun = (id: string) => getStoredGenerationTask<AgentRun>("agent", id);
export const listAgentRuns = (options: { userId: string; conversationId?: string; projectId?: string; surface?: CreativeSurface; statuses?: AgentRunStatus[]; limit?: number }) => queryStoredGenerationTasks<AgentRun>("agent", options);
export async function getAgentRunByClientRequestId(userId: string, clientRequestId: string) {
    return getCreativeRunByClientRequestId<AgentRun>(userId, clientRequestId);
}

export async function setAgentRunStatus(run: AgentRun, status: AgentRunStatus) {
    const updated = await setAgentRunStatusRecord(run, status);
    scheduleCanvasWritebackOnTerminal(updated);
    return updated;
}

async function setAgentRunStatusRecord(run: AgentRun, status: AgentRunStatus) {
    return mutateCreativeRun<AgentRun>(
        run.id,
        TTL,
        (current) => {
            if (current.userId !== run.userId || current.status !== run.status) return null;
            const tasks = status === "cancelled" ? cancelActiveTasks(current.tasks) : current.tasks;
            const ops = status === "cancelled" && current.surface === "canvas" ? cancelledRunCanvasOps(current.id, tasks) : [];
            const cancelMessage = status === "cancelled" ? agentRunCancelledAtConfirmationMessage(current) : undefined;
            return {
                run: { ...current, status, tasks, executionId: undefined, ...(status === "cancelled" ? { cancellation: undefined } : {}) },
                event: { type: `run.${status}`, ...(ops.length || cancelMessage ? { data: { ...(ops.length ? { ops } : {}), ...(cancelMessage ? { message: cancelMessage } : {}) } } : {}) },
                assistant: cancelMessage ? { status: "cancelled" as const, content: cancelMessage } : terminalAssistant(status),
            };
        },
        [run.status],
    );
}

/**
 * 在确认卡上点了「不删除 / 不修改 / 取消」：说清楚画布没有被改动，而不是笼统的「Agent 任务已取消」。
 * 其他时候的取消（运行中点停止）返回 undefined，沿用原文案。
 */
export function agentRunCancelledAtConfirmationMessage(run: Pick<AgentRun, "status" | "deleteConfirmation" | "budgetConfirmation" | "videoQuoteDigest">) {
    if (run.status !== "awaiting_confirmation") return undefined;
    if (run.budgetConfirmation) return "已取消这一轮：预计花费超出本次预算，没有开始生成，画布没有改动。";
    if (run.deleteConfirmation) return run.deleteConfirmation.nodes.some((node) => node.action === "overwrite") ? "好的，不修改了，画布保持原样。" : "好的，不删除了，画布保持原样。";
    if (run.videoQuoteDigest) return "已取消视频生成，没有扣除视频费用。";
    return undefined;
}

function cancelActiveTasks(tasks: AgentRunTask[]) {
    return tasks.map((task): AgentRunTask =>
        task.status === "ready" || task.status === "running" || task.status === "needs_review"
            ? {
                  ...task,
                  status: "cancelled",
                  error: "任务已取消",
                  childTasks: task.childTasks?.map((child) => (child.status === "pending" || child.status === "needs_review" ? { ...child, status: "cancelled" as const, error: "任务已取消" } : child)),
              }
            : task,
    );
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export async function updateAgentRunById(
    id: string,
    patch: Partial<
        Pick<
            AgentRun,
            | "status"
            | "executionId"
            | "tasks"
            | "foundation"
            | "decisions"
            | "projectHandoff"
            | "projectHandoffEmitted"
            | "review"
            | "reviewed"
            | "reviewStatus"
            | "reviewAttempts"
            | "correctionRound"
            | "imageToolResults"
            | "liveCanvas"
            | "canvasClientAppliedAt"
            | "canvasWriteback"
            | "plannerContext"
            | "promptSchemaVersion"
            | "promptTransport"
            | "contextDigest"
            | "plannerStreamMode"
            | "plannerStreamFallbackReason"
            | "plannerAudit"
            | "cancellation"
            | "failure"
            | "failureStage"
            | "candidateFailures"
            | "assetIds"
            | "videoQuoteDigest"
            | "timings"
            | "pendingCanvasPlan"
            | "deleteConfirmation"
            | "canvasJournal"
            | "canvasUndo"
            | "budgetConfirmation"
            | "usage"
            | "videoWorkflow"
            | "planningCheckpoint"
        >
    >,
    event?: { type: string; data?: unknown },
    allowedStatuses?: AgentRunStatus[],
    expectedExecutionId?: string,
    expectedVideoQuoteDigest?: string,
) {
    const updated = await mutateCreativeRun<AgentRun>(
        id,
        TTL,
        (current) => {
            if (expectedVideoQuoteDigest !== undefined && current.videoQuoteDigest !== expectedVideoQuoteDigest) return null;
            const next = { ...current, ...patch, status: patch.status || current.status };
            return { run: next, event, assistant: assistantUpdate(next, event) };
        },
        allowedStatuses,
        expectedExecutionId,
    );
    if (patch.status) scheduleCanvasWritebackOnTerminal(updated);
    return updated;
}

/**
 * 插话 / 反问的原子更新：在存储锁内基于最新 run 计算补丁（并发的多次插话不会互相覆盖）。
 * mutate 返回 null 表示不更新；event 可以依据最新 run 生成。
 */
export async function updateAgentRunInteraction(
    id: string,
    mutate: (current: AgentRun) => { patch: Partial<Pick<AgentRun, "steers" | "questions">>; event?: { type: string; data?: unknown } } | null,
    allowedStatuses?: AgentRunStatus[],
    expectedExecutionId?: string,
) {
    return mutateCreativeRun<AgentRun>(
        id,
        TTL,
        (current) => {
            const result = mutate(current);
            if (!result) return null;
            const next = { ...current, ...result.patch };
            // 插话 / 反问不改助手消息正文。
            return { run: next, event: result.event };
        },
        allowedStatuses,
        expectedExecutionId,
    );
}

const TERMINAL_AGENT_RUN_STATUSES = new Set<AgentRunStatus>(["completed", "failed", "cancelled"]);

/** 画布 run 进入终态时排一次服务端写回（宽限期后检查浏览器是否已接手；动态引入避免循环依赖）。 */
function scheduleCanvasWritebackOnTerminal(run: AgentRun | null | undefined) {
    if (!run || run.surface !== "canvas" || !run.projectId || !TERMINAL_AGENT_RUN_STATUSES.has(run.status) || run.canvasWriteback) return;
    // VOZEB_PRO_AGENT_CANVAS_WRITEBACK=0 关闭服务端写回（只靠浏览器应用 + 打开画布时 B1 重放）；单测环境默认不排定时器。
    if (process.env.VOZEB_PRO_AGENT_CANVAS_WRITEBACK === "0" || (process.env.VITEST && process.env.VOZEB_PRO_AGENT_CANVAS_WRITEBACK !== "1")) return;
    void import("./agent-run-canvas-writeback")
        .then((module) => module.scheduleAgentRunCanvasWriteback(run.id))
        .catch((error: unknown) => console.error("Agent canvas writeback scheduling failed", error instanceof Error ? error.message : error));
}

export async function updateAgentRunTaskById(id: string, taskId: string, patch: Partial<AgentRunTask>, eventType: string, expectedExecutionId: string) {
    return mutateCreativeRun<AgentRun>(
        id,
        TTL,
        (current) => {
            const tasks = current.tasks.map((task) => (task.id === taskId ? mergeAgentTaskPatch(task, patch) : task));
            const taskIndex = tasks.findIndex((item) => item.id === taskId);
            const task = tasks[taskIndex];
            if (!task) return null;
            const output = current.surface === "canvas" ? taskCanvasEventOps(id, taskIndex, task, eventType, patch.childTasks?.[0]?.id) : null;
            const assetIds = Array.from(new Set([...current.assetIds, ...(task.assetIds || [])]));
            const now = Date.now();
            const completed = tasks.filter((item) => item.status === "completed");
            const completedChildren = task.childTasks?.filter((child) => child.status === "completed").length || 0;
            const failedChildren = task.childTasks?.filter((child) => child.status === "failed").length || 0;
            const totalChildren = Math.max(resolveAgentTaskCountForEvent(task), task.childTasks?.length || 0);
            const timings: AgentRunTimings = {
                ...(current.timings || { requestAcceptedAt: current.createdAt }),
                ...(eventType === "task.running" && !current.timings?.firstTaskDispatchedAt ? { firstTaskDispatchedAt: now } : {}),
                ...(eventType === "task.created" && !current.timings?.firstTaskSubmittedAt ? { firstTaskSubmittedAt: now } : {}),
                ...((eventType === "task.completed" || eventType === "task.child.completed") && !current.timings?.firstResultReadyAt ? { firstResultReadyAt: now } : {}),
                ...(eventType === "task.completed" && completed.length === tasks.length ? { allResultsReadyAt: now } : {}),
            };
            return {
                run: { ...current, tasks, assetIds, timings },
                event: {
                    type: eventType,
                    data: {
                        taskId,
                        taskNodeId: `task-${id}-${taskIndex}`,
                        /** 任务在计划里的序号（镜头顺序）：前端时间线按它排任务卡，不按开始先后 */
                        taskIndex,
                        outputNodeIds: output?.nodeIds,
                        ops: output?.ops,
                        assetIds: task.assetIds,
                        title: task.title,
                        type: task.type,
                        status: task.status,
                        attempts: task.attempts,
                        error: task.error,
                        completedCount: completedChildren,
                        failedCount: failedChildren,
                        totalCount: totalChildren,
                        message: eventType === "task.completed" ? agentTaskCompletionMessage(task, current.surface) : undefined,
                        ...(task.lane ? { lane: task.lane } : {}),
                        ...(task.selfCheck ? { selfCheck: { status: task.selfCheck.status, issues: task.selfCheck.issues, round: task.selfCheck.round, ...(task.selfCheck.reason ? { reason: task.selfCheck.reason } : {}) } } : {}),
                    },
                },
            };
        },
        ["running"],
        expectedExecutionId,
    );
}

function resolveAgentTaskCountForEvent(task: AgentRunTask) {
    const count = Number(task.count);
    return Number.isSafeInteger(count) && count > 0 ? Math.floor(count) : 1;
}

function mergeAgentTaskPatch(task: AgentRunTask, patch: Partial<AgentRunTask>): AgentRunTask {
    const childTasks = patch.childTasks ? mergeChildTasks(task.childTasks || [], patch.childTasks) : task.childTasks;
    return {
        ...task,
        ...patch,
        ...(childTasks ? { childTasks } : {}),
        ...(patch.taskIds ? { taskIds: Array.from(new Set([...(task.taskIds || []), ...patch.taskIds])) } : {}),
        ...(patch.assetIds ? { assetIds: Array.from(new Set([...(task.assetIds || []), ...patch.assetIds])) } : {}),
    };
}

function mergeChildTasks(current: AgentRunChildTask[], incoming: AgentRunChildTask[]) {
    const merged = new Map(current.map((child) => [child.id, child]));
    for (const child of incoming) {
        const existing = merged.get(child.id);
        if (!existing || existing.status === "pending" || child.status !== "pending") merged.set(child.id, child);
    }
    return Array.from(merged.values());
}

function assistantUpdate(run: AgentRun, event?: { type: string; data?: unknown }) {
    const data = event?.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : {};
    if (event?.type.startsWith("run.review.")) return undefined;
    if (event?.type === "run.retry.requested") return { status: "running" as const, content: "正在重新分析并执行这次请求…" };
    if (run.status === "running" && event?.type === "task.retry.requested") return { status: "running" as const, content: "正在重新生成失败任务…" };
    if (run.status === "completed") {
        return {
            status: "completed" as const,
            content: typeof data.reply === "string" && data.reply.trim() ? data.reply.trim() : "创作任务已完成。",
            metadata: {
                assetIds: run.assetIds,
                taskIds: Array.from(new Set(run.tasks.flatMap((task) => task.taskIds || (task.taskId ? [task.taskId] : [])))),
                projectHandoff: data.projectHandoff,
            },
        };
    }
    if (run.status === "failed") return { status: "failed" as const, content: typeof data.message === "string" ? data.message : "Agent 执行失败" };
    if (run.status === "cancelled") return { status: "cancelled" as const, content: "Agent 任务已取消。" };
    return undefined;
}

function terminalAssistant(status: AgentRunStatus) {
    if (status === "cancelled") return { status: "cancelled" as const, content: "Agent 任务已取消。" };
    return undefined;
}
