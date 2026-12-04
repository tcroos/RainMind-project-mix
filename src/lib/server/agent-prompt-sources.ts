/**
 * 用户原话引用（借鉴 novanova sourcePromptId，CreationAgentOrchestrator.java:1832-1885）。
 *
 * 规划模型拿到 promptSources（current = 本轮原话，history-N = 近期用户消息），每个任务必须用 sourcePromptId 引用
 * 其中一条。服务端用引用回填原文：引用缺失或不存在直接拒绝（进入修复轮），不再用模型改写过的长提示词冒充用户原话。
 * 子任务只做二选一：keep（原样使用原话）/ optimize（使用规划给出的、只描述本任务的提示词）。
 */
import type { CreativeConversationContext } from "@/lib/creative-runtime-contract";

import type { AgentPlanSchemaIssue } from "./agent-plan-schema";
import type { AgentPlan } from "./agent-run-validation";

export type AgentPromptSource = { id: string; text: string };

const MAX_HISTORY_SOURCES = 10;

export function buildAgentPromptSources(currentPrompt: string, context?: Pick<CreativeConversationContext, "recentMessages">): AgentPromptSource[] {
    const sources: AgentPromptSource[] = [{ id: "current", text: currentPrompt }];
    const history = (context?.recentMessages || []).filter((message) => message.role === "user" && typeof message.content === "string" && message.content.trim() && message.content.trim() !== currentPrompt.trim());
    for (const message of history.slice(-MAX_HISTORY_SOURCES)) sources.push({ id: `history-${message.sequence}`, text: message.content.trim() });
    return sources;
}

export type ResolvedPromptSource = { sourcePromptId: string; sourcePrompt: string; promptStrategy: "keep" | "optimize" };

/** 校验每个任务的 sourcePromptId/promptStrategy，返回结构化问题；无问题时返回逐任务的原文。 */
export function resolvePlanPromptSources(plan: AgentPlan, sources: AgentPromptSource[]): { issues: AgentPlanSchemaIssue[]; resolved: ResolvedPromptSource[] } {
    const byId = new Map(sources.map((source) => [source.id, source.text]));
    const issues: AgentPlanSchemaIssue[] = [];
    const resolved: ResolvedPromptSource[] = [];
    plan.deliverables.forEach((item, index) => {
        const path = `$.deliverables[${index}]`;
        const id = typeof item.sourcePromptId === "string" ? item.sourcePromptId.trim() : "";
        const strategy = item.promptStrategy;
        if (!id) {
            issues.push({ path: `${path}.sourcePromptId`, code: "required", message: `任务「${item.title}」缺少 sourcePromptId，必须引用 promptSources 中的一条用户原话` });
            return;
        }
        const text = byId.get(id);
        if (!text?.trim()) {
            issues.push({ path: `${path}.sourcePromptId`, code: "invalid", message: `sourcePromptId ${JSON.stringify(id)} 不存在，可用值：${sources.map((source) => source.id).join("、")}` });
            return;
        }
        if (strategy !== "keep" && strategy !== "optimize") {
            issues.push({ path: `${path}.promptStrategy`, code: "enum", message: "promptStrategy 只能是 keep 或 optimize" });
            return;
        }
        if (strategy === "optimize" && !item.prompt?.trim()) issues.push({ path: `${path}.prompt`, code: "required", message: "promptStrategy=optimize 时 prompt 不能为空" });
        if (item.type === "audio" && !item.script?.trim()) issues.push({ path: `${path}.script`, code: "required", message: "配音任务必须在 script 中给出要朗读的台词原文" });
        resolved.push({ sourcePromptId: id, sourcePrompt: text.trim(), promptStrategy: strategy });
    });
    return { issues, resolved };
}

/** 生成任务真正送给媒体模型的提示词主体（不含任何 Skill 原文、统一约束块、内部路径）。 */
export function taskPromptBody(item: AgentPlan["deliverables"][number], source?: ResolvedPromptSource) {
    // 配音只读脚本：TTS 输入只放台词原文，声音风格走 voiceStyle/音色参数，不会被念出来。
    if (item.type === "audio") return (item.script?.trim() || item.prompt).trim();
    if (source?.promptStrategy === "keep") return source.sourcePrompt;
    return item.prompt.trim();
}

/** 按任务下标回填原文（不报错）：引用有效时返回原文，否则 undefined（沿用 prompt 字段）。 */
export function resolvePlanPromptSourcesByTask(plan: AgentPlan, sources: AgentPromptSource[]): Array<ResolvedPromptSource | undefined> {
    const byId = new Map(sources.map((source) => [source.id, source.text]));
    return plan.deliverables.map((item) => {
        const id = typeof item.sourcePromptId === "string" ? item.sourcePromptId.trim() : "";
        const text = id ? byId.get(id)?.trim() : undefined;
        if (!text || (item.promptStrategy !== "keep" && item.promptStrategy !== "optimize")) return undefined;
        return { sourcePromptId: id, sourcePrompt: text, promptStrategy: item.promptStrategy };
    });
}
