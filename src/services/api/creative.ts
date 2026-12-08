import {
    isCreativeProjectHandoff,
    type CreativeAsset,
    type CreativeConversation,
    type CreativeConversationSource,
    type CreativeGenerationPreferences,
    type CreativeMessage,
    type CreativeProjectHandoff,
    type CreativeRunRequest,
} from "@/lib/creative-runtime-contract";
import { refreshUserPointsIfSystem } from "@/services/api/points";
import { ClientSessionExpiredError, stopIfClientSessionExpired, throwIfClientSessionExpired } from "@/services/api/session-expiration";

/** 模型现场生成的结构化候选（短标签 + 一句说明 + 是否推荐）。 */
export type CreativeAgentQuestionChoice = { label: string; description?: string; recommended?: boolean };
/** 分镜编辑卡的一镜。 */
export type CreativeAgentStoryboardShot = { title: string; content: string; shotSize?: string; camera?: string; seconds: number; dialogue?: string };
export type CreativeAgentQuestionItem = { id: string; question: string; options?: string[]; choices?: CreativeAgentQuestionChoice[]; multiSelect?: boolean; stage?: string; stageLabel?: string; shots?: CreativeAgentStoryboardShot[] };
/** 回答：mode=delegate「你来定」、autopilot「剩下的你定」；分镜卡交回编辑后的 shots。 */
export type CreativeAgentQuestionAnswer = { id: string; answer: string; mode?: "delegate" | "autopilot"; shots?: CreativeAgentStoryboardShot[] };
/** 视频引导创作的阶段进度。 */
export type CreativeAgentVideoWorkflow = {
    stage: string;
    current?: string;
    currentLabel?: string;
    nextStage?: string;
    nextLabel?: string;
    autopilot: boolean;
    stages: Array<{ id: string; label: string; status: "done" | "current" | "skipped" | "pending" }>;
    shotCount?: number;
    totalSeconds?: number;
    continuePrompt?: string;
};
export type CreativeAgentQuestion = { id: string; questions: CreativeAgentQuestionItem[]; expiresAt?: number };

export type CreativeAgentRun = {
    id: string;
    conversationId: string;
    inputMessageId: string;
    assistantMessageId: string;
    status: "planning" | "running" | "awaiting_confirmation" | "paused" | "completed" | "failed" | "cancelled";
    surface?: CreativeRunRequest["surface"];
    projectId?: string;
    prompt?: string;
    referencedAssetIds?: string[];
    selectedSkillIds?: string[];
    requestedModelIds?: string[];
    generationPreferences?: CreativeGenerationPreferences;
    videoQuoteDigest?: string;
    /** 规划里含删除节点：服务端要求二次确认（写明节点名），确认前不会动画布。 */
    /** 破坏性操作确认：删除节点，或覆盖用户自己的节点内容（action=overwrite；缺省为删除）。 */
    deleteConfirmation?: { digest: string; message: string; nodes: Array<{ title: string; type: string; ref?: string; action?: "overwrite" }> };
    videoQuoteTotalPoints?: number;
    videoQuotes?: Array<{ targetId: string; taskId: string; copyIndex: number; title: string; model: string; outputSeconds: number; referenceSeconds: number; totalSeconds: number; points: number }>;
    createdAt?: number;
    updatedAt?: number;
    assetIds: string[];
    tasks: Array<{
        id: string;
        title: string;
        type?: "text" | "image" | "video" | "audio";
        model?: string;
        optimizedPrompt?: string;
        ratio?: string;
        quality?: string;
        seconds?: number;
        voice?: string;
        format?: string;
        generateAudio?: boolean;
        watermark?: boolean;
        speed?: number;
        count?: number;
        status: "ready" | "running" | "needs_review" | "completed" | "failed" | "cancelled";
        error?: string;
    }>;
    cancellation?: { pendingCount: number };
    /** 服务端已返回的阶段时间戳（毫秒），用于估算生成耗时；旧数据可能没有 */
    timings?: {
        requestAcceptedAt?: number;
        /** 执行器第一次认领（排队段终点） */
        executorClaimedAt?: number;
        planningStartedAt?: number;
        planningCompletedAt?: number;
        /** 第一个子任务离开 Agent 并发队列开始提交 */
        firstTaskDispatchedAt?: number;
        firstTaskSubmittedAt?: number;
        firstResultReadyAt?: number;
        allResultsReadyAt?: number;
        runCompletedAt?: number;
    };
    /** 画布图像工具在浏览器里的执行结果（失败也会回写到 run 上） */
    imageToolResults?: Array<{ nodeId: string; tool: string; status: "completed" | "failed" | "awaiting_user"; error?: string; reportedAt: number }>;
    /** 执行阶段自纠偏已经按复盘重做的轮数 */
    correctionRound?: number;
    /** 规划模型正在等用户回答的反问（ask_user）。 */
    pendingQuestion?: CreativeAgentQuestion;
    /** 视频引导创作的阶段进度（链式 run）。 */
    videoWorkflow?: CreativeAgentVideoWorkflow;
    /** 本次预算（积分）：会话里设置的上限，规划后预计花费超出时停下确认。 */
    budget?: { limitPoints: number; source: "conversation" | "default" };
    /** 预计花费超出本次预算：确认时带回 digest。 */
    budgetConfirmation?: CreativeAgentBudgetConfirmation;
    /** 本 run 的用量：文本 token、文本积分；GET 详情还会带任务积分汇总。 */
    usage?: CreativeAgentRunUsage;
    /** 画布：服务端记下的本次改动节点数（撤销本次用）。 */
    canvasJournalNodeCount?: number;
    /** 画布：「撤销本次」的结果。 */
    canvasUndo?: { at: number; mode: "client" | "server"; revertedCount: number; conflicts: Array<{ title: string; reason: string }> };
};

export type CreativeAgentBudgetConfirmation = { digest: string; estimatedPoints: number; limitPoints: number; spentPoints: number };
export type CreativeAgentRunUsage = {
    inputTokens: number;
    outputTokens: number;
    /** token 有估算成分（上游没返回 usage） */
    estimatedTokens?: boolean;
    textPoints: number;
    taskPoints?: number;
    pendingTaskPoints?: number;
    spentPoints: number;
    estimatedPoints?: number;
    budgetPoints?: number;
};

type ApiResponse<T> = { code: number; data: T; msg: string };

export function listCreativeConversationPage(input: { surface?: CreativeConversation["surface"]; source?: CreativeConversationSource; projectId?: string; offset?: number; limit?: number } = {}) {
    const query = new URLSearchParams({ surface: input.surface || "chat", source: input.source || "agent", status: "active", limit: String(input.limit || 50), offset: String(input.offset || 0) });
    if (input.projectId) query.set("projectId", input.projectId);
    return request<{ conversations: CreativeConversation[]; hasMore: boolean }>(`/api/creative/conversations?${query}`);
}

export function listCreativeConversations(source: CreativeConversationSource = "agent") {
    return listCreativeConversationPage({ source, limit: 100 }).then((data) => data.conversations);
}

export function getCreativeConversation(conversationId: string) {
    return request<{ conversation: CreativeConversation }>(`/api/creative/conversations/${encodeURIComponent(conversationId)}`).then((data) => data.conversation);
}

export function listCreativeMessages(conversationId: string, beforeSequence?: number, limit = 100) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (beforeSequence) query.set("beforeSequence", String(beforeSequence));
    return request<{ messages: CreativeMessage[] }>(`/api/creative/conversations/${encodeURIComponent(conversationId)}/messages?${query}`).then((data) => data.messages);
}

export function listCreativeAssets(conversationId: string) {
    return request<{ assets: CreativeAsset[] }>(`/api/creative/conversations/${encodeURIComponent(conversationId)}/assets`).then((data) => data.assets);
}

export function createCreativeConversation(input: { surface: "chat" | "canvas" | "drama"; source?: CreativeConversation["source"]; projectId?: string; title?: string }) {
    return request<{ conversation: CreativeConversation }>("/api/creative/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
    }).then((data) => data.conversation);
}

export function uploadCreativeAsset(conversationId: string, file: File) {
    const body = new FormData();
    body.set("conversationId", conversationId);
    body.set("file", file);
    return request<{ asset: CreativeAsset }>("/api/creative/assets", { method: "POST", body }).then((data) => data.asset);
}

export function createCreativeAgentRun(input: CreativeRunRequest) {
    return request<{ run: CreativeAgentRun; conversation?: CreativeConversation; created: boolean }>("/api/agent/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}

export function controlCreativeAgentRun(runId: string, action: "cancel" | "pause" | "resume" | "retry", expectedConversationId?: string) {
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}/${action}`, {
        method: "POST",
        ...(expectedConversationId ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: expectedConversationId }) } : {}),
    });
}

/** 运行中插话：规划阶段追加要求，下一步规划就会读到。 */
export function steerCreativeAgentRun(runId: string, text: string, expectedConversationId?: string) {
    return request<{ run: CreativeAgentRun; steerId: string }>(`/api/agent/runs/${encodeURIComponent(runId)}/steer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, ...(expectedConversationId ? { conversationId: expectedConversationId } : {}) }),
    });
}

/** 回答 Agent 的反问；skip=true 表示交给 Agent 自行判断。 */
export function answerCreativeAgentRunQuestion(runId: string, questionId: string, answers: CreativeAgentQuestionAnswer[], options: { skip?: boolean; expectedConversationId?: string } = {}) {
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questionId, answers, ...(options.skip ? { skip: true } : {}), ...(options.expectedConversationId ? { conversationId: options.expectedConversationId } : {}) }),
    }).then((data) => data.run);
}

export function confirmCreativeAgentRun(runId: string, digest: string | undefined, expectedConversationId?: string, deleteDigest?: string, budgetDigest?: string) {
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(digest ? { quoteDigest: digest } : {}), ...(deleteDigest ? { deleteDigest } : {}), ...(budgetDigest ? { budgetDigest } : {}), ...(expectedConversationId ? { conversationId: expectedConversationId } : {}) }),
    }).then((data) => data.run);
}

/** 视频确认卡改参数：按新的模型 / 时长 / 画幅 / 清晰度重新报价（仍需用户再确认才开始生成）。 */
export function requoteCreativeAgentRunVideo(runId: string, patch: { taskId: string; model?: string; seconds?: number; ratio?: string; quality?: string }, expectedConversationId?: string) {
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}/requote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...patch, ...(expectedConversationId ? { conversationId: expectedConversationId } : {}) }),
    }).then((data) => data.run);
}

/** 画布图像工具（run_image_tool）执行结果回写到 Agent run；只做记录，失败不影响画布本地状态。 */
export function reportCreativeAgentImageTool(runId: string, report: { nodeId: string; tool: string; status: "completed" | "failed" | "awaiting_user"; error?: string }) {
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}/image-tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(report),
    }).then((data) => data.run);
}

/** 规划期间把画布当前内容（含未保存编辑）同步给 run，规划只读工具优先读它。 */
export function reportCreativeAgentLiveCanvas(runId: string, snapshot: unknown) {
    return request<{ accepted: boolean }>(`/api/agent/runs/${encodeURIComponent(runId)}/canvas-live`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot }),
    });
}

/** 浏览器已把 run 的最终结果应用到画布：服务端据此跳过画布写回。 */
export function reportCreativeAgentCanvasApplied(runId: string) {
    return request<{ accepted: boolean }>(`/api/agent/runs/${encodeURIComponent(runId)}/canvas-applied`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
}

/** 画布 Agent：上报本 run 在浏览器里对画布的改动日志（「撤销本次」用）。 */
export function reportCreativeAgentCanvasJournal(runId: string, journal: unknown) {
    return request<{ accepted: boolean; nodeCount?: number }>(`/api/agent/runs/${encodeURIComponent(runId)}/canvas-journal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ journal }) });
}

/** 画布 Agent「撤销本次」：plan 取服务端合并后的日志；client 回报浏览器本地回退的结果；server 由服务端直接回退数据库里的画布。 */
export function undoCreativeAgentRunCanvas(runId: string, input: { phase: "plan" } | { phase: "client"; result: { revertedNodeIds: string[]; conflicts: Array<{ id: string; title: string; reason: string }> } } | { phase: "server" }) {
    return request<{ journal?: unknown; run?: CreativeAgentRun; undo?: unknown }>(`/api/agent/runs/${encodeURIComponent(runId)}/undo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}

export function getCreativeAgentRun(runId: string) {
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}`).then((data) => data.run);
}

export function listCreativeAgentRuns(surface: CreativeRunRequest["surface"] = "chat", input: { activeOnly?: boolean; limit?: number; projectId?: string; conversationId?: string } = {}) {
    const query = new URLSearchParams({ surface });
    if (input.activeOnly) query.set("status", "active");
    if (input.limit) query.set("limit", String(input.limit));
    if (input.projectId) query.set("projectId", input.projectId);
    if (input.conversationId) query.set("conversationId", input.conversationId);
    return request<{ runs: CreativeAgentRun[] }>(`/api/agent/runs?${query}`).then((data) => data.runs);
}

export function retryCreativeAgentTask(runId: string, taskId: string, expectedConversationId?: string) {
    return retryCreativeAgentTasks(runId, [taskId], expectedConversationId);
}

export function retryCreativeAgentTasks(runId: string, taskIds: string[], expectedConversationId?: string) {
    const [taskId] = taskIds;
    if (!taskId) return Promise.reject(new Error("请选择需要重试的失败任务"));
    return request<{ run: CreativeAgentRun }>(`/api/agent/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(expectedConversationId ? { conversationId: expectedConversationId } : {}), taskIds }),
    }).then((data) => data.run);
}

export function updateCreativeConversation(conversationId: string, patch: { title?: string; status?: CreativeConversation["status"] }) {
    return request<{ conversation: CreativeConversation }>(`/api/creative/conversations/${encodeURIComponent(conversationId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
    }).then((data) => data.conversation);
}

export function deleteCreativeConversations(conversationIds: string[]) {
    return request<{ deleted: number }>("/api/creative/conversations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: conversationIds }),
    });
}

export function deleteCreativeRound(conversationId: string, runId: string) {
    return request<{ deleted: boolean }>(`/api/creative/conversations/${encodeURIComponent(conversationId)}/rounds/${encodeURIComponent(runId)}`, {
        method: "DELETE",
    });
}

type CreativeRunHandlers = {
    onProgress: (text: string) => void;
    onTerminal: (status: "completed" | "failed" | "cancelled", text?: string) => void;
    onConnectionError: (message: string) => void;
    onProjectHandoff?: (handoff: CreativeProjectHandoff) => void;
    onStatus?: (status: CreativeAgentRun["status"]) => void;
    onRunUpdate?: (run: CreativeAgentRun) => void;
    onTaskCompleted?: (progress?: CreativeTaskProgress) => void;
};

export type CreativeTaskProgress = {
    taskId?: string;
    title: string;
    completedCount: number;
    failedCount: number;
    totalCount: number;
};

export function watchCreativeAgentRun(runId: string, handlers: CreativeRunHandlers) {
    const source = new EventSource(`/api/agent/runs/${encodeURIComponent(runId)}/events`);
    let settled = false;
    let connectionInterrupted = false;
    let reconciliation: Promise<void> | null = null;
    const read = (event: Event) => {
        let parsed: { data?: Record<string, unknown>; status?: string };
        try {
            parsed = JSON.parse((event as MessageEvent<string>).data) as { data?: Record<string, unknown>; status?: string };
        } catch {
            return null;
        }
        return parsed;
    };
    const finish = (status: "completed" | "failed" | "cancelled", text?: string) => {
        if (settled) return;
        settled = true;
        source.close();
        void refreshUserPointsIfSystem("system");
        handlers.onTerminal(status, text);
    };
    const stopObservation = (message: string) => {
        if (settled) return;
        settled = true;
        source.close();
        handlers.onConnectionError(message);
    };
    const reconcileRun = async () => {
        if (await stopIfClientSessionExpired()) {
            stopObservation("登录状态已失效，任务仍可能在后台运行；重新登录后可继续查看");
            return;
        }
        try {
            const run = await getCreativeAgentRun(runId);
            if (settled) return;
            handlers.onStatus?.(run.status);
            handlers.onRunUpdate?.(run);
            if (run.status === "completed") return finish("completed");
            if (run.status === "failed") return finish("failed", run.tasks.find((task) => task.status === "failed")?.error || "Agent 执行失败");
            if (run.status === "cancelled") return finish("cancelled", "任务已取消");
            if (run.status === "awaiting_confirmation") {
                handlers.onProgress("视频任务报价已准备好，请确认后开始生成");
                return;
            }
            handlers.onProgress(run.status === "paused" ? "任务仍在后台保存，当前处于暂停状态" : "任务仍在后台运行，正在恢复连接");
        } catch (error) {
            if (settled) return;
            if (error instanceof ClientSessionExpiredError) {
                stopObservation("登录状态已失效，任务仍可能在后台运行；重新登录后可继续查看");
                return;
            }
            handlers.onProgress("暂时无法确认实时状态，任务仍会在后台继续运行");
        }
    };
    const listen = (type: string, callback: (payload: { data?: Record<string, unknown>; status?: string }) => void) =>
        source.addEventListener(type, (event) => {
            const payload = read(event);
            if (payload) callback(payload);
        });

    listen("run.planning", () => handlers.onProgress("正在理解你的想法，并为你挑选合适的创作方式…"));
    listen("run.planning.context_ready", () => handlers.onProgress("需要的内容已经准备好，正在为你整理创作思路…"));
    listen("run.planning.model_connected", () => handlers.onProgress("创作思路已经理清，正在安排接下来的步骤…"));
    listen("run.planning.validating", () => handlers.onProgress("正在确认创作步骤，很快就可以开始…"));
    listen("skills.selected", () => handlers.onProgress("正在挑选更合适的创作方式…"));
    listen("run.planned", ({ data }) => {
        void refreshUserPointsIfSystem("system");
        handlers.onProgress(text(data?.reply) || "方案已确定，正在创建任务");
    });
    listen("run.quote_confirmation_required", () => {
        void reconcileRun();
    });
    listen("run.quote.confirmed", () => handlers.onProgress("报价已确认，正在安排生成任务"));
    listen("task.running", ({ data }) => handlers.onProgress(`正在处理「${text(data?.title) || "创作任务"}」`));
    listen("task.waiting", ({ data }) => handlers.onProgress(text(data?.error) || `「${text(data?.title) || "创作任务"}」仍在上游处理中，系统会继续恢复`));
    listen("task.child.completed", ({ data }) => {
        void refreshUserPointsIfSystem("system");
        const progress = taskProgress(data);
        handlers.onProgress(taskProgressText(progress));
        handlers.onTaskCompleted?.(progress);
    });
    listen("task.child.failed", ({ data }) => handlers.onProgress(taskProgressText(taskProgress(data))));
    listen("task.completed", ({ data }) => {
        void refreshUserPointsIfSystem("system");
        handlers.onProgress(text(data?.message) || `「${text(data?.title) || "创作任务"}」已完成`);
        handlers.onTaskCompleted?.();
    });
    listen("project.handoff", ({ data }) => {
        if (isCreativeProjectHandoff(data?.projectHandoff || data)) handlers.onProjectHandoff?.((data?.projectHandoff || data) as CreativeProjectHandoff);
    });
    // 服务端复盘事件：run.review.needs_revision / passed / unavailable（不存在 run.review.retry）。
    listen("run.review.needs_revision", () => {
        void refreshUserPointsIfSystem("system");
        handlers.onProgress("检查发现可以改进的地方，正在整理结果和建议");
    });
    listen("run.review.passed", () => {
        void refreshUserPointsIfSystem("system");
        handlers.onProgress("检查完成，正在整理结果");
    });
    listen("run.review.unavailable", () => {
        void refreshUserPointsIfSystem("system");
        handlers.onProgress("正在整理已完成的创作结果");
    });
    listen("run.cancel.requested", () => handlers.onProgress("正在取消任务，等待子任务确认"));
    listen("run.cancel.pending", () => handlers.onProgress("部分子任务取消状态尚未确认，可稍后再次取消"));
    listen("run.completed", ({ data }) => finish("completed", text(data?.reply)));
    listen("run.failed", ({ data }) => finish("failed", text(data?.message) || "Agent 执行失败"));
    listen("run.cancelled", () => finish("cancelled", "任务已取消"));
    listen("run.snapshot", (payload) => {
        if (payload.status && ["planning", "running", "awaiting_confirmation", "paused", "completed", "failed", "cancelled"].includes(payload.status)) handlers.onStatus?.(payload.status as CreativeAgentRun["status"]);
        if (payload.status === "awaiting_confirmation") void reconcileRun();
        if (payload.status === "completed") finish("completed");
        if (payload.status === "failed") finish("failed", "Agent 执行失败");
        if (payload.status === "cancelled") finish("cancelled", "任务已取消");
        if (payload.status === "paused") handlers.onProgress("任务已暂停，当前进度已经为你保存");
    });
    source.onopen = () => {
        if (connectionInterrupted && !settled) handlers.onProgress("连接已恢复，任务继续运行");
        connectionInterrupted = false;
    };
    source.onerror = () => {
        if (settled) return;
        connectionInterrupted = true;
        handlers.onProgress("连接暂时中断，正在确认后台任务状态");
        reconciliation ||= reconcileRun().finally(() => {
            reconciliation = null;
        });
    };
    return () => {
        settled = true;
        source.close();
    };
}

async function request<T>(url: string, init?: RequestInit) {
    const response = await fetch(url, { ...init, cache: "no-store" });
    throwIfClientSessionExpired(response);
    const payload = (await response.json().catch(() => null)) as ApiResponse<T> | null;
    if (!response.ok || !payload || payload.code !== 0) throw new Error(payload?.msg || "请求失败");
    return payload.data;
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function taskProgress(data?: Record<string, unknown>): CreativeTaskProgress {
    return {
        taskId: text(data?.taskId) || undefined,
        title: text(data?.title) || "创作任务",
        completedCount: count(data?.completedCount),
        failedCount: count(data?.failedCount),
        totalCount: Math.max(1, count(data?.totalCount)),
    };
}

function taskProgressText(progress: CreativeTaskProgress) {
    const failed = progress.failedCount ? `，失败 ${progress.failedCount}` : "";
    return `「${progress.title}」已完成 ${progress.completedCount}/${progress.totalCount}${failed}`;
}

function count(value: unknown) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}
