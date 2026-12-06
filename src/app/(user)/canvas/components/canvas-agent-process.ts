/**
 * Agent 消息里的「过程区」状态：流式思考、只读工具步骤、计划草稿条目。
 *
 * 由 SSE 事件纯函数归约而来：同一组事件无论一次收到、断线后按 Last-Event-ID 续收、还是刷新后从头重放，
 * 得到的状态都一样（按事件 id 去重；时间取服务端 createdAt，不取本地时钟）。面板只做整体替换，不做追加，
 * 因此重放不会出现重复的思考文本。
 */

export type CanvasAgentProcessStep = { key: string; name: string; summary: string; status: "running" | "done" | "failed"; result?: string };
export type CanvasAgentPlanDraftItem = { kind: "decision" | "deliverable" | "canvasAction"; index: number; title: string; type?: string };
export type CanvasAgentProcessQuestionItem = { id: string; question: string; options?: string[] };
/** Agent 的反问：pending 时面板显示问答卡片。 */
export type CanvasAgentProcessQuestion = {
    id: string;
    questions: CanvasAgentProcessQuestionItem[];
    status: "pending" | "answered" | "skipped" | "timeout" | "expired";
    expiresAt?: number;
    answers?: Array<{ id: string; answer: string }>;
};
export type CanvasAgentProcess = {
    thinking: string;
    question?: CanvasAgentProcessQuestion;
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
    "run.planning.steer",
    "run.planning.question",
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
        case "run.planning.steer": {
            const status = text(data.status) === "applied" ? "applied" : "queued";
            if (status === "queued") {
                const steerId = text(data.id);
                const content = text(data.text);
                if (!steerId || !content) return next({});
                const key = `steer:${steerId}`;
                if (state.steps.some((step) => step.key === key)) return next({});
                return next({ steps: [...state.steps, { key, name: "steer", summary: `你补充：${clip(content, 60)}`, status: "running" as const, result: "等待 Agent 读取" }].slice(-MAX_STEPS) });
            }
            const ids = new Set(Array.isArray(data.ids) ? data.ids.map(text).filter(Boolean) : []);
            return next({ steps: markSteers(state.steps, ids, "已读到") });
        }
        case "run.planning.question": {
            const questionId = text(data.id);
            if (!questionId) return next({});
            const status = text(data.status);
            const key = `ask:${questionId}`;
            if (status === "pending") {
                const questions = (Array.isArray(data.questions) ? data.questions : []).map(record).flatMap((item): CanvasAgentProcessQuestionItem[] => {
                    const id = text(item.id);
                    const question = text(item.question);
                    if (!id || !question) return [];
                    const options = Array.isArray(item.options) ? item.options.map(text).filter(Boolean) : [];
                    return [{ id, question, ...(options.length ? { options } : {}) }];
                });
                if (!questions.length) return next({});
                const expiresAt = Number(data.expiresAt);
                const steps = state.steps.some((step) => step.key === key) ? state.steps : [...state.steps, { key, name: "ask_user", summary: `向你提问：${clip(questions[0].question, 60)}`, status: "running" as const, result: "等待你的回答" }].slice(-MAX_STEPS);
                return next({ active: true, steps, question: { id: questionId, questions, status: "pending", ...(Number.isFinite(expiresAt) ? { expiresAt } : {}) } });
            }
            if (status !== "answered" && status !== "skipped" && status !== "timeout") return next({});
            const answers = (Array.isArray(data.answers) ? data.answers : []).map(record).flatMap((item) => (text(item.id) && text(item.answer) ? [{ id: text(item.id), answer: text(item.answer) }] : []));
            const result = status === "answered" ? `你回答：${clip(answers.map((item) => item.answer).join("；"), 60)}` : status === "skipped" ? "你让 Agent 自行判断" : "未回答，Agent 自行判断";
            const steerIds = new Set(Array.isArray(data.steerIds) ? data.steerIds.map(text).filter(Boolean) : []);
            const steps = markSteers(state.steps, steerIds, "作为回答").map((step) => (step.key === key ? { ...step, status: "done" as const, result } : step));
            const question = state.question?.id === questionId ? { ...state.question, status: status as CanvasAgentProcessQuestion["status"], ...(answers.length ? { answers } : {}) } : state.question;
            return next({ steps, question });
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
                // 规划结束：还在「运行中」的读取步骤按已结束处理（结果事件可能因断线未送达，状态以服务端为准）；没等到回答的问题失效。
                return next({
                    active: false,
                    steps: state.steps.map((step) => (step.status === "running" ? { ...step, status: "done" as const, ...(step.name === "steer" ? { result: "未赶上本次规划" } : step.name === "ask_user" ? { result: "已结束" } : {}) } : step)),
                    ...(state.question?.status === "pending" ? { question: { ...state.question, status: "expired" as const } } : {}),
                });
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
    arrange_nodes: "整理排版",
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

function markSteers(steps: CanvasAgentProcessStep[], ids: Set<string>, result: string) {
    if (!ids.size) return steps;
    return steps.map((step) => (step.name === "steer" && ids.has(step.key.slice("steer:".length)) ? { ...step, status: "done" as const, result } : step));
}

function clip(value: string, max: number) {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** 正在等用户回答的反问（面板据此显示问答卡片）。 */
export function pendingCanvasAgentQuestion(process: CanvasAgentProcess | undefined) {
    return process?.question?.status === "pending" ? process.question : undefined;
}

/** 规划还在进行、可以插话：过程区仍处于活动状态且计划尚未定稿。 */
export function canSteerCanvasAgentProcess(process: CanvasAgentProcess | undefined) {
    return Boolean(process?.active && !process.planFinal);
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
