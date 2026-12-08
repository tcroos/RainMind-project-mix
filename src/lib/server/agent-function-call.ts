import { normalizeCreativeFoundation, normalizeCreativeReview, type CreativeReview } from "@/lib/creative-agent-contract";
import type { CreativeGenerationMode } from "@/lib/creative-runtime-contract";
import type { TextPlanningProtocol } from "./text-planning-runtime";
import type { TokenUsage } from "./agent-token-usage";
import { validateAgentPlan, validateAgentPlanGenerationMode, type AgentPlan } from "./agent-run-validation";
import { stripNullFields } from "./agent-plan-schema";

export type AgentFunctionCallResult = { arguments: string; protocol?: TextPlanningProtocol; elapsedMs?: number; pointsCost?: number; pointsRemaining?: number; pointsRecordId?: string; transport?: "stream" | "complete"; fallbackReason?: string; /** 上游返回的 token 用量（没有时缺省，由调用方估算） */ usage?: TokenUsage };

/**
 * The planner model answered, but its plan failed validation. Carries whether the planning charge was refunded so the
 * run can tell the user both the real reason and what happened to their points, instead of a refund/lease error.
 */
export class AgentPlanInvalidError extends Error {
    readonly detail: string;
    readonly refunded: boolean;
    readonly refundError?: unknown;
    constructor(cause: unknown, refunded: boolean, refundError?: unknown) {
        const detail = cause instanceof Error && cause.message.trim() ? cause.message.trim() : "模型返回的创作计划无效";
        // User-facing: say what happened and what happened to the points. The model-level detail (which can contain
        // words like 「参数无效」 that the client maps to channel errors) stays in `detail` for logs/candidateFailures.
        super(
            refunded
                ? "Agent 这次没能整理出可执行的创作计划（模型输出的计划格式不对），本次规划费用已退回，请重试或换个说法"
                : "Agent 这次没能整理出可执行的创作计划（模型输出的计划格式不对），规划费用暂未退回，已记录待核对，请重试或换个说法",
        );
        this.name = "AgentPlanInvalidError";
        this.detail = detail;
        this.refunded = refunded;
        this.refundError = refundError;
    }
}

/** Run the refund for an invalid model answer without letting a refund failure replace the real validation error. */
async function refundInvalidCall(onInvalid: () => Promise<unknown>, label: string) {
    try {
        await onInvalid();
        return { refunded: true as const };
    } catch (refundError) {
        console.error(`${label} refund failed`, refundError instanceof Error ? refundError.message : refundError);
        return { refunded: false as const, refundError };
    }
}

export async function parseAgentPlanCall(
    call: AgentFunctionCallResult,
    onInvalid: () => Promise<unknown>,
    conversationFallback?: { objective: string; reply?: string },
    options?: { allowProjectHandoff?: boolean; requiredGenerationMode?: CreativeGenerationMode },
): Promise<AgentPlan> {
    try {
        const raw = parsePlanArguments(call.arguments, conversationFallback);
        const conversation = Boolean(conversationFallback) || raw.intent === "conversation";
        // 模型偶尔漏填 objective（严格 schema 下仍会发生）：生成计划用简报目标 / 回复首句兜底，不因此整轮作废。
        const briefObjective = raw.foundation && typeof raw.foundation === "object" ? (raw.foundation as { brief?: { objective?: unknown } }).brief?.objective : undefined;
        const fallbackObjective = typeof briefObjective === "string" && briefObjective.trim() ? briefObjective.trim() : typeof raw.reply === "string" && raw.reply.trim() ? raw.reply.trim().split(/[。！!\n]/u)[0]!.slice(0, 120) : "";
        const objective = conversationFallback?.objective || (typeof raw.objective === "string" && raw.objective.trim() ? raw.objective : fallbackObjective || (conversation ? "普通对话" : ""));
        // 决策摘要只是展示用：缺 label / value / reason 的条目直接丢掉，不因此让整轮计划作废（实测插话重规划时出现过空 value）。
        const decisions = Array.isArray(raw.decisions) ? raw.decisions.filter((item) => { const entry = item as Record<string, unknown> | null; return Boolean(entry && [entry.label, entry.value, entry.reason].every((field) => typeof field === "string" && field.trim())); }) : raw.decisions;
        const plan: unknown = {
            ...raw,
            ...(Array.isArray(raw.decisions) ? { decisions } : {}),
            objective,
            ...(options?.allowProjectHandoff === false ? { projectHandoff: undefined } : {}),
            ...(conversation
                ? {
                      intent: "conversation",
                      objective,
                      reply: typeof raw.reply === "string" && raw.reply.trim() ? raw.reply : conversationFallback?.reply,
                      decisions: [],
                      deliverables: [],
                      projectHandoff: undefined,
                  }
                : {}),
            foundation: normalizeCreativeFoundation(raw.foundation, objective),
        };
        validateAgentPlan(plan);
        validateAgentPlanGenerationMode(plan, options?.requiredGenerationMode);
        return plan;
    } catch (error) {
        const refund = await refundInvalidCall(onInvalid, "Agent plan");
        throw new AgentPlanInvalidError(error, refund.refunded, refund.refunded ? undefined : refund.refundError);
    }
}

function parsePlanArguments(value: string, conversationFallback?: { objective: string; reply?: string }) {
    try {
        const parsed = JSON.parse(value) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("模型返回的创作计划无效");
        // v2 strict schema 用 null 表示「未填写」；归一成缺省字段，下游保持可选语义（count:null 不能被当成 0）。
        return stripNullFields(parsed as Record<string, unknown>);
    } catch (error) {
        const reply = value.trim();
        if (conversationFallback && reply && !reply.startsWith("{") && !reply.startsWith("[")) return { intent: "conversation", objective: conversationFallback.objective, reply };
        throw error;
    }
}

export async function parseReviewCall(call: AgentFunctionCallResult, validIds: Set<string>, onInvalid: () => Promise<unknown>): Promise<CreativeReview | null> {
    try {
        const review = normalizeCreativeReview(JSON.parse(call.arguments), validIds);
        if (!review) throw new Error("模型返回的复盘结构无效");
        return review;
    } catch {
        await refundInvalidCall(onInvalid, "Creative review");
        return null;
    }
}
