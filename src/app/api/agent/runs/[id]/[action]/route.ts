import { after, NextResponse } from "next/server";
import { readJsonBodyResult } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { getAuthSettings } from "@/lib/auth/store";
import { resolveLogicalModel } from "@/lib/server/logical-model-router";
import { normalizeVideoRequotePatch } from "@/lib/server/agent-run-video-requote";
import { abortAgentRun } from "@/lib/server/agent-run-executor";
import { getAgentRun, setAgentRunStatus, updateAgentRunById, type AgentRun, type AgentRunStatus } from "@/lib/server/agent-run-store";
import { runGenerationTaskRecoveryBatch } from "@/lib/server/generation-task-recovery-service";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { withGenerationConcurrencyLimit } from "@/lib/server/generation-task-store";
import { fetchInternalApi, resolveInternalOrigin } from "@/lib/server/internal-origin";
import { publicAgentRun } from "@/lib/server/agent-run-public";
import { agentRunVideoQuoteDigest, agentRunVideoQuotePriceDigest, agentVideoQuotesExpired, quoteAgentVideoTasks } from "@/lib/server/agent-run-video-quotes";
import { agentTaskExecutionAttempt, agentTaskUnsubmittedVideoQuoteCopyIndexes } from "@/lib/server/agent-run-execution-helpers";
import { maintenanceWorkerContext, maintenanceWorkerContextHeaders, requestRuntimeCredential } from "@/lib/server/maintenance-auth";
import { agentRunPlannedImageTool, mergeAgentImageToolResult, normalizeAgentImageToolReport } from "@/lib/server/agent-run-image-tool-report";
import { listCreativeRunEvents } from "@/lib/server/creative-runtime-store";
import { normalizeLiveCanvasSnapshot } from "@/lib/server/agent-run-canvas-snapshot";
import { AgentRunUndoError, agentRunUndoAvailability, mergeClientAgentRunJournal, normalizeClientUndoResult, recordAgentRunUndo, undoAgentRunCanvasOnServer } from "@/lib/server/agent-run-canvas-undo";
import { addAgentRunSteer, answerAgentRunQuestion, AGENT_STEER_MAX_PER_RUN, isAgentRunInteractive, normalizeSteerText } from "@/lib/server/agent-run-interaction";

export const maxDuration = 2400;

const actions: Record<string, AgentRunStatus> = { pause: "paused", resume: "running" };

export async function POST(request: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    const { id, action } = await params;
    const parsed = await readJsonBodyResult<{ conversationId?: unknown; quoteDigest?: unknown; deleteDigest?: unknown; budgetDigest?: unknown }>(request);
    if (!parsed.ok) return NextResponse.json({ code: parsed.status, data: null, msg: parsed.message }, { status: parsed.status });
    const body = parsed.data;
    const expectedConversationId = typeof body?.conversationId === "string" ? body.conversationId.trim() : "";
    if (body?.conversationId !== undefined && !expectedConversationId) return NextResponse.json({ code: 400, data: null, msg: "对话标识无效" }, { status: 400 });
    const quoteDigest = typeof body?.quoteDigest === "string" ? body.quoteDigest.trim() : "";
    const deleteDigest = typeof body?.deleteDigest === "string" ? body.deleteDigest.trim() : "";
    const budgetDigest = typeof body?.budgetDigest === "string" ? body.budgetDigest.trim() : "";
    const status = actions[action];
    if (!status && action !== "retry" && action !== "cancel" && action !== "confirm" && action !== "image-tool" && action !== "canvas-live" && action !== "canvas-applied" && action !== "steer" && action !== "answer" && action !== "requote" && action !== "canvas-journal" && action !== "undo") return NextResponse.json({ code: 400, data: null, msg: "不支持的 Agent 操作" }, { status: 400 });
    const run = await getAgentRun(id);
    if (!run || (run.userId !== user.id && user.role !== "admin")) return NextResponse.json({ code: 404, data: null, msg: "Agent 任务不存在" }, { status: 404 });
    if (action === "image-tool") return reportAgentImageTool(run, body);
    if (action === "canvas-live") return reportAgentLiveCanvas(run, body);
    if (action === "canvas-applied") return reportAgentCanvasApplied(run);
    if (action === "canvas-journal") return reportAgentCanvasJournal(run, body);
    if (action === "undo") return undoAgentRunCanvas(run, body);
    if ((action === "steer" || action === "answer") && expectedConversationId && run.conversationId !== expectedConversationId) return NextResponse.json({ code: 409, data: null, msg: "当前对话与 Agent 任务不匹配" }, { status: 409 });
    if (action === "steer") return steerAgentRun(run, body);
    if (action === "answer") return answerAgentRun(run, body);
    const needsOwnerCredential = action === "confirm" || action === "resume" || action === "retry" || action === "cancel" || action === "requote";
    const ownerCredential = needsOwnerCredential ? resolveAgentRunCredential(request, run, user) : "";
    if (ownerCredential === null) return NextResponse.json({ code: 503, data: null, msg: "管理员代操作需要配置独立 Worker 令牌" }, { status: 503 });
    if (expectedConversationId && run.conversationId !== expectedConversationId) return NextResponse.json({ code: 409, data: null, msg: "当前对话与 Agent 任务不匹配" }, { status: 409 });
    if (action === "retry" && (run.status !== "failed" || run.tasks.length)) return NextResponse.json({ code: 409, data: null, msg: "只有规划阶段失败的任务可以整体重试" }, { status: 409 });
    if (action === "pause" && !["planning", "running"].includes(run.status)) return NextResponse.json({ code: 409, data: null, msg: "当前任务无法暂停" }, { status: 409 });
    if (action === "resume" && (run.status !== "paused" || run.cancellation)) return NextResponse.json({ code: 409, data: null, msg: run.cancellation ? "任务正在取消，无法恢复" : "只有暂停中的任务可以恢复" }, { status: 409 });
    if (action === "requote") return requoteAgentVideoTask(request, run, body, ownerCredential);
    if (action === "confirm" && run.budgetConfirmation) {
        // 超出本次预算的确认：digest 绑定 run + 预算 + 预计金额，确认的必须是用户看到的那个数。
        if (run.status !== "awaiting_confirmation" || !budgetDigest || budgetDigest !== run.budgetConfirmation.digest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "预计花费已变化，请检查后重新确认" }, { status: 409 });
        if (run.deleteConfirmation) {
            // 同一计划还要删除节点：预算确认后接着请用户确认删除。
            const next = await updateAgentRunById(
                run.id,
                { budgetConfirmation: undefined },
                { type: "run.delete_confirmation_required", data: { deleteDigest: run.deleteConfirmation.digest, nodes: run.deleteConfirmation.nodes.map(({ title, type, ref, action }) => ({ title, type, ref, action: action || "delete" })), message: run.deleteConfirmation.message, reply: run.pendingCanvasPlan?.reply } },
                ["awaiting_confirmation"],
            );
            if (!next) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
            return NextResponse.json({ code: 0, data: { run: publicAgentRun(next) }, msg: "已确认预算，请确认删除" });
        }
        return releaseAgentPendingPlan(request, run, ownerCredential, "budget");
    }
    if (action === "confirm" && run.deleteConfirmation) {
        // 删除节点二次确认：digest 绑定 runId + 节点 ID + 节点名，防止确认的不是用户看到的那批节点。
        if (run.status !== "awaiting_confirmation" || !deleteDigest || deleteDigest !== run.deleteConfirmation.digest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "待删除的节点已变化，请检查后重新确认" }, { status: 409 });
        if (run.videoQuoteDigest) {
            if (!quoteDigest || quoteDigest !== run.videoQuoteDigest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "报价列表已变化，请检查最新报价后确认" }, { status: 409 });
            const cleared = await updateAgentRunById(run.id, { deleteConfirmation: undefined }, { type: "run.delete.confirmed" }, ["awaiting_confirmation"], undefined, run.videoQuoteDigest);
            if (!cleared) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
            return confirmAgentVideoQuotes(request, cleared, quoteDigest, ownerCredential);
        }
        return confirmAgentCanvasDelete(request, run, ownerCredential);
    }
    if (action === "confirm") {
        if (run.status !== "awaiting_confirmation" || !run.videoQuoteDigest || !quoteDigest || quoteDigest !== run.videoQuoteDigest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "报价列表已变化，请检查最新报价后确认" }, { status: 409 });
        return confirmAgentVideoQuotes(request, run, quoteDigest, ownerCredential);
    }
    if (action === "resume" && run.status === "paused" && run.videoQuoteDigest) {
        const copyIndexes = new Map(run.tasks.map((task) => [task.id, agentTaskUnsubmittedVideoQuoteCopyIndexes(task)]));
        const quotedTasks = run.tasks.filter((task) => task.status !== "completed" && (copyIndexes.get(task.id)?.length || 0) > 0);
        if (quotedTasks.length) {
            const quoteTaskIds = new Set(quotedTasks.map((task) => task.id));
            const quoteScopeTasks = run.tasks.map((task) => ({
                ...task,
                videoQuotes: quoteTaskIds.has(task.id) ? task.videoQuotes?.filter((item) => copyIndexes.get(task.id)?.includes(item.copyIndex)) : undefined,
            }));
            const expired = agentVideoQuotesExpired(quoteScopeTasks);
            try {
                const refreshed = await quoteAgentVideoTasks({
                    run,
                    tasks: run.tasks,
                    origin: resolveInternalOrigin(new URL(request.url).origin),
                    cookie: ownerCredential,
                    settings: await getAuthSettings(),
                    attemptOverrides: new Map(quotedTasks.map((task) => [task.id, agentTaskExecutionAttempt(task)])),
                    taskIds: quoteTaskIds,
                    copyIndexes: new Map(quotedTasks.map((task) => [task.id, copyIndexes.get(task.id)!])),
                });
                const refreshedTasks = mergeAgentVideoQuotes(run.tasks, refreshed.tasks);
                const refreshedPrice = agentRunVideoQuotePriceDigest(refreshedTasks);
                const currentPrice = agentRunVideoQuotePriceDigest(run.tasks);
                if (expired || refreshedPrice !== currentPrice) {
                    const updated = await updateAgentRunById(run.id, { status: "awaiting_confirmation", tasks: refreshedTasks, videoQuoteDigest: agentRunVideoQuoteDigest(refreshedTasks), executionId: undefined }, { type: "run.quote_confirmation_required", data: { quoteDigest: agentRunVideoQuoteDigest(refreshedTasks) } }, ["paused"]);
                    return NextResponse.json({ code: 409, data: { run: publicAgentRun(updated || run) }, msg: expired ? "视频报价已过期，请重新确认后恢复" : "视频报价已变化，请重新确认后恢复" }, { status: 409 });
                }
                const refreshedRun = await updateAgentRunById(run.id, { tasks: refreshedTasks, videoQuoteDigest: agentRunVideoQuoteDigest(refreshedTasks) }, { type: "run.quote.refreshed" }, ["paused"]);
                if (!refreshedRun) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
            } catch (error) {
                return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: error instanceof Error ? error.message : "视频报价暂时无法核实" }, { status: 409 });
            }
        }
    }
    const limit = action === "resume" || action === "retry" ? (await getAuthSettings()).generationConcurrency.agent : 0;
    if (action === "cancel" && ["completed", "failed", "cancelled"].includes(run.status)) return NextResponse.json({ code: 409, data: null, msg: "当前任务无法取消" }, { status: 409 });
    if (action === "cancel") return cancelAgentRun(request, run, ownerCredential);
    if (action !== "resume") abortAgentRun(run.id);
    const mutate = async () => ({
        updated:
            action === "retry"
                ? await updateAgentRunById(
                      run.id,
                      {
                          status: "planning",
                          executionId: undefined,
                          tasks: [],
                          foundation: undefined,
                          projectHandoff: undefined,
                          projectHandoffEmitted: undefined,
                          review: undefined,
                          reviewed: false,
                          assetIds: [],
                          failure: undefined,
                          failureStage: undefined,
                          candidateFailures: undefined,
                          videoQuoteDigest: undefined,
                          liveCanvas: undefined,
                          canvasClientAppliedAt: undefined,
                          canvasWriteback: undefined,
                      },
                      { type: "run.retry.requested" },
                      ["failed"],
                  )
                : await setAgentRunStatus(run, status!),
    });
    const result = action === "resume" || action === "retry" ? await withGenerationConcurrencyLimit(run.userId, "agent", 10 * 60 * 1000, limit, mutate, run.id) : await mutate();
    if (result === null) return NextResponse.json({ code: 429, data: null, msg: `当前最多同时运行 ${limit} 个 Agent 任务` }, { status: 429 });
    const updated = result.updated;
    if (!updated) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
    const origin = resolveInternalOrigin(new URL(request.url).origin);
    const cookie = ownerCredential;
    if (action === "resume" || action === "retry") {
        await scheduleGenerationTask("agent", updated.id, { executionPhase: "created", nextPollAt: Date.now(), lastUpstreamStatus: action });
        after(() => runGenerationTaskRecoveryBatch({ origin, cookie, limit: 1, taskIds: [updated.id] }));
    } else {
        await scheduleGenerationTask("agent", updated.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: action });
    }
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated) }, msg: "OK" });
}

async function cancelAgentRun(request: Request, run: AgentRun, ownerCredential: string) {
    const origin = resolveInternalOrigin(new URL(request.url).origin);
    const cookie = ownerCredential;
    const children = run.tasks
        .filter((task) => (task.status === "running" || task.status === "needs_review") && ["text", "image", "video", "audio"].includes(task.type))
        .flatMap((task) => cancellableChildTaskIds(task).map((taskId) => ({ type: task.type, taskId })));
    const requestedAt = run.cancellation?.requestedAt || Date.now();
    const stopping = await updateAgentRunById(
        run.id,
        { status: "paused", executionId: undefined, cancellation: { requestedAt, pendingChildTaskIds: children.map((child) => child.taskId) } },
        { type: "run.cancel.requested", data: { pendingCount: children.length } },
        run.status === "awaiting_confirmation" ? ["awaiting_confirmation"] : ["planning", "running", "paused"],
    );
    if (!stopping) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
    abortAgentRun(run.id);
    await scheduleGenerationTask("agent", stopping.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "cancel_requested" });

    const results = await Promise.all(children.map((child) => cancelChildTask(child, origin, cookie)));
    const pending = results.filter((result) => !result.confirmed);
    if (pending.length) {
        const message = pending.map((result) => `${result.taskId}：${result.error || "取消状态待确认"}`).join("；");
        const updated = await updateAgentRunById(
            run.id,
            { cancellation: { requestedAt, pendingChildTaskIds: pending.map((result) => result.taskId), lastError: message } },
            { type: "run.cancel.pending", data: { pendingTaskIds: pending.map((result) => result.taskId) } },
            ["paused"],
        );
        return NextResponse.json({ code: 502, data: { run: publicAgentRun(updated || stopping), pendingCount: pending.length }, msg: "部分子任务取消状态尚未确认，请稍后再次取消" }, { status: 502 });
    }

    const latest = (await getAgentRun(run.id)) || stopping;
    const cancelled = await setAgentRunStatus(latest, "cancelled");
    if (!cancelled) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
    await scheduleGenerationTask("agent", cancelled.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "cancel" });
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(cancelled) }, msg: "OK" });
}

async function confirmAgentCanvasDelete(request: Request, run: AgentRun, ownerCredential: string) {
    return releaseAgentPendingPlan(request, run, ownerCredential, "delete");
}

/** 放行暂存的画布计划并继续执行：删除确认或超预算确认之后（视频报价确认走 confirmAgentVideoQuotes）。 */
async function releaseAgentPendingPlan(request: Request, run: AgentRun, ownerCredential: string, kind: "delete" | "budget") {
    const ops = run.pendingCanvasPlan?.ops || [];
    const hasTasks = run.tasks.some((task) => task.status !== "completed");
    const settings = await getAuthSettings();
    const limit = settings.generationConcurrency.agent;
    const event = { type: "canvas.ops", data: { ops, reply: run.pendingCanvasPlan?.reply, ...(kind === "delete" ? { deleteConfirmed: true } : { budgetConfirmed: true }), ...(run.decisions?.length ? { decisions: run.decisions } : {}) } };
    const mutate = async () => ({
        updated: hasTasks
            ? await updateAgentRunById(run.id, { status: "planning", executionId: undefined, deleteConfirmation: undefined, budgetConfirmation: undefined, pendingCanvasPlan: undefined }, event, ["awaiting_confirmation"])
            : await updateAgentRunById(
                  run.id,
                  { status: "completed", executionId: undefined, deleteConfirmation: undefined, budgetConfirmation: undefined, pendingCanvasPlan: undefined, reviewed: true, timings: { ...(run.timings || { requestAcceptedAt: run.createdAt }), runCompletedAt: Date.now() } },
                  event,
                  ["awaiting_confirmation"],
              ),
    });
    const result = hasTasks ? await withGenerationConcurrencyLimit(run.userId, "agent", 10 * 60 * 1000, limit, mutate, run.id) : await mutate();
    if (result === null) return NextResponse.json({ code: 429, data: null, msg: `当前最多同时运行 ${limit} 个 Agent 任务` }, { status: 429 });
    let updated = result.updated;
    if (!updated) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
    if (!hasTasks) {
        // 纯画布操作：ops 已下发，补一条完成事件让面板收尾。
        updated = (await updateAgentRunById(run.id, {}, { type: "run.completed", data: { completed: 0, reply: kind === "delete" ? "已删除所选节点。" : "已按计划更新画布。" } }, ["completed"])) || updated;
        await scheduleGenerationTask("agent", updated.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: `${kind}_confirmed` });
        return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated) }, msg: kind === "delete" ? "已确认删除" : "已确认预算" });
    }
    const origin = resolveInternalOrigin(new URL(request.url).origin);
    await scheduleGenerationTask("agent", updated.id, { executionPhase: "created", nextPollAt: Date.now(), lastUpstreamStatus: `${kind}_confirmed` });
    after(() => runGenerationTaskRecoveryBatch({ origin, cookie: ownerCredential, limit: 1, taskIds: [updated.id] }));
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated) }, msg: kind === "delete" ? "已确认删除并继续执行" : "已确认预算，继续执行" });
}

/**
 * 视频确认卡上改参数：只改一个还没提交过的视频任务的 model / seconds / ratio / quality，按新参数重新报价，
 * 更新报价摘要后仍停在 awaiting_confirmation，等用户按新报价确认（不会因为改参数直接开跑）。
 */
async function requoteAgentVideoTask(request: Request, run: AgentRun, body: unknown, ownerCredential: string) {
    if (run.status !== "awaiting_confirmation" || !run.videoQuoteDigest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "当前没有待确认的视频报价" }, { status: 409 });
    const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const patch = normalizeVideoRequotePatch(input);
    if (!patch.ok) return NextResponse.json({ code: 400, data: null, msg: patch.message }, { status: 400 });
    const task = run.tasks.find((item) => item.id === patch.taskId);
    if (!task || task.type !== "video" || task.status === "completed" || task.taskId || task.childTasks?.some((child) => child.id)) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "该视频任务已经开始，不能再修改参数" }, { status: 409 });
    const settings = await getAuthSettings();
    if (patch.values.model && !resolveLogicalModel(settings, "video", patch.values.model)) return NextResponse.json({ code: 400, data: null, msg: "所选视频模型当前不可用" }, { status: 400 });
    const origin = resolveInternalOrigin(new URL(request.url).origin);
    const edited = run.tasks.map((item) => (item.id === task.id ? { ...item, ...patch.values } : item));
    let requoted: Awaited<ReturnType<typeof quoteAgentVideoTasks>>;
    try {
        requoted = await quoteAgentVideoTasks({ run, tasks: edited, origin, cookie: ownerCredential, settings, taskIds: new Set([task.id]) });
    } catch (error) {
        return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: error instanceof Error ? `${error.message}，请换一组参数` : "这组参数暂时无法报价，请换一组参数" }, { status: 409 });
    }
    const tasks = edited.map((item) => (item.id === task.id ? requoted.tasks.find((next) => next.id === task.id) || item : item));
    const nextDigest = agentRunVideoQuoteDigest(tasks);
    if (!nextDigest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "这组参数暂时无法报价，请换一组参数" }, { status: 409 });
    const updated = await updateAgentRunById(run.id, { tasks, videoQuoteDigest: nextDigest }, { type: "run.quote_confirmation_required", data: { quoteDigest: nextDigest, taskId: task.id, requoted: true } }, ["awaiting_confirmation"], undefined, run.videoQuoteDigest);
    if (!updated) return NextResponse.json({ code: 409, data: { run: publicAgentRun((await getAgentRun(run.id)) || run) }, msg: "报价已变化，请刷新后重试" }, { status: 409 });
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated) }, msg: "已按新参数重新报价" });
}

async function confirmAgentVideoQuotes(request: Request, run: AgentRun, confirmedDigest: string, ownerCredential: string) {
    const settings = await getAuthSettings();
    const origin = resolveInternalOrigin(new URL(request.url).origin);
    const copyIndexes = new Map(run.tasks.map((task) => [task.id, agentTaskUnsubmittedVideoQuoteCopyIndexes(task)]));
    const quotedTasks = run.tasks.filter((task) => task.status !== "completed" && (copyIndexes.get(task.id)?.length || 0) > 0);
    const quotedTaskIds = new Set(quotedTasks.map((task) => task.id));
    let refreshed: Awaited<ReturnType<typeof quoteAgentVideoTasks>>;
    try {
        const quotedCopyIndexes = new Map(quotedTasks.map((task) => [task.id, copyIndexes.get(task.id)!]));
        const attemptOverrides = new Map(quotedTasks.map((task) => [task.id, agentTaskExecutionAttempt(task)]));
        refreshed = await quoteAgentVideoTasks({ run, tasks: run.tasks, origin, cookie: ownerCredential, settings, attemptOverrides, taskIds: quotedTaskIds, copyIndexes: quotedCopyIndexes });
    } catch (error) {
        const message = error instanceof Error ? error.message : "视频报价暂时无法核实";
        return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: `${message}，请取消并重新规划任务` }, { status: 409 });
    }
    const refreshedTasks = mergeAgentVideoQuotes(run.tasks, refreshed.tasks);
    const nextDigest = agentRunVideoQuoteDigest(refreshedTasks);
    const pricingChanged = agentRunVideoQuotePriceDigest(refreshedTasks) !== agentRunVideoQuotePriceDigest(run.tasks);
    const quoteScopeTasks = run.tasks.map((task) => ({ ...task, videoQuotes: quotedTaskIds.has(task.id) ? task.videoQuotes?.filter((item) => copyIndexes.get(task.id)?.includes(item.copyIndex)) : undefined }));
    const expired = agentVideoQuotesExpired(quoteScopeTasks);
    if (!nextDigest || confirmedDigest !== run.videoQuoteDigest) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "报价确认已过期，请检查最新报价后重试" }, { status: 409 });
    if (pricingChanged || expired) {
        const updated = await updateAgentRunById(run.id, { tasks: refreshedTasks, videoQuoteDigest: nextDigest }, { type: "run.quote_confirmation_required", data: { quoteDigest: nextDigest } }, ["awaiting_confirmation"], undefined, run.videoQuoteDigest);
        const latest = updated || (await getAgentRun(run.id)) || run;
        return NextResponse.json({ code: 409, data: { run: publicAgentRun(latest) }, msg: pricingChanged ? "视频报价或任务参数已变化，请检查更新后的报价后重新确认" : "视频报价已过期，请检查最新报价后重新确认" }, { status: 409 });
    }

    const limit = settings.generationConcurrency.agent;
    const result = await withGenerationConcurrencyLimit(
        run.userId,
        "agent",
        10 * 60 * 1000,
        limit,
        async () => ({
            updated: await updateAgentRunById(
                run.id,
                { status: "planning", executionId: undefined, tasks: refreshedTasks, videoQuoteDigest: nextDigest, pendingCanvasPlan: undefined },
                // The plan's canvas ops were held back while waiting for this confirmation; deliver them now so the
                // output nodes exist before the executor reports results into them.
                run.surface === "canvas" && run.pendingCanvasPlan?.ops.length ? { type: "canvas.ops", data: { ops: run.pendingCanvasPlan.ops, reply: run.pendingCanvasPlan.reply, quoteConfirmed: true, ...(run.decisions?.length ? { decisions: run.decisions } : {}) } } : { type: "run.quote.confirmed" },
                ["awaiting_confirmation"],
                undefined,
                run.videoQuoteDigest,
            ),
        }),
        run.id,
    );
    if (result === null) return NextResponse.json({ code: 429, data: null, msg: `当前最多同时运行 ${limit} 个 Agent 任务` }, { status: 429 });
    const updated = result.updated;
    if (!updated) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
    const cookie = ownerCredential;
    await scheduleGenerationTask("agent", updated.id, { executionPhase: "created", nextPollAt: Date.now(), lastUpstreamStatus: "quote_confirmed" });
    after(() => runGenerationTaskRecoveryBatch({ origin, cookie, limit: 1, taskIds: [updated.id] }));
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated) }, msg: "已确认报价并开始生成" });
}

async function cancelChildTask(child: { type: AgentRun["tasks"][number]["type"]; taskId: string }, origin: string, cookie: string) {
    const url = `${origin}/api/${child.type}-tasks/${encodeURIComponent(child.taskId)}`;
    const credentialHeaders = runtimeCredentialHeaders(cookie);
    try {
        const response = await fetchInternalApi(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", ...credentialHeaders },
            body: JSON.stringify({ status: "cancelled" }),
        });
        const result = await readChildTaskResponse(response);
        if ((response.ok && childTaskTerminal(result.status)) || response.status === 404) return { taskId: child.taskId, confirmed: true as const };
    } catch {
        // The request may have reached the child route. Confirm its persisted state below.
    }
    try {
        const response = await fetchInternalApi(url, { headers: credentialHeaders });
        if (response.status === 404) return { taskId: child.taskId, confirmed: true as const };
        const result = await readChildTaskResponse(response);
        if (response.ok && childTaskTerminal(result.status)) return { taskId: child.taskId, confirmed: true as const };
        return { taskId: child.taskId, confirmed: false as const, error: result.error || `子任务仍处于 ${result.status || response.status}` };
    } catch (error) {
        return { taskId: child.taskId, confirmed: false as const, error: error instanceof Error ? error.message : "无法读取子任务状态" };
    }
}

async function readChildTaskResponse(response: Response) {
    const payload = (await response.json().catch(() => null)) as { task?: { status?: unknown }; error?: unknown; msg?: unknown } | null;
    return {
        status: typeof payload?.task?.status === "string" ? payload.task.status.trim().toLowerCase() : "",
        error: typeof payload?.error === "string" ? payload.error : typeof payload?.msg === "string" ? payload.msg : "",
    };
}

function childTaskTerminal(status: string) {
    return ["success", "completed", "error", "failed", "cancelled", "canceled"].includes(status);
}

function cancellableChildTaskIds(task: AgentRun["tasks"][number]) {
    const childStatuses = new Map(task.childTasks?.map((child) => [child.id, child.status]) || []);
    const ids = new Set([...(task.taskIds || []), ...(task.taskId ? [task.taskId] : []), ...(task.childTasks?.map((child) => child.id) || [])]);
    return Array.from(ids).filter((taskId) => !childStatuses.has(taskId) || childStatuses.get(taskId) === "pending" || childStatuses.get(taskId) === "needs_review");
}

function resolveAgentRunCredential(request: Request, run: AgentRun, user: { id: string; role: string }) {
    if (run.userId === user.id) return requestRuntimeCredential(request, run.userId);
    if (user.role !== "admin") return null;
    try {
        return maintenanceWorkerContext(run.userId);
    } catch {
        return null;
    }
}

function runtimeCredentialHeaders(credential: string): Record<string, string> {
    const workerHeaders = maintenanceWorkerContextHeaders(credential);
    return workerHeaders || (credential ? { cookie: credential } : {});
}

function mergeAgentVideoQuotes(originalTasks: AgentRun["tasks"], refreshedTasks: AgentRun["tasks"]) {
    const refreshedById = new Map(refreshedTasks.map((task) => [task.id, task]));
    return originalTasks.map((task) => {
        const refreshed = refreshedById.get(task.id);
        if (!refreshed || task.type !== "video" || !task.videoQuotes?.length || !refreshed.videoQuotes?.length) return refreshed || task;
        const refreshedIndexes = new Set(refreshed.videoQuotes.map((item) => item.copyIndex));
        const preserved = task.videoQuotes.filter((item) => !refreshedIndexes.has(item.copyIndex));
        return { ...refreshed, videoQuotes: [...preserved, ...refreshed.videoQuotes].sort((left, right) => left.copyIndex - right.copyIndex) };
    });
}

/**
 * 运行中插话：只在画布 run 的规划阶段接受（已有任务 = 计划已定，补充要求请等这一轮结束后作为新消息发送）。
 * 规划在等用户回答反问时，插话会被当作自由回答。
 */
async function steerAgentRun(run: AgentRun, body: unknown) {
    const text = normalizeSteerText((body as { text?: unknown } | null)?.text);
    if (!text) return NextResponse.json({ code: 400, data: null, msg: "补充内容不能为空" }, { status: 400 });
    if (!isAgentRunInteractive(run)) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "计划已经确定，补充要求会在这一轮结束后作为新消息发送" }, { status: 409 });
    const result = await addAgentRunSteer(run.id, text);
    if (result.rejected === "limit") return NextResponse.json({ code: 429, data: null, msg: `一次任务最多补充 ${AGENT_STEER_MAX_PER_RUN} 次` }, { status: 429 });
    if (!result.run) {
        const latest = (await getAgentRun(run.id)) || run;
        return NextResponse.json({ code: 409, data: { run: publicAgentRun(latest) }, msg: "计划已经确定，补充要求会在这一轮结束后作为新消息发送" }, { status: 409 });
    }
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(result.run), steerId: result.id }, msg: "OK" });
}

/** 回答规划模型的反问（ask_user）；skip=true 表示交给 Agent 自行判断。 */
async function answerAgentRun(run: AgentRun, body: unknown) {
    const record = (body && typeof body === "object" ? body : {}) as { questionId?: unknown; answers?: unknown; skip?: unknown };
    const questionId = typeof record.questionId === "string" ? record.questionId.trim() : "";
    if (!questionId) return NextResponse.json({ code: 400, data: null, msg: "缺少问题标识" }, { status: 400 });
    if (!isAgentRunInteractive(run)) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: "任务已不在等待回答" }, { status: 409 });
    const result = await answerAgentRunQuestion(run.id, questionId, record.answers, record.skip === true);
    if (!result.run) return NextResponse.json({ code: result.error === "请至少回答一个问题" ? 400 : 409, data: null, msg: result.error || "任务已不在等待回答" }, { status: result.error === "请至少回答一个问题" ? 400 : 409 });
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(result.run) }, msg: "OK" });
}

/** 浏览器回报画布图像工具（run_image_tool）的执行结果：写进 run.imageToolResults 并发 run.image_tool.reported 事件。 */
/**
 * 中途读画布：规划期间浏览器把画布当前内容（含尚未自动保存的编辑）推上来，规划的只读工具优先读它。
 * 只接受画布 run 的规划阶段；快照按提交时同样的规则归一化（节点数、文本长度都有上限），不下发给前端。
 */
async function reportAgentLiveCanvas(run: AgentRun, body: unknown) {
    if (run.surface !== "canvas") return NextResponse.json({ code: 400, data: null, msg: "只有画布任务可以同步画布" }, { status: 400 });
    if (run.status !== "planning" && run.status !== "running") return NextResponse.json({ code: 409, data: null, msg: "任务已不在规划阶段" }, { status: 409 });
    const snapshot = normalizeLiveCanvasSnapshot((body as { snapshot?: unknown } | null)?.snapshot, run.projectId);
    if (!snapshot) return NextResponse.json({ code: 400, data: null, msg: "画布快照无效" }, { status: 400 });
    const updated = await updateAgentRunById(run.id, { liveCanvas: { snapshot, reportedAt: Date.now() } }, undefined, ["planning", "running"]);
    if (!updated) return NextResponse.json({ code: 409, data: null, msg: "任务已不在规划阶段" }, { status: 409 });
    return NextResponse.json({ code: 0, data: { accepted: true }, msg: "OK" });
}

/** 浏览器已把本 run 的结果应用到画布：服务端写回据此跳过，结果交给画布自动保存。 */
async function reportAgentCanvasApplied(run: AgentRun) {
    if (run.surface !== "canvas") return NextResponse.json({ code: 400, data: null, msg: "只有画布任务需要回报" }, { status: 400 });
    if (run.canvasClientAppliedAt || run.canvasWriteback) return NextResponse.json({ code: 0, data: { accepted: true }, msg: "OK" });
    const updated = await updateAgentRunById(run.id, { canvasClientAppliedAt: Date.now() }, undefined, ["planning", "running", "awaiting_confirmation", "paused", "completed", "failed", "cancelled"]);
    return NextResponse.json({ code: 0, data: { accepted: Boolean(updated) }, msg: "OK" });
}

/** 浏览器上报本 run 应用到画布的改动日志（「撤销本次」用），与服务端写回的日志合并保存。 */
async function reportAgentCanvasJournal(run: AgentRun, body: unknown) {
    if (run.surface !== "canvas") return NextResponse.json({ code: 400, data: null, msg: "只有画布任务需要回报" }, { status: 400 });
    if (run.canvasUndo) return NextResponse.json({ code: 0, data: { accepted: false }, msg: "本次改动已经撤销" });
    const journal = await mergeClientAgentRunJournal(run, body && typeof body === "object" ? (body as { journal?: unknown }).journal : undefined);
    return NextResponse.json({ code: 0, data: { accepted: Boolean(journal), nodeCount: journal?.nodes.length || 0 }, msg: "OK" });
}

/**
 * 撤销本次：
 * - phase=plan：返回服务端合并后的改动日志（浏览器与自己记的日志合并后在本地画布上回退）；
 * - phase=client：浏览器已在本地回退并自动保存，回报结果（回退了哪些、哪些因用户改过而跳过）；
 * - phase=server：浏览器没开着画布时由服务端直接回退数据库里的画布。
 */
async function undoAgentRunCanvas(run: AgentRun, body: unknown) {
    const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const phase = input.phase === "client" || input.phase === "server" ? input.phase : "plan";
    const availability = agentRunUndoAvailability(run);
    if (!availability.ok) return NextResponse.json({ code: 409, data: { run: publicAgentRun(run) }, msg: availability.message }, { status: 409 });
    try {
        if (phase === "plan") return NextResponse.json({ code: 0, data: { journal: run.canvasJournal || null }, msg: "OK" });
        if (phase === "client") {
            const result = normalizeClientUndoResult(input.result);
            const updated = await recordAgentRunUndo(run, { at: Date.now(), mode: "client", ...result });
            return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated), undo: updated.canvasUndo }, msg: "已撤销本次改动" });
        }
        const undone = await undoAgentRunCanvasOnServer(run.id);
        return NextResponse.json({ code: 0, data: { run: publicAgentRun(undone.run), undo: undone.undo }, msg: "已撤销本次改动" });
    } catch (error) {
        const status = error instanceof AgentRunUndoError ? error.status : 500;
        return NextResponse.json({ code: status, data: null, msg: error instanceof Error ? error.message : "撤销失败" }, { status });
    }
}

async function reportAgentImageTool(run: AgentRun, body: unknown) {
    const report = normalizeAgentImageToolReport(body);
    if (typeof report === "string") return NextResponse.json({ code: 400, data: null, msg: report }, { status: 400 });
    if (run.status === "cancelled") return NextResponse.json({ code: 409, data: null, msg: "任务已取消" }, { status: 409 });
    if (!agentRunPlannedImageTool(run, await listCreativeRunEvents(run.id), report)) return NextResponse.json({ code: 409, data: null, msg: "该任务没有对这个节点安排此图像工具" }, { status: 409 });
    const updated = await updateAgentRunById(
        run.id,
        { imageToolResults: mergeAgentImageToolResult(run.imageToolResults, report) },
        { type: "run.image_tool.reported", data: report },
        ["planning", "running", "awaiting_confirmation", "paused", "completed", "failed"],
    );
    if (!updated) return NextResponse.json({ code: 409, data: null, msg: "Agent 状态已变化，请刷新后重试" }, { status: 409 });
    return NextResponse.json({ code: 0, data: { run: publicAgentRun(updated) }, msg: "OK" });
}
