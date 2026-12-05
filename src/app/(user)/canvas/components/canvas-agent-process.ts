/**
 * Agent 消息里的「过程区」状态：流式思考、只读工具步骤、计划草稿条目。
 *
 * 由 SSE 事件纯函数归约而来：同一组事件无论一次收到、断线后按 Last-Event-ID 续收、还是刷新后从头重放，
 * 得到的状态都一样（按事件 id 去重；时间取服务端 createdAt，不取本地时钟）。面板只做整体替换，不做追加，
 * 因此重放不会出现重复的思考文本。
 */

export type CanvasAgentProcessStep = { key: string; name: string; summary: string; status: "running" | "done" | "failed"; result?: string };
export type CanvasAgentPlanDraftItem = { kind: "decision" | "deliverable" | "canvasAction"; index: number; title: string; type?: string };
export type CanvasAgentProcess = {
    thinking: string;
    /** 模型开始输出（model_connected）或第一段思考到达的服务端时间 */
    startedAt?: number;
    /** 最后一段思考到达的服务端时间 */
    thinkingEndedAt?: number;
    steps: CanvasAgentProcessStep[];
    planItems: CanvasAgentPlanDraftItem[];
    /** 已被校验通过的正式计划替换（不再是草稿） */
    planFinal?: boolean;
    /** 规划仍在进行：思考区展开、步骤可能还在跑 */
    active: boolean;
    lastEventId?: number;
};

export const CANVAS_AGENT_PROCESS_THINKING_LIMIT = 8000;
const MAX_STEPS = 24;
const MAX_PLAN_ITEMS = 30;

export const CANVAS_AGENT_PROCESS_EVENT_TYPES = [
    "run.planning",
    "run.planning.model_connected",
    "run.planning.thinking",
    "run.planning.tool_call",
    "run.planning.tool_result",
    "run.planning.plan_item",
    "run.planning.plan_draft_reset",
    "canvas.ops",
    "run.planned",
    "run.quote_confirmation_required",
    "run.delete_confirmation_required",
    "run.completed",
    "run.failed",
    "run.cancelled",
] as const;

const PLANNING_FINISHED = new Set(["canvas.ops", "run.planned", "run.quote_confirmation_required", "run.delete_confirmation_required", "run.completed", "run.failed", "run.cancelled"]);
const DRAFT_KINDS = new Set(["decision", "deliverable", "canvasAction"]);

export function emptyCanvasAgentProcess(): CanvasAgentProcess {
    return { thinking: "", steps: [], planItems: [], active: true };
}

export function hasCanvasAgentProcessContent(process: CanvasAgentProcess | undefined) {
    return Boolean(process && (process.thinking || process.steps.length || process.planItems.length));
}

export type CanvasAgentProcessEvent = { id?: string | number; type: string; data?: unknown; createdAt?: number };

export function reduceCanvasAgentProcess(state: CanvasAgentProcess, event: CanvasAgentProcessEvent): CanvasAgentProcess {
    const id = Number(event.id);
    if (Number.isFinite(id) && id > 0) {
        if (state.lastEventId !== undefined && id <= state.lastEventId) return state;
    }
    const next = (patch: Partial<CanvasAgentProcess>): CanvasAgentProcess => ({ ...state, ...patch, ...(Number.isFinite(id) && id > 0 ? { lastEventId: id } : {}) });
    const data = record(event.data);
    const at = typeof event.createdAt === "number" && Number.isFinite(event.createdAt) ? event.createdAt : undefined;
    const round = Number.isInteger(data.round) ? Number(data.round) : 0;
    switch (event.type) {
        case "run.planning":
            // 认领 / 重新规划：之前的过程作废，从头再来。
            return { ...emptyCanvasAgentProcess(), ...(Number.isFinite(id) && id > 0 ? { lastEventId: id } : {}) };
        case "run.planning.model_connected":
            return next({ active: true, startedAt: state.startedAt ?? at });
        case "run.planning.thinking": {
            const text = typeof data.text === "string" ? data.text : "";
            if (!text) return next({});
            const thinking = `${state.thinking}${text}`;
            return next({
                active: true,
                thinking: thinking.length > CANVAS_AGENT_PROCESS_THINKING_LIMIT ? `…${thinking.slice(thinking.length - CANVAS_AGENT_PROCESS_THINKING_LIMIT)}` : thinking,
                startedAt: state.startedAt ?? at,
                thinkingEndedAt: at ?? state.thinkingEndedAt,
            });
        }
        case "run.planning.tool_call": {
            const key = `${round}:${text(data.id) || state.steps.length}`;
            if (state.steps.some((step) => step.key === key)) return next({});
            const step: CanvasAgentProcessStep = { key, name: text(data.name) || "tool", summary: text(data.summary) || "读取画布", status: "running" };
            return next({ active: true, steps: [...state.steps, step].slice(-MAX_STEPS) });
        }
        case "run.planning.tool_result": {
            const key = `${round}:${text(data.id)}`;
            const ok = data.ok === true;
            const result = text(data.summary);
            const exists = state.steps.some((step) => step.key === key);
            const steps = exists
                ? state.steps.map((step) => (step.key === key ? { ...step, status: ok ? ("done" as const) : ("failed" as const), ...(result ? { result } : {}) } : step))
                : [...state.steps, { key, name: text(data.name) || "tool", summary: result || "读取画布", status: ok ? ("done" as const) : ("failed" as const) }].slice(-MAX_STEPS);
            return next({ steps });
        }
        case "run.planning.plan_item": {
            const item = draftItem(data);
            if (!item || state.planFinal) return next({});
            const planItems = [...state.planItems.filter((current) => !(current.kind === item.kind && current.index === item.index)), item].slice(0, MAX_PLAN_ITEMS);
            return next({ planItems });
        }
        case "run.planning.plan_draft_reset": {
            if (Array.isArray(data.items)) {
                const items = data.items
                    .map(record)
                    .map(draftItem)
                    .filter((item): item is CanvasAgentPlanDraftItem => Boolean(item))
                    .slice(0, MAX_PLAN_ITEMS);
                return next({ planItems: items, planFinal: text(data.reason) === "final" });
            }
            return next({ planItems: [], planFinal: false });
        }
        default:
            if (PLANNING_FINISHED.has(event.type)) {
                if (!state.active && !state.steps.some((step) => step.status === "running")) return state;
                // 规划结束：还在「运行中」的读取步骤按已结束处理（结果事件可能因断线未送达，状态以服务端为准）。
                return next({ active: false, steps: state.steps.map((step) => (step.status === "running" ? { ...step, status: "done" as const } : step)) });
            }
            return state;
    }
}

/** 存进对话消息的形态：思考保留尾部，避免撑大画布项目文档。 */
export function compactCanvasAgentProcess(process: CanvasAgentProcess): CanvasAgentProcess {
    return {
        ...process,
        thinking: process.thinking.length > CANVAS_AGENT_PROCESS_THINKING_LIMIT ? `…${process.thinking.slice(process.thinking.length - CANVAS_AGENT_PROCESS_THINKING_LIMIT)}` : process.thinking,
        steps: process.steps.slice(-MAX_STEPS),
        planItems: process.planItems.slice(0, MAX_PLAN_ITEMS),
    };
}

/** 思考用时（秒）：从模型开始输出到最后一段思考；还在思考时用传入的当前时间。 */
export function canvasAgentThinkingSeconds(process: CanvasAgentProcess, now = Date.now()) {
    if (!process.thinking || process.startedAt === undefined) return undefined;
    const end = process.active ? Math.max(now, process.thinkingEndedAt ?? now) : (process.thinkingEndedAt ?? process.startedAt);
    return Math.max(1, Math.round((end - process.startedAt) / 1000));
}

export const CANVAS_AGENT_PLAN_KIND_LABELS: Record<CanvasAgentPlanDraftItem["kind"], string> = { decision: "要点", deliverable: "产物", canvasAction: "画布操作" };
const TYPE_LABELS: Record<string, string> = {
    text: "文本",
    image: "图片",
    video: "视频",
    audio: "音频",
    read_nodes: "读取",
    create_node: "新建节点",
    update_node: "修改节点",
    delete_nodes: "删除节点",
    move_nodes: "移动",
    connect_nodes: "连线",
    group_nodes: "编组",
    image_tool: "图像工具",
};

export function canvasAgentPlanItemLabel(item: CanvasAgentPlanDraftItem) {
    const type = item.type ? TYPE_LABELS[item.type] || "" : "";
    return type ? `${type} · ${item.title}` : item.title;
}

function draftItem(value: Record<string, unknown>): CanvasAgentPlanDraftItem | undefined {
    const kind = text(value.kind);
    const title = text(value.title);
    const index = Number(value.index);
    if (!DRAFT_KINDS.has(kind) || !title || !Number.isInteger(index) || index < 0) return undefined;
    return { kind: kind as CanvasAgentPlanDraftItem["kind"], index, title, ...(text(value.type) ? { type: text(value.type) } : {}) };
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
