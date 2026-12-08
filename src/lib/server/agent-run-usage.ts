/**
 * Agent run 用量：文本调用的 token（规划 / 修复 / 复盘）与积分花费、生成任务积分、本次预算判定。
 *
 * - token：优先读上游返回的 usage（chat: usage.prompt_tokens/completion_tokens；responses: usage.input_tokens/output_tokens，
 *   流式时在 response.completed 事件的 response.usage；gemini: usageMetadata.promptTokenCount/candidatesTokenCount）。
 *   上游没给时按字符数估算（中日韩字符约 1 token/字，其余约 4 字符/token），标记 estimatedTokens，界面显示「约」。
 * - 积分：文本调用的已扣积分（采纳的计划 + 观察轮 + 复盘）记在 run.usage.textPoints；生成任务积分按生成任务记录汇总
 *   （成功的计实扣，进行中的计入「进行中」，失败 / 取消的已退回不计）。
 * - 预算：规划后「已花文本积分 + 预计任务积分」超过本次预算时停下请用户确认（确认后继续，取消则整轮取消）。
 */
import { createHash } from "node:crypto";
import { requestCreditCost } from "@/constant/credits";
import type { AuthSettings } from "@/lib/auth/store-types";
import type { AgentRun, AgentRunTask, AgentRunUsage } from "./agent-run-store";
import { generationTaskPointsCost, listStoredGenerationTaskRecordsByRunIds } from "./generation-task-store";
import { estimateTokenCount, type TokenUsage } from "./agent-token-usage";

export { createTokenUsageScanner, estimateTokenCount, readTokenUsage, readTokenUsageFromRaw, type TokenUsage } from "./agent-token-usage";

/** 一次调用的用量：有上游 usage 用它，没有就按输入消息与输出文本估算。 */
export function callTokenUsage(usage: TokenUsage | undefined, input: ReadonlyArray<{ content?: unknown }>, output: string): TokenUsage {
    if (usage && (usage.inputTokens || usage.outputTokens)) return usage;
    const inputText = input.map((message) => (typeof message.content === "string" ? message.content : "")).join("\n");
    return { inputTokens: estimateTokenCount(inputText), outputTokens: estimateTokenCount(output), estimated: true };
}

/** 累计一组调用的用量。 */
export function createAgentRunUsageMeter(initial?: AgentRunUsage) {
    const state: AgentRunUsage = { inputTokens: initial?.inputTokens || 0, outputTokens: initial?.outputTokens || 0, textPoints: initial?.textPoints || 0, ...(initial?.estimatedTokens ? { estimatedTokens: true } : {}), ...(initial?.estimatedTaskPoints !== undefined ? { estimatedTaskPoints: initial.estimatedTaskPoints } : {}) };
    return {
        addTokens(usage: TokenUsage | undefined) {
            if (!usage) return;
            state.inputTokens += usage.inputTokens;
            state.outputTokens += usage.outputTokens;
            if (usage.estimated) state.estimatedTokens = true;
        },
        addPoints(points: number | undefined) {
            if (Number.isFinite(points) && Number(points) > 0) state.textPoints = roundPoints(state.textPoints + Number(points));
        },
        setEstimatedTaskPoints(points: number) {
            state.estimatedTaskPoints = roundPoints(points);
        },
        snapshot: (): AgentRunUsage => ({ ...state }),
    };
}

export function roundPoints(value: number) {
    return Number(Math.max(0, value).toFixed(2));
}

/**
 * 规划后的预计任务积分：图片 / 音频按模型定价（与画布节点面板同一套 requestCreditCost），视频按服务端报价，文本任务按 0 计
 * （文本生成按实际 token 计费，预计时不计入）。
 */
export function estimateAgentRunTaskPoints(tasks: ReadonlyArray<AgentRunTask>, settings: Pick<AuthSettings, "modelPointCosts" | "logicalModels" | "imageTiers" | "generationPointMultipliers">) {
    let total = 0;
    for (const task of tasks) {
        if (task.status === "completed" || task.status === "cancelled") continue;
        if (task.type === "video") {
            const quoted = (task.videoQuotes || []).reduce((sum, item) => sum + (Number(item.quote.points) || 0), 0);
            total += quoted || (task.model ? requestCreditCost({ apiSource: "system", modelPointCosts: settings.modelPointCosts, logicalModels: settings.logicalModels, kind: "video", model: task.model, count: task.count || 1, videoSeconds: task.seconds, videoQuality: task.quality, generationPointMultipliers: settings.generationPointMultipliers }) : 0);
            continue;
        }
        if ((task.type !== "image" && task.type !== "audio") || !task.model) continue;
        total += requestCreditCost({
            apiSource: "system",
            modelPointCosts: settings.modelPointCosts,
            logicalModels: settings.logicalModels,
            imageTiers: settings.imageTiers,
            generationPointMultipliers: settings.generationPointMultipliers,
            kind: task.type,
            model: task.model,
            count: task.type === "image" ? task.count || 1 : 1,
            quality: task.type === "image" ? task.quality : undefined,
        });
    }
    return roundPoints(total);
}

export type AgentRunBudgetCheck = { exceeded: false } | { exceeded: true; digest: string; estimatedPoints: number; limitPoints: number; spentPoints: number };

/** 本次预算判定：已花（文本积分）+ 预计任务积分 > 预算时超出。digest 绑定 run + 金额，确认时必须带回。 */
export function checkAgentRunBudget(run: Pick<AgentRun, "id" | "budget">, spentPoints: number, estimatedTaskPoints: number): AgentRunBudgetCheck {
    const limit = run.budget?.limitPoints;
    if (!limit || limit <= 0) return { exceeded: false };
    const estimatedPoints = roundPoints(spentPoints + estimatedTaskPoints);
    if (estimatedPoints <= limit) return { exceeded: false };
    const digest = createHash("sha256").update(JSON.stringify([run.id, limit, estimatedPoints])).digest("hex").slice(0, 32);
    return { exceeded: true, digest, estimatedPoints, limitPoints: limit, spentPoints: roundPoints(spentPoints) };
}

export type AgentRunUsageSummary = {
    inputTokens: number;
    outputTokens: number;
    estimatedTokens?: boolean;
    textPoints: number;
    /** 已完成的生成任务实扣积分 */
    taskPoints: number;
    /** 仍在进行的生成任务（已预扣）积分 */
    pendingTaskPoints: number;
    /** 合计已花 = 文本 + 已完成任务 */
    spentPoints: number;
    /** 规划时的预计（文本 + 预计任务） */
    estimatedPoints?: number;
    budgetPoints?: number;
};

/** 汇总 run 的用量（读生成任务记录）。 */
export async function summarizeAgentRunUsage(run: Pick<AgentRun, "id" | "userId" | "usage" | "budget">, deps: { listTasks?: typeof listStoredGenerationTaskRecordsByRunIds } = {}): Promise<AgentRunUsageSummary> {
    const records = await (deps.listTasks || listStoredGenerationTaskRecordsByRunIds)([run.id], [run.userId]).catch(() => []);
    let taskPoints = 0;
    let pendingTaskPoints = 0;
    for (const item of records) {
        const points = generationTaskPointsCost(item.payload || {}) || Number(item.estimatedPoints) || 0;
        if (item.status === "success") taskPoints += points;
        else if (item.status === "pending" || item.status === "running" || item.status === "paused") pendingTaskPoints += points;
    }
    const usage = run.usage;
    const textPoints = usage?.textPoints || 0;
    return {
        inputTokens: usage?.inputTokens || 0,
        outputTokens: usage?.outputTokens || 0,
        ...(usage?.estimatedTokens ? { estimatedTokens: true } : {}),
        textPoints: roundPoints(textPoints),
        taskPoints: roundPoints(taskPoints),
        pendingTaskPoints: roundPoints(pendingTaskPoints),
        spentPoints: roundPoints(textPoints + taskPoints),
        ...(usage?.estimatedTaskPoints !== undefined ? { estimatedPoints: roundPoints(textPoints + usage.estimatedTaskPoints) } : {}),
        ...(run.budget?.limitPoints ? { budgetPoints: run.budget.limitPoints } : {}),
    };
}
