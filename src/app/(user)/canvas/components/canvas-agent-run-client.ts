import type { CanvasAgentOp } from "../utils/canvas-agent-ops";
import type { CanvasAgentRunStage, CanvasAgentStableStageKey } from "./canvas-agent-progress";
import { getCreativeAgentRun, type CreativeAgentRun } from "@/services/api/creative";
import { ClientSessionExpiredError, stopIfClientSessionExpired } from "@/services/api/session-expiration";

type RunHandlers = {
    onPlan: (ops: CanvasAgentOp[], reply: string) => void;
    onAssistant: (text: string, detail?: { nodeIds?: string[]; taskType?: "text" | "image" | "video" | "audio"; runId?: string; taskId?: string; title?: string }) => void;
    onStage: (stage: CanvasAgentRunStage) => void;
    onPaused: (paused: boolean) => void;
    onRunUpdate?: (run: CreativeAgentRun) => void;
    onOps: (ops: CanvasAgentOp[]) => void;
};

export function watchCanvasAgentRun(runId: string, handlers: RunHandlers, options: { signal?: AbortSignal } = {}) {
    if (options.signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
        const stream = new EventSource(`/api/agent/runs/${encodeURIComponent(runId)}/events`);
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
            stream.close();
            options.signal?.removeEventListener("abort", abort);
            if (error) reject(error);
            else resolve();
        };
        const abort = () => finish();
        options.signal?.addEventListener("abort", abort, { once: true });
        const listen = (type: string, listener: (event: Event) => void) =>
            stream.addEventListener(type, (event) => {
                if (!settled) listener(event);
            });
        const read = <T>(event: Event) => JSON.parse((event as MessageEvent<string>).data) as T;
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
                    reportStage({ key: "plan", text: run.deleteConfirmation ? "要删除画布节点，请确认后再执行" : "视频任务报价已准备好，请确认后开始生成" });
                    return;
                }
                setPaused(run.status === "paused");
                reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: run.status === "paused" ? "任务仍在后台保存，当前处于暂停状态" : "任务仍在后台运行，正在恢复连接" });
            } catch (error) {
                if (settled) return;
                if (error instanceof ClientSessionExpiredError) {
                    reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: "登录状态已失效，任务仍可能在后台运行；重新登录后可继续查看" });
                    finish();
                    return;
                }
                reportStage({ key: "reconnecting", resumeKey: latestStageKey, text: "暂时无法确认实时状态，任务仍会在后台继续运行" });
            }
        };

        listen("run.planning", () => reportStage({ key: "planning", text: "正在理解你的想法，也在看看画布里的内容…" }));
        listen("run.planning.context_ready", () => reportStage({ key: "planning", text: "画布内容已经准备好，正在为你整理创作思路…" }));
        listen("run.planning.model_connected", () => reportStage({ key: "planning", text: "创作思路已经理清，正在安排接下来的步骤…" }));
        listen("run.planning.validating", () => reportStage({ key: "plan", text: "正在确认创作步骤，很快就可以开始…" }));
        listen("skills.selected", () => reportStage({ key: "skills", text: "正在挑选更合适的创作方式…" }));
        listen("run.quote_confirmation_required", () => {
            void reconcileRun();
        });
        listen("canvas.ops", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[]; reply?: string } }>(event);
            if (!appliedPlan && payload.data?.ops?.length) {
                appliedPlan = true;
                handlers.onPlan(payload.data.ops, payload.data.reply || "创作计划已添加到画布，后台正在执行任务。");
            }
            reportStage({ key: "plan", text: "创作步骤已经准备好，马上开始处理…" });
        });
        listen("task.running", (event) => {
            const payload = read<{ data?: { title?: string; attempts?: number; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            executionStarted = true;
            reportStage({ key: "executing", text: `正在执行「${payload.data?.title || "创作任务"}」${payload.data?.attempts ? `（第 ${payload.data.attempts} 次）` : ""}` });
        });
        listen("task.created", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
        });
        listen("task.child.completed", (event) => {
            const payload = read<{ data?: ChildTaskEventData }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            executionStarted = true;
            for (const nodeId of payload.data?.outputNodeIds || []) completedOutputNodeIds.add(nodeId);
            latestOutput = { nodeIds: Array.from(completedOutputNodeIds), taskType: mergedOutputType(latestOutput?.taskType, payload.data?.type, completedOutputNodeIds.size) };
            /* 进度句只写进对话一次（带结果节点，可定位）；运行行换成「还剩几项」，不再把同一句再显示一遍 */
            handlers.onAssistant(childProgressText(payload.data), latestOutput);
            reportStage({ key: "executing", text: childRemainingText(payload.data) });
        });
        listen("task.child.failed", (event) => {
            const payload = read<{ data?: ChildTaskEventData }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            handlers.onAssistant(childProgressText(payload.data), latestOutput);
            reportStage({ key: "executing", text: childRemainingText(payload.data) });
        });
        listen("task.completed", (event) => {
            const payload = read<{ data?: { message?: string; title?: string; outputNodeIds?: string[]; type?: "text" | "image" | "video" | "audio"; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            /* 累计所有任务的结果节点：最后那句「已完成 N 个创作任务」要带上全部结果的缩略图，而不只是最后一个任务的 */
            for (const nodeId of payload.data?.outputNodeIds || []) completedOutputNodeIds.add(nodeId);
            latestOutput = { nodeIds: Array.from(completedOutputNodeIds), taskType: mergedOutputType(latestOutput?.taskType, payload.data?.type, completedOutputNodeIds.size) };
            handlers.onAssistant(payload.data?.message || `「${payload.data?.title || "创作任务"}」已完成，正在继续处理。`, latestOutput);
        });
        listen("task.failed", (event) => {
            const payload = read<{ data?: { taskId?: string; title?: string; error?: string; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            if (!payload.data?.taskId) return;
            latestFailedTask = { taskId: payload.data.taskId, title: payload.data.title };
            handlers.onAssistant(`「${payload.data.title || "创作任务"}」执行失败：${payload.data.error || "生成服务暂时不可用"}`, { taskType: undefined, nodeIds: [], ...latestFailedTask, runId });
        });
        listen("task.needs_review", (event) => {
            const payload = read<{ data?: { title?: string; ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            reportStage({ key: "paused", text: `「${payload.data?.title || "创作任务"}」的上游创建结果待确认` });
        });
        listen("task.retry.requested", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
        });
        // 与服务端复盘事件对齐：needs_revision 只给出建议，不会自动重新生成。
        listen("run.review.needs_revision", () => reportStage({ key: "finalizing", text: "检查发现可以改进的地方，正在整理结果和建议" }));
        listen("run.delete_confirmation_required", () => {
            void reconcileRun();
        });
        listen("run.review.passed", () => reportStage({ key: "finalizing", text: "检查完成，正在整理结果" }));
        listen("run.review.unavailable", () => reportStage({ key: "finalizing", text: "正在整理已完成结果" }));
        listen("run.completed", (event) => {
            const payload = read<{ data?: { reply?: string } }>(event);
            handlers.onAssistant(payload.data?.reply || "创作计划与后台生成任务已全部完成。", latestOutput);
            finish();
        });
        listen("run.failed", (event) => {
            const payload = read<{ data?: { message?: string } }>(event);
            if (!latestFailedTask) handlers.onAssistant(payload.data?.message || "Agent 执行失败", { runId, title: "Agent 执行失败" });
            finish();
        });
        listen("run.cancelled", (event) => {
            const payload = read<{ data?: { ops?: CanvasAgentOp[] } }>(event);
            if (payload.data?.ops?.length) handlers.onOps(payload.data.ops);
            handlers.onAssistant("Agent 任务已取消。");
            finish();
        });
        listen("run.paused", () => {
            setPaused(true);
            reportStage({ key: "paused", text: "任务已暂停，当前进度已经为你保存" });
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
