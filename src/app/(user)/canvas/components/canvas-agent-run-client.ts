import type { CanvasNodeData } from "../types";
import type { CanvasAgentOp } from "../utils/canvas-agent-ops";
import type { CanvasAgentRunStage, CanvasAgentStableStageKey } from "./canvas-agent-progress";
import { getCreativeAgentRun, type CreativeAgentRun } from "@/services/api/creative";
import { CANVAS_AGENT_PROCESS_EVENT_TYPES, emptyCanvasAgentProcess, hasCanvasAgentProcessContent, reduceCanvasAgentProcess, type CanvasAgentProcess } from "./canvas-agent-process";
import { ClientSessionExpiredError, stopIfClientSessionExpired } from "@/services/api/session-expiration";

type RunHandlers = {
    /** reply：规划模型写给用户的回复；模型没写时为 undefined（不再塞模板回执） */
    onPlan: (ops: CanvasAgentOp[], reply?: string) => void;
    onAssistant: (text: string, detail?: { nodeIds?: string[]; taskType?: "text" | "image" | "video" | "audio"; runId?: string; taskId?: string; title?: string }) => void;
    onStage: (stage: CanvasAgentRunStage) => void;
    onPaused: (paused: boolean) => void;
    onRunUpdate?: (run: CreativeAgentRun) => void;
    onOps: (ops: CanvasAgentOp[]) => void;
    /** 计划回执附带的决策摘要（2–6 条，选择了什么、为什么），面板折叠展示 */
    onDecisions?: (decisions: CanvasAgentDecision[]) => void;
    /** 复盘建议（needs_revision）：summary + 最多 3 条问题说明，不含内部修正字段 */
    onReview?: (review: CanvasAgentReviewSuggestion) => void;
    /**
     * 断点续看时游标之前（已经处理过）的事件里的数据 ops：只用于补齐画布上缺失的节点 / 连线，
     * 不写对话、不改选中与视口、不覆盖用户之后的编辑。没有该回调时游标之前的事件直接跳过。
     */
    onReplayOps?: (ops: CanvasAgentOp[]) => void;
    /** 断点续看补齐时判断节点是否已在画布上（没有该回调时视为都不在，等同于按 id 幂等补齐） */
    hasNode?: (id: string) => boolean;
    /**
     * 过程区（流式思考 / 读取步骤 / 计划草稿）的完整当前状态，每次变化整体给出，调用方整体替换即可（重放不会重复）。
     * 只在确有过程内容时调用；不传则不处理这些事件（如关页期间已结束 run 的结果重放）。
     */
    onProcess?: (process: CanvasAgentProcess) => void;
    /**
     * 终态事件经实时流按顺序送达（之前的结果 ops 都已交给 onOps）时调用：调用方据此回报服务端「浏览器已接手结果」，
     * 服务端就不再做画布写回。经 REST 对账得知终态时不调用（那时结果 ops 不一定都到了）。
     */
    onTerminalApplied?: () => void;
    /** run 完成：视频引导创作还有下一阶段时带 videoWorkflow.continuePrompt，面板据此自动续跑。 */
    onCompleted?: (data: { videoWorkflow?: { continuePrompt?: string; nextLabel?: string } }) => void;
};

export type CanvasAgentDecision = { label: string; value: string; reason?: string };
export type CanvasAgentReviewSuggestion = { summary?: string; issues: Array<{ message: string }> };

type WatchOptions = {
    signal?: AbortSignal;
    /**
     * 图像工具（run_image_tool）只在第一次收到计划时执行一次：
     * - "skip"：一律剔除（关页期间已结束的 run 重放结果时用，避免重复执行付费的图像工具）；
     * - 默认：同一浏览器里已执行过该 run 的图像工具时剔除（活跃 run 重开页面会从头补发 canvas.ops）。
     */
    imageTools?: "skip";
    /** 从事件游标 0 开始重放（不走服务端「从最近一次重试之后」的默认起点） */
    fromStart?: boolean;
    /**
     * 活跃 run 断点续看：本浏览器记录过该 run 已处理到的事件游标时，游标之前的事件不再重复应用
     * （不重复写对话、不把已完成节点打回生成中、不复活用户删掉的节点），只经 onReplayOps 补齐缺失节点。
     */
    resumeFromCursor?: boolean;
};

export function watchCanvasAgentRun(runId: string, handlers: RunHandlers, options: WatchOptions = {}) {
    if (options.signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
        const resumeCursor = !options.fromStart && options.resumeFromCursor ? readCanvasAgentRunCursor(runId) : 0;
        const replayRepair: CanvasAgentReplayRepairState = { hasNode: handlers.hasNode || (() => false), repairedNodeIds: new Set() };
        /* 有游标时从 0 连上来：游标之前的事件只做数据补齐，之后的照常处理 */
        const stream = new EventSource(`/api/agent/runs/${encodeURIComponent(runId)}/events${options.fromStart || resumeCursor ? "?lastEventId=0" : ""}`);
        const filterOps = (ops: CanvasAgentOp[]) => filterCanvasAgentImageToolOps(runId, ops, options.imageTools);
        let appliedPlan = false;
        let connectionInterrupted = false;
        let reconciliation: Promise<void> | null = null;
        let settled = false;
        let paused: boolean | undefined;
        let latestStageKey: CanvasAgentStableStageKey = "planning";
        /** 已经有任务开跑过：执行器中途被重新认领（worker 恢复）时也会发 run.resumed，这时保持当前进度文案 */
        let executionStarted = false;
        let latestOutput: { nodeIds?: string[]; taskType?: "text" | "image" | "video" | "audio" } | undefined;
        const completedOutputNodeIds = new Set<string>();
        let latestFailedTask: { taskId: string; title?: string } | undefined;
        const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            /* 只在 run 真正走到终态时清游标；调用方中止（切页 / 卸载）或连接异常都保留，下次续看接着用 */
            if (options.resumeFromCursor && !abortedByCaller && !error) clearCanvasAgentRunCursor(runId);
            stream.close();
            options.signal?.removeEventListener("abort", abort);
            if (error) reject(error);
            else resolve();
        };
        let abortedByCaller = false;
        const abort = () => {
            abortedByCaller = true;
            finish();
        };
        options.signal?.addEventListener("abort", abort, { once: true });
        const read = <T>(event: Event) => JSON.parse((event as MessageEvent<string>).data) as T;
        const listen = (type: string, listener: (event: Event) => void) =>
            stream.addEventListener(type, (event) => {
                if (settled) return;
                /* run.snapshot 不带事件 id（lastEventId 沿用上一条），永远按实时处理 */
                const eventId = type === "run.snapshot" ? 0 : canvasAgentEventId(event);
                if (resumeCursor && eventId && eventId <= resumeCursor) {
                    if (type === "canvas.ops") appliedPlan = true;
                    const ops = canvasAgentReplayRepairOps(read<{ data?: { ops?: CanvasAgentOp[] } }>(event).data?.ops, replayRepair);
                    if (ops.length) handlers.onReplayOps?.(ops);
                    return;
                }
                listener(event);
                if (eventId && options.resumeFromCursor && !settled) writeCanvasAgentRunCursor(runId, eventId);
            });
        /* 过程区监听必须先于其它监听注册：run.completed 等终态监听会 finish()，之后注册的监听不再执行 */
        let process = emptyCanvasAgentProcess();
        if (handlers.onProcess) {
            for (const type of CANVAS_AGENT_PROCESS_EVENT_TYPES) {
                /* 过程区不走断点游标：它是整体替换的归约状态，续看时必须从头重算，否则会用残缺状态覆盖已存的过程 */
                stream.addEventListener(type, (event) => {
                    if (settled) return;
                    let payload: { data?: unknown; createdAt?: number };
                    try {
                        payload = read<{ data?: unknown; createdAt?: number }>(event);
                    } catch {
                        return;
                    }
                    const nextProcess = reduceCanvasAgentProcess(process, { id: (event as MessageEvent).lastEventId, type, data: payload.data, createdAt: payload.createdAt });
                    if (nextProcess === process) return;
                    const hadContent = hasCanvasAgentProcessContent(process);
                    process = nextProcess;
                    if (hadContent || hasCanvasAgentProcessContent(process)) handlers.onProcess?.(process);
                });
            }
        }
        const setPaused = (value: boolean) => {
            if (paused === value) return;
            paused = value;
            handlers.onPaused(value);
        };
        const reportStage = (stage: CanvasAgentRunStage) => {
            if (stage.key !== "reconnecting") latestStageKey = stage.key;
            handlers.onStage(stage);
        };
        const reconcileRun = async () => {
            if (await stopIfClientSessionExpired()) {
                reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: "登录状态已失效，任务仍可能在后台运行；重新登录后可继续查看" });
                abortedByCaller = true;
                finish();
                return;
            }
            try {
                const run = await getCreativeAgentRun(runId);
                if (settled) return;
                handlers.onRunUpdate?.(run);
                if (run.status === "completed") {
                    handlers.onAssistant("Agent 任务已完成，结果已经返回。", latestOutput);
                    finish();
                    return;
                }
                if (run.status === "cancelled") {
                    handlers.onAssistant("Agent 任务已取消。");
                    finish();
                    return;
                }
                if (run.status === "failed") {
                    const failed = run.tasks.find((task) => task.status === "failed");
                    if (!latestFailedTask && failed) handlers.onAssistant(`「${failed.title || "创作任务"}」执行失败：${failed.error || "生成服务暂时不可用"}`, { runId, taskId: failed.id, title: failed.title || "创作任务失败" });
                    else if (!latestFailedTask) handlers.onAssistant("Agent 执行失败", { runId, title: "Agent 执行失败" });
                    finish();
                    return;
                }
                if (run.status === "awaiting_confirmation") {
                    setPaused(false);
                    reportStage({ key: "plan", text: canvasAgentConfirmationStageText(run) });
                    return;
                }
                setPaused(run.status === "paused");
                reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: run.status === "paused" ? "任务仍在后台保存，当前处于暂停状态" : "任务仍在后台运行，正在恢复连接" });
            } catch (error) {
                if (settled) return;
                if (error instanceof ClientSessionExpiredError) {
                    reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: "登录状态已失效，任务仍可能在后台运行；重新登录后可继续查看" });
                    abortedByCaller = true;
                    finish();
                    return;
                }
                reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: "暂时无法确认实时状态，任务仍会在后台继续运行" });
            }
        };

        listen("run.planning", () => reportStage({ key: "planning", text: "正在理解你的想法，也在看看画布里的内容…" }));
        listen("run.planning.resumed", () => {
            /* 服务重启后从规划检查点续跑（不清空过程区，见 canvas-agent-process.ts） */
            setPaused(false);
            reportStage({ key: "planning", text: "服务重启，已从中断处继续规划…" });
        });
        listen("run.planning.context_ready", () => reportStage({ key: "planning", text: "画布内容已经准备好，正在为你整理创作思路…" }));
        listen("run.planning.model_connected", () => reportStage({ key: "planning", text: "正在生成方案…" }));
        listen("run.planning.repairing", () => reportStage({ key: "plan", text: "方案有不合规处，正在自动修正…" }));
        listen("run.planning.validating", () => reportStage({ key: "plan", text: "正在确认创作步骤，很快就可以开始…" }));
        listen("skills.selected", () => reportStage({ key: "skills", text: "正在挑选更合适的创作方式…" }));
        listen("run.quote_confirmation_required", () => {
            void reconcileRun();
        });
        listen("canvas.ops", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[]; reply?: string; decisions?: CanvasAgentDecision[] } }>(event);
            if (!appliedPlan && payload.data?.ops?.length) {
                appliedPlan = true;
                handlers.onPlan(filterOps(payload.data.ops), payload.data.reply?.trim() || undefined);
                const decisions = normalizeDecisions(payload.data.decisions);
                if (decisions.length) handlers.onDecisions?.(decisions);
            }
            reportStage({ key: "plan", text: "创作步骤已经准备好，马上开始处理…" });
        });
        listen("task.running", (event) => {
            const payload = read<{ data?: { title?: string; attempts?: number; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            executionStarted = true;
            reportStage({ key: "executing", text: `正在执行「${payload.data?.title || "创作任务"}」${Number(payload.data?.attempts) > 1 ? `（第 ${payload.data!.attempts} 次尝试）` : ""}` });
        });
        listen("task.created", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
        });
        listen("task.child.completed", (event) => {
            const payload = read<{ data?: ChildTaskEventData }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            executionStarted = true;
            for (const nodeId of payload.data?.outputNodeIds || []) completedOutputNodeIds.add(nodeId);
            latestOutput = { nodeIds: Array.from(completedOutputNodeIds), taskType: mergedOutputType(latestOutput?.taskType, payload.data?.type, completedOutputNodeIds.size) };
            /* 进度句只写进对话一次（带结果节点，可定位）；运行行换成「还剩几项」，不再把同一句再显示一遍 */
            handlers.onAssistant(childProgressText(payload.data), latestOutput);
            reportStage({ key: "executing", text: childRemainingText(payload.data) });
        });
        listen("task.child.failed", (event) => {
            const payload = read<{ data?: ChildTaskEventData }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            handlers.onAssistant(childProgressText(payload.data), latestOutput);
            reportStage({ key: "executing", text: childRemainingText(payload.data) });
        });
        listen("task.completed", (event) => {
            const payload = read<{ data?: { message?: string; title?: string; outputNodeIds?: string[]; type?: "text" | "image" | "video" | "audio"; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            /* 累计所有任务的结果节点：最后那句「已完成 N 个创作任务」要带上全部结果的缩略图，而不只是最后一个任务的 */
            for (const nodeId of payload.data?.outputNodeIds || []) completedOutputNodeIds.add(nodeId);
            latestOutput = { nodeIds: Array.from(completedOutputNodeIds), taskType: mergedOutputType(latestOutput?.taskType, payload.data?.type, completedOutputNodeIds.size) };
            handlers.onAssistant(payload.data?.message || `「${payload.data?.title || "创作任务"}」已完成，正在继续处理。`, latestOutput);
        });
        listen("task.failed", (event) => {
            const payload = read<{ data?: { taskId?: string; title?: string; error?: string; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            if (!payload.data?.taskId) return;
            latestFailedTask = { taskId: payload.data.taskId, title: payload.data.title };
            handlers.onAssistant(`「${payload.data.title || "创作任务"}」执行失败：${payload.data.error || "生成服务暂时不可用"}`, { taskType: undefined, nodeIds: [], ...latestFailedTask, runId });
        });
        listen("task.needs_review", (event) => {
            const payload = read<{ data?: { title?: string; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            reportStage({ key: "paused", text: `「${payload.data?.title || "创作任务"}」的上游创建结果待确认` });
        });
        listen("task.retry.requested", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
        });
        // 与服务端复盘事件对齐：needs_revision 只给出建议，不会自动重新生成。
        listen("run.review.needs_revision", (event) => {
            const review = normalizeReviewSuggestion(read<{ data?: unknown }>(event).data);
            if (review) handlers.onReview?.(review);
            reportStage({ key: "finalizing", text: "检查发现可以改进的地方，正在整理结果和建议" });
        });
        /* 执行阶段自纠偏：复盘发现问题，按建议重做部分任务后会再复盘一次 */
        listen("run.review.correcting", (event) => {
            const data = read<{ data?: { taskCount?: number } & Record<string, unknown> }>(event).data;
            const review = normalizeReviewSuggestion(data);
            if (review) handlers.onReview?.(review);
            const count = nonNegativeCount(data?.taskCount);
            reportStage({ key: "executing", text: count ? `检查发现 ${count} 项需要改进，正在按建议重新生成…` : "检查发现可以改进的地方，正在按建议重新生成…" });
        });
        listen("run.delete_confirmation_required", () => {
            void reconcileRun();
        });
        listen("run.budget_confirmation_required", () => {
            void reconcileRun();
        });
        listen("run.review.passed", () => reportStage({ key: "finalizing", text: "检查完成，正在整理结果" }));
        listen("run.review.unavailable", () => reportStage({ key: "finalizing", text: "正在整理已完成结果" }));
        listen("run.completed", (event) => {
            const payload = read<{ data?: { reply?: string; videoWorkflow?: { continuePrompt?: string; nextLabel?: string } } }>(event);
            handlers.onAssistant(payload.data?.reply || "创作计划与后台生成任务已全部完成。", latestOutput);
            handlers.onTerminalApplied?.();
            handlers.onCompleted?.({ ...(payload.data?.videoWorkflow ? { videoWorkflow: payload.data.videoWorkflow } : {}) });
            finish();
        });
        listen("run.failed", (event) => {
            const payload = read<{ data?: { message?: string } }>(event);
            if (!latestFailedTask) handlers.onAssistant(payload.data?.message || "Agent 执行失败", { runId, title: "Agent 执行失败" });
            handlers.onTerminalApplied?.();
            finish();
        });
        listen("run.cancelled", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[]; message?: string } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(filterOps(payload.data.ops));
            handlers.onAssistant(payload.data?.message?.trim() || "Agent 任务已取消。");
            handlers.onTerminalApplied?.();
            finish();
        });
        listen("run.paused", (event) => {
            const message = read<{ data?: { message?: string } }>(event).data?.message?.trim();
            setPaused(true);
            reportStage({ key: "paused", text: message || "任务已暂停，当前进度已经为你保存" });
        });
        listen("run.resumed", () => {
            /* 服务端确认报价后、或恢复执行器时都会发 run.resumed；只有之前真的暂停过才说「已继续」 */
            const wasPaused = paused === true;
            setPaused(false);
            if (!wasPaused && executionStarted) return;
            executionStarted = true;
            reportStage({ key: "executing", text: resumedStageText(wasPaused) });
        });
        listen("run.snapshot", (event) => {
            const payload = read<{ status?: string; tasks?: Array<{ id?: string; title?: string; status?: string; error?: string }> }>(event);
            if (payload.status === "cancelled") {
                handlers.onAssistant("Agent 任务已取消。");
                finish();
            }
            if (payload.status === "completed") {
                handlers.onAssistant("Agent 任务已完成，结果已经返回。");
                finish();
            }
            if (payload.status === "failed") {
                const failed = payload.tasks?.find((task) => task.status === "failed" && task.id);
                if (!latestFailedTask && failed?.id) handlers.onAssistant(`「${failed.title || "创作任务"}」执行失败：${failed.error || "生成服务暂时不可用"}`, { runId, taskId: failed.id, title: failed.title || "创作任务失败" });
                else if (!latestFailedTask) handlers.onAssistant("Agent 执行失败", { runId, title: "Agent 执行失败" });
                finish();
            }
            if (payload.status === "paused") setPaused(true);
            if (payload.status === "awaiting_confirmation") void reconcileRun();
            if (payload.status === "planning" || payload.status === "running") setPaused(false);
        });
        stream.onopen = () => {
            if (connectionInterrupted && !settled) reportStage({ key: latestStageKey, text: "连接已恢复，任务继续运行" });
            connectionInterrupted = false;
        };
        stream.onerror = () => {
            if (settled) return;
            connectionInterrupted = true;
            reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: "连接暂时中断，正在确认后台任务状态" });
            reconciliation ||= reconcileRun().finally(() => {
                reconciliation = null;
            });
        };
    });
}

const IMAGE_TOOL_STORAGE_PREFIX = "rainmind:canvas-agent-image-tools:";
const executedImageToolRunIds = new Set<string>();

function imageToolsExecuted(runId: string) {
    if (executedImageToolRunIds.has(runId)) return true;
    try {
        return globalThis.localStorage?.getItem(`${IMAGE_TOOL_STORAGE_PREFIX}${runId}`) === "1";
    } catch {
        return false;
    }
}

function markImageToolsExecuted(runId: string) {
    executedImageToolRunIds.add(runId);
    try {
        globalThis.localStorage?.setItem(`${IMAGE_TOOL_STORAGE_PREFIX}${runId}`, "1");
    } catch {
        // 隐私模式 / 配额满：只保留本页内存记录
    }
}

/** 剔除不该再执行的 run_image_tool：重放模式一律剔除；否则同一 run 只放行第一次 */
export function filterCanvasAgentImageToolOps(runId: string, ops: CanvasAgentOp[], mode?: "skip") {
    if (!ops.some((op) => op?.type === "run_image_tool")) return ops;
    if (mode === "skip" || imageToolsExecuted(runId)) return ops.filter((op) => op?.type !== "run_image_tool");
    markImageToolsExecuted(runId);
    /* 带上来源 run，画布执行完图像工具后把结果回写到这个 run */
    return ops.map((op) => (op?.type === "run_image_tool" ? { ...op, runId } : op));
}

const RUN_CURSOR_STORAGE_PREFIX = "rainmind:canvas-agent-cursor:";
const memoryRunCursors = new Map<string, number>();

function canvasAgentEventId(event: Event) {
    const value = Number((event as MessageEvent).lastEventId || 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

export function readCanvasAgentRunCursor(runId: string) {
    let stored = 0;
    try {
        stored = Number(globalThis.localStorage?.getItem(`${RUN_CURSOR_STORAGE_PREFIX}${runId}`) || 0);
    } catch {
        stored = 0;
    }
    const value = Math.max(Number.isFinite(stored) ? stored : 0, memoryRunCursors.get(runId) || 0);
    return value > 0 ? value : 0;
}

export function writeCanvasAgentRunCursor(runId: string, eventId: number) {
    if (!(eventId > (memoryRunCursors.get(runId) || 0))) return;
    memoryRunCursors.set(runId, eventId);
    try {
        globalThis.localStorage?.setItem(`${RUN_CURSOR_STORAGE_PREFIX}${runId}`, String(eventId));
    } catch {
        // 隐私模式 / 配额满：只保留本页内存游标
    }
}

export function clearCanvasAgentRunCursor(runId: string) {
    memoryRunCursors.delete(runId);
    try {
        globalThis.localStorage?.removeItem(`${RUN_CURSOR_STORAGE_PREFIX}${runId}`);
    } catch {
        // ignore
    }
}

export type CanvasAgentReplayRepairState = { hasNode: (id: string) => boolean; repairedNodeIds: Set<string> };

/**
 * 游标之前的事件只拿来补齐缺失（例如关页前画布还没自动保存）：
 * - add_node：只有节点不在画布上时才保留，并记下这些「补回来的」节点；
 * - update_node：只作用于本次补回来的节点（让补回的占位能走到最终结果），已在画布上的节点一律不动，
 *   避免把已完成节点打回 loading、覆盖用户之后的编辑；
 * - connect_nodes 保留（画布侧按端点去重）；delete / 选中 / 视口 / 生成 / 图像工具全部丢弃。
 */
export function canvasAgentReplayRepairOps(ops: CanvasAgentOp[] | undefined, state: CanvasAgentReplayRepairState) {
    return (Array.isArray(ops) ? ops : []).filter((op) => {
        if (op?.type === "add_node") {
            if (!op.id || state.repairedNodeIds.has(op.id)) return Boolean(op.id);
            if (state.hasNode(op.id)) return false;
            state.repairedNodeIds.add(op.id);
            return true;
        }
        if (op?.type === "update_node") return state.repairedNodeIds.has(op.id);
        return op?.type === "connect_nodes";
    });
}

function normalizeDecisions(value: unknown): CanvasAgentDecision[] {
    if (!Array.isArray(value)) return [];
    return value
        .flatMap((item) => {
            const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
            const label = typeof record.label === "string" ? record.label.trim() : "";
            const content = typeof record.value === "string" ? record.value.trim() : "";
            const reason = typeof record.reason === "string" ? record.reason.trim() : "";
            return label && content ? [{ label, value: content, ...(reason ? { reason } : {}) }] : [];
        })
        .slice(0, 6);
}

function normalizeReviewSuggestion(value: unknown): CanvasAgentReviewSuggestion | undefined {
    const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const summary = typeof record.summary === "string" ? record.summary.trim() : "";
    const issues = (Array.isArray(record.issues) ? record.issues : [])
        .flatMap((issue) => {
            const message = issue && typeof issue === "object" && typeof (issue as Record<string, unknown>).message === "string" ? ((issue as Record<string, unknown>).message as string).trim() : "";
            return message ? [{ message }] : [];
        })
        .slice(0, 3);
    return summary || issues.length ? { ...(summary ? { summary } : {}), issues } : undefined;
}

/** 关页期间可能已结束的 run：节点带 agentRunId 且仍在生成中 / 待核 */
export function collectPendingCanvasAgentRunIds(nodes: CanvasNodeData[]) {
    const ids = new Set<string>();
    for (const node of nodes) {
        const runId = node.metadata?.agentRunId;
        const status = node.metadata?.status;
        if (typeof runId === "string" && runId.trim() && (status === "loading" || status === "needs_review")) ids.add(runId.trim());
    }
    return Array.from(ids);
}

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);
const REPLAY_SKIPPED_OPS = new Set<string | undefined>(["select_nodes", "set_viewport", "run_generation", "run_image_tool"]);

/**
 * B1：结果 ops 只在浏览器应用，关页期间完成的 run 结果不会自己回到画布。
 * 打开画布时找出仍在转圈的 Agent 节点，对已经终态的 run 从游标 0 重放事件，只把 ops 应用到画布（add_node / update_node 按 id 幂等），
 * 不写对话、不改进度行，并跳过 run_image_tool。返回实际重放的 runId。
 */
export async function replayFinishedCanvasAgentRuns(input: {
    nodes: CanvasNodeData[];
    /** runId：这批 ops 属于哪个 run（记进该 run 的改动日志，「撤销本次」用） */
    onApplyOps: (ops: CanvasAgentOp[], runId: string) => void;
    skipRunIds?: Iterable<string>;
    signal?: AbortSignal;
    getRun?: (runId: string) => Promise<Pick<CreativeAgentRun, "id" | "status">>;
    watch?: typeof watchCanvasAgentRun;
}) {
    const skip = new Set(input.skipRunIds || []);
    const getRun = input.getRun || getCreativeAgentRun;
    const watch = input.watch || watchCanvasAgentRun;
    const replayed: string[] = [];
    for (const runId of collectPendingCanvasAgentRunIds(input.nodes)) {
        if (input.signal?.aborted) break;
        if (skip.has(runId)) continue;
        const run = await getRun(runId).catch(() => undefined);
        if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) continue;
        /* 重放只补数据：不抢用户当前的选中与视口，也不触发任何生成（run_generation）或图像工具 */
        const apply = (ops: CanvasAgentOp[]) => {
            const dataOps = ops.filter((op) => !REPLAY_SKIPPED_OPS.has(op?.type));
            if (dataOps.length) input.onApplyOps(dataOps, runId);
        };
        await watch(runId, { onPlan: apply, onOps: apply, onAssistant: () => undefined, onStage: () => undefined, onPaused: () => undefined }, { signal: input.signal, imageTools: "skip", fromStart: true }).catch(() => undefined);
        replayed.push(runId);
    }
    return replayed;
}

type ChildTaskEventData = {
    title?: string;
    type?: "text" | "image" | "video" | "audio";
    completedCount?: number;
    failedCount?: number;
    totalCount?: number;
    outputNodeIds?: string[];
    ops?: CanvasAgentOp[];
};

export function childProgressText(data?: ChildTaskEventData) {
    const completed = nonNegativeCount(data?.completedCount);
    const failed = nonNegativeCount(data?.failedCount);
    const total = Math.max(1, nonNegativeCount(data?.totalCount));
    return `「${data?.title || "创作任务"}」已完成 ${completed}/${total}${failed ? `，失败 ${failed}` : ""}`;
}

/** 多个任务的结果合在一条消息里：有任何非文本结果就不按「纯文本」处理（纯文本结果不显示定位/缩略图） */
function mergedOutputType(previous: OutputType | undefined, next: OutputType | undefined, count: number): OutputType | undefined {
    if (!previous || count <= 1) return next || previous;
    if (previous === "text") return next || previous;
    return previous;
}

type OutputType = "text" | "image" | "video" | "audio";

export function resumedStageText(wasPaused: boolean) {
    return wasPaused ? "已继续，正在从暂停处接着执行…" : "开始执行创作步骤…";
}

export function childRemainingText(data?: ChildTaskEventData) {
    const completed = nonNegativeCount(data?.completedCount);
    const failed = nonNegativeCount(data?.failedCount);
    const total = Math.max(1, nonNegativeCount(data?.totalCount));
    const remaining = Math.max(0, total - completed - failed);
    return remaining ? `正在生成「${data?.title || "创作任务"}」，还剩 ${remaining} 项…` : "正在整理生成结果…";
}

function nonNegativeCount(value: unknown) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/** 等待确认时运行行的文案：超预算 / 删除节点 / 视频报价。 */
export function canvasAgentConfirmationStageText(run: Pick<CreativeAgentRun, "budgetConfirmation" | "deleteConfirmation">) {
    if (run.budgetConfirmation) return "预计花费超出本次预算，请确认后继续";
    if (run.deleteConfirmation) return "要删除画布节点，请确认后再执行";
    return "视频任务报价已准备好，请确认后开始生成";
}
