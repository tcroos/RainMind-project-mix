/**
 * 规划结果的服务端二次校验（工具 v2）：schema 结构 → 原话引用 → 画布短 ID 映射 → canvasActions 翻译。
 *
 * 任何一步出错都汇总成带路径的结构化问题（AgentPlanSchemaIssue），由执行器把问题原样回给规划模型修复一轮；
 * 全部通过时返回已经把短 ID 映射回真实节点 ID 的计划，以及可直接下发的画布 ops。
 */
import type { CreativeSurface } from "@/lib/creative-runtime-contract";

import { canvasNodeRefs, planCanvasActions, resolveCanvasNodeRef, type AgentCanvasActionPlan } from "./agent-canvas-tools";
import { formatAgentPlanIssues, stripNullFields, validateAgentPlanSchema, type AgentPlanSchemaIssue } from "./agent-plan-schema";
import { resolvePlanPromptSources, type AgentPromptSource } from "./agent-prompt-sources";
import type { AgentPlan } from "./agent-run-validation";

export type AgentPlanSemanticResult = { issues: AgentPlanSchemaIssue[]; plan: AgentPlan; canvasPlan: AgentCanvasActionPlan };

export function checkAgentPlanV2(plan: AgentPlan, rawArguments: string, context: { sources: AgentPromptSource[]; surface: CreativeSurface; snapshot: unknown; runId: string }): AgentPlanSemanticResult {
    const empty: AgentCanvasActionPlan = { ops: [], readSummaries: [], imageTools: [] };
    if (plan.intent === "conversation") return { issues: [], plan, canvasPlan: empty };
    const issues: AgentPlanSchemaIssue[] = [];
    // 结构校验只看任务与画布操作两块：foundation/brand 由服务端归一化兜底，不因此打回。
    // canvasActions 整体缺省等同于 []（旧渠道 / 非 strict 输出）。
    issues.push(...schemaIssues(rawArguments).filter((issue) => (issue.path.startsWith("$.deliverables") || issue.path.startsWith("$.canvasActions")) && !(issue.path === "$.canvasActions" && issue.code === "required")));
    issues.push(...resolvePlanPromptSources(plan, context.sources).issues);

    let mapped = plan;
    let canvasPlan = empty;
    if (context.surface === "canvas") {
        const refs = canvasNodeRefs(context.snapshot);
        mapped = {
            ...plan,
            deliverables: plan.deliverables.map((rawItem, index) => {
                // 参考图节点：短 ID / 角标解析成真实 ID，解析不了的静默丢弃（参考图只是增强，不为它打回计划）。
                const referenceNodeIds = Array.from(new Set((rawItem.referenceNodeIds || []).map((ref) => resolveCanvasNodeRef(ref, refs)).filter((id): id is string => Boolean(id))));
                const item = rawItem.referenceNodeIds ? { ...rawItem, referenceNodeIds } : rawItem;
                const value = item.targetNodeId?.trim();
                if (!value) return item;
                const id = resolveCanvasNodeRef(value, refs);
                if (!id) {
                    issues.push({ path: `$.deliverables[${index}].targetNodeId`, code: "invalid", message: `targetNodeId ${JSON.stringify(value)} 不在画布上，请使用 canvasSnapshot.nodes[].ref 中的短 ID，新建产物填 null` });
                    return { ...item, targetNodeId: undefined };
                }
                return { ...item, targetNodeId: id };
            }),
        };
        const actions = planCanvasActions(plan.canvasActions, context.snapshot, context.runId);
        issues.push(...actions.issues);
        canvasPlan = actions.plan;
    } else if (plan.canvasActions?.length) {
        // 非画布入口不执行画布操作，直接丢弃而不是打回：模型偶尔会照抄示例里的空结构之外的内容。
        mapped = { ...plan, canvasActions: [] };
    }
    const dedup = new Map(issues.map((issue) => [`${issue.path}|${issue.message}`, issue]));
    return { issues: Array.from(dedup.values()).slice(0, 20), plan: mapped, canvasPlan };
}

function schemaIssues(rawArguments: string) {
    try {
        return validateAgentPlanSchema(JSON.parse(rawArguments));
    } catch {
        return [];
    }
}

/** 修复轮追加给规划模型的消息：上一轮参数 + 逐条具体错误。 */
export function agentPlanRepairMessages(previousArguments: string, issues: AgentPlanSchemaIssue[]) {
    return [
        { role: "assistant", content: previousArguments.slice(0, 12_000) },
        {
            role: "user",
            content: `上一轮 create_agent_plan 参数没有通过服务端校验，具体问题如下：\n${formatAgentPlanIssues(issues)}\n\n请只修正这些问题，其余决策保持不变，重新返回完整的 create_agent_plan 参数 JSON。`,
        },
    ];
}

export { stripNullFields };

/** 计划参数是以 { 开头、却解析不了的 JSON（多为流式输出被截断）：返回一条可修复的问题，交给修复轮重发完整参数。 */
export function agentPlanJsonIssue(rawArguments: string): AgentPlanSchemaIssue | undefined {
    const text = rawArguments.replace(/^\uFEFF/u, "").trim();
    if (!text.startsWith("{")) return undefined;
    try {
        JSON.parse(text);
        return undefined;
    } catch (error) {
        return { path: "$", code: "invalid", message: `上一轮参数不是完整的 JSON（共 ${text.length} 字，${error instanceof Error ? error.message : "解析失败"}），可能被截断；请重新返回完整的 create_agent_plan 参数，内容可以更精简` };
    }
}
