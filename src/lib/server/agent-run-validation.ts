import type { CreativeFoundation } from "@/lib/creative-agent-contract";
import type { CreativeGenerationMode, CreativeProjectHandoffPlan } from "@/lib/creative-runtime-contract";
import { agentTaskResultItems } from "@/lib/server/agent-run-result-items";
import type { AgentCanvasAction } from "./agent-canvas-tools";

export type AgentPlan = {
    intent?: "conversation" | "generation";
    objective: string;
    audience?: string;
    reply?: string;
    skillIds?: string[];
    decisions?: Array<{ label: string; value: string; reason: string }>;
    foundation: CreativeFoundation;
    brand?: { summary?: string; colors?: string[]; visualKeywords?: string[] };
    projectHandoff?: CreativeProjectHandoffPlan;
    deliverables: Array<{
        id?: string;
        targetNodeId?: string;
        title: string;
        type: "text" | "image" | "video" | "audio";
        model?: string;
        prompt: string;
        /** 引用 promptSources 中的用户原话（current / history-N），服务端回填原文。 */
        sourcePromptId?: string;
        /** keep=原样使用原话；optimize=使用 prompt。 */
        promptStrategy?: "keep" | "optimize";
        /** 配音台词原文：TTS 只读这段。 */
        script?: string;
        /** 配音声音风格（不朗读）。 */
        voiceStyle?: string;
        count?: number;
        ratio?: string;
        quality?: string;
        seconds?: number;
        voice?: string;
        format?: string;
        generateAudio?: boolean;
        watermark?: boolean;
        speed?: number;
        dependencies?: string[];
        assetIds?: string[];
        /** 仅画布：作为参考图的已有图片节点（短 ID，语义校验后为真实 ID）；视频任务第一个作为首帧。 */
        referenceNodeIds?: string[];
    }>;
    /** 工具 v2：画布结构操作（批量 apply_ops）。 */
    canvasActions?: AgentCanvasAction[];
    /** 视频引导创作工作流的本轮状态（见 agent-video-workflow.ts）；其他情况省略。 */
    videoWorkflow?: unknown;
};

export function validateAgentPlan(value: unknown): asserts value is AgentPlan {
    const plan = value as AgentPlan;
    if (!plan?.objective?.trim() || !Array.isArray(plan.deliverables)) throw new Error(`模型返回的创作计划无效：缺少${!plan?.objective?.trim() ? " objective" : ""}${!Array.isArray(plan?.deliverables) ? " deliverables" : ""}`);
    if (plan.skillIds !== undefined && (!Array.isArray(plan.skillIds) || plan.skillIds.some((id) => typeof id !== "string" || !id.trim()))) throw new Error("模型返回的技能选择无效");
    if (plan.intent === "conversation") {
        if (!plan.reply?.trim() || plan.deliverables.length || plan.projectHandoff) throw new Error("模型返回的对话结果无效");
        return;
    }
    if (plan.canvasActions !== undefined && !Array.isArray(plan.canvasActions)) throw new Error("模型返回的画布操作无效");
    if (!plan.deliverables.length && !plan.projectHandoff && !plan.canvasActions?.length) throw new Error("模型返回的创作计划无效");
    if (
        plan.projectHandoff &&
        (!["canvas", "drama"].includes(plan.projectHandoff.surface) ||
            !plan.projectHandoff.title?.trim() ||
            (plan.projectHandoff.ratio !== undefined && plan.projectHandoff.ratio !== "9:16" && plan.projectHandoff.ratio !== "16:9") ||
            (plan.projectHandoff.assetIds !== undefined && (!Array.isArray(plan.projectHandoff.assetIds) || plan.projectHandoff.assetIds.some((id) => typeof id !== "string" || !id.trim()))))
    )
        throw new Error("模型返回的项目交接参数无效");
    if (
        plan.deliverables.some(
            (item) =>
                !item?.title?.trim() ||
                (typeof item?.prompt !== "string" || (!item.prompt.trim() && item.promptStrategy !== "keep")) ||
                !["text", "image", "video", "audio"].includes(item.type) ||
                (item.count !== undefined && (!Number.isSafeInteger(Number(item.count)) || Number(item.count) <= 0)) ||
                (item.seconds !== undefined && (!Number.isFinite(Number(item.seconds)) || Number(item.seconds) <= 0)) ||
                (item.generateAudio !== undefined && typeof item.generateAudio !== "boolean") ||
                (item.watermark !== undefined && typeof item.watermark !== "boolean") ||
                (item.speed !== undefined && (!Number.isFinite(Number(item.speed)) || Number(item.speed) <= 0)) ||
                (item.assetIds !== undefined && (!Array.isArray(item.assetIds) || item.assetIds.some((id) => typeof id !== "string" || !id.trim()))),
        )
    )
        throw new Error("模型返回的任务参数无效");
    if (plan.decisions && (!Array.isArray(plan.decisions) || plan.decisions.some((item) => !item?.label?.trim() || !item?.value?.trim() || !item?.reason?.trim()))) throw new Error("模型返回的决策摘要无效");
    const ids = new Set(plan.deliverables.map((item, index) => item.id?.trim() || `task-${index}`));
    if (ids.size !== plan.deliverables.length || plan.deliverables.some((item) => item.dependencies?.some((dependency) => typeof dependency !== "string" || !ids.has(dependency.trim())))) throw new Error("模型返回的任务依赖无效");
    assertAcyclicDependencies(plan);
}

export function validateAgentPlanGenerationMode(plan: AgentPlan, mode?: CreativeGenerationMode) {
    if (!mode) return;
    if (plan.intent === "conversation" || plan.projectHandoff || !plan.deliverables.length || plan.deliverables.some((item) => item.type !== mode)) throw new Error("模型返回的创作类型与用户选择不一致");
}

export function validateAgentTaskResult(type: AgentPlan["deliverables"][number]["type"], value: unknown) {
    if (!value || typeof value !== "object") throw new Error("生成任务完成但没有返回有效产物");
    const items = agentTaskResultItems(value);
    if (type === "text" && !items.some((item) => typeof item.content === "string" && item.content.trim())) throw new Error("文本任务没有返回有效内容");
    if (type !== "text" && !items.some(validMediaRecord)) throw new Error(`${type === "image" ? "图片" : type === "video" ? "视频" : "音频"}任务没有返回有效产物`);
}

export function agentTaskCopies(type: AgentPlan["deliverables"][number]["type"], count: number) {
    return type === "image" || type === "video" ? Math.max(1, Number.isSafeInteger(Number(count)) ? Math.floor(Number(count)) : 1) : 1;
}

export function resolveAgentTaskCount(type: AgentPlan["deliverables"][number]["type"], planned: unknown, skillDefault: unknown, canvasDefault: unknown) {
    if (type !== "image" && type !== "video") return 1;
    const value = Number(planned) || Number(skillDefault) || Number(canvasDefault) || 1;
    return Math.max(1, Number.isSafeInteger(value) ? Math.floor(value) : 1);
}

export function resolveAgentVideoSeconds(type: AgentPlan["deliverables"][number]["type"], planned: unknown, skillDefault: unknown, backendDefault: unknown) {
    if (type !== "video") return undefined;
    const value = [planned, skillDefault, backendDefault].map(Number).find((item) => Number.isFinite(item) && item > 0) || 5;
    return Math.max(1, Math.floor(value));
}

function assertAcyclicDependencies(plan: AgentPlan) {
    const dependencies = new Map(plan.deliverables.map((item, index) => [item.id?.trim() || `task-${index}`, (item.dependencies || []).map((dependency) => dependency.trim())]));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string) => {
        if (visiting.has(id)) throw new Error("模型返回的任务依赖存在循环");
        if (visited.has(id)) return;
        visiting.add(id);
        for (const dependency of dependencies.get(id) || []) visit(dependency);
        visiting.delete(id);
        visited.add(id);
    };
    for (const id of dependencies.keys()) visit(id);
}

export function agentChildTaskTerminal(status: unknown): "success" | "error" | "cancelled" | null {
    const value = typeof status === "string" ? status.trim().toLowerCase() : "";
    if (value === "success") return "success";
    if (value === "error") return "error";
    if (value === "cancelled" || value === "canceled") return "cancelled";
    return null;
}

function validMediaRecord(value: unknown) {
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    return [record.dataUrl, record.url, record.remoteUrl, record.serverUrl].some((item) => typeof item === "string" && item.trim());
}
