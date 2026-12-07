/**
 * Agent 消息里的「过程区」状态：流式思考、只读工具步骤、计划草稿条目。
 *
 * 由 SSE 事件纯函数归约而来：同一组事件无论一次收到、断线后按 Last-Event-ID 续收、还是刷新后从头重放，
 * 得到的状态都一样（按事件 id 去重；时间取服务端 createdAt，不取本地时钟）。面板只做整体替换，不做追加，
 * 因此重放不会出现重复的思考文本。
 *
 * timeline：按事件到达顺序排列的对话时间线（思考 / 对用户说的话 / 工具步骤 / 计划卡 / 任务卡 / 备注），
 * 面板按它逐项渲染，像一段边说边做的对话；步骤与计划条目的详情仍在 steps / planItems 里，时间线只记位置与引用。
 */

export type CanvasAgentProcessStep = { key: string; name: string; summary: string; status: "running" | "done" | "failed"; result?: string };
export type CanvasAgentPlanDraftItem = { kind: "decision" | "deliverable" | "canvasAction"; index: number; title: string; type?: string };
export type CanvasAgentQuestionChoice = { label: string; description?: string; recommended?: boolean };
export type CanvasAgentStoryboardShot = { title: string; content: string; shotSize?: string; camera?: string; seconds: number; dialogue?: string };
export type CanvasAgentProcessQuestionItem = { id: string; question: string; options?: string[]; choices?: CanvasAgentQuestionChoice[]; multiSelect?: boolean; stage?: string; stageLabel?: string; shots?: CanvasAgentStoryboardShot[] };
export type CanvasAgentQuestionAnswer = { id: string; answer: string; mode?: "delegate" | "autopilot"; shots?: CanvasAgentStoryboardShot[] };
/** 视频引导创作的阶段进度（计划卡上的阶段条）。 */
export type CanvasAgentVideoWorkflow = {
    current?: string;
    currentLabel?: string;
    nextStage?: string;
    nextLabel?: string;
    autopilot: boolean;
    stages: Array<{ id: string; label: string; status: "done" | "current" | "skipped" | "pending" }>;
    shotCount?: number;
    totalSeconds?: number;
    continuePrompt?: string;
};
/** Agent 的反问：pending 时面板显示问答卡片。 */
export type CanvasAgentProcessQuestion = {
    id: string;
    questions: CanvasAgentProcessQuestionItem[];
    status: "pending" | "answered" | "skipped" | "timeout" | "expired";
    expiresAt?: number;
    answers?: Array<{ id: string; answer: string; mode?: "delegate" | "autopilot" }>;
};
export type CanvasAgentTaskStatus = "running" | "done" | "failed";
/** 并行分路（多镜头 / 批量图片每个任务一路）：本路阶段、序号、并发上限与自动重试次数。 */
export type CanvasAgentTaskLane = { index: number; total: number; concurrency: number; phase: "queued" | "refine" | "generate" | "check" | "retry" | "done" | "failed"; retries: number };
/** 生成后的看图自检结论。 */
export type CanvasAgentTaskSelfCheck = { status: "passed" | "failed" | "skipped"; issues: string[]; round: number; reason?: string };
export type CanvasAgentTimelineItem =
    | { kind: "thinking"; key: string; text: string; startedAt?: number; endedAt?: number }
    | { kind: "text"; key: string; text: string; source: "model" | "reply" | "reflection" | "final"; suggestions?: string[]; done?: boolean; /** 流式回复已被正式回复替换（保留原 key，界面不重新打字） */ settled?: boolean }
    | { kind: "step"; key: string }
    | { kind: "plan"; key: string }
    | { kind: "task"; key: string; taskId: string; title: string; type?: string; status: CanvasAgentTaskStatus; nodeIds: string[]; error?: string; completedCount?: number; totalCount?: number; /** 计划里的序号（镜头顺序） */ order?: number; lane?: CanvasAgentTaskLane; selfCheck?: CanvasAgentTaskSelfCheck }
    | { kind: "note"; key: string; text: string };
/** 本 run 的用量（run.usage / run.completed / run.failed 带来）：文本 token、积分；estimatedTokens 表示 token 有估算成分。 */
export type CanvasAgentProcessUsage = {
    inputTokens: number;
    outputTokens: number;
    estimatedTokens?: boolean;
    textPoints: number;
    taskPoints: number;
    pendingTaskPoints: number;
    spentPoints: number;
    estimatedPoints?: number;
    budgetPoints?: number;
    /** 终态（completed / failed / cancelled）带来的合计：不再是运行中的「已花 / 预计」 */
    final?: boolean;
};
export type CanvasAgentProcess = {
    thinking: string;
    /** 用量：运行中按 run.usage 更新，终态事件带来合计 */
    usage?: CanvasAgentProcessUsage;
    /** 按时间顺序的对话时间线；旧数据没有该字段时面板退回旧布局 */
    timeline?: CanvasAgentTimelineItem[];
    question?: CanvasAgentProcessQuestion;
    /** 视频引导创作的阶段进度（run.video_workflow / run.completed 带来） */
    videoWorkflow?: CanvasAgentVideoWorkflow;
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
export const CANVAS_AGENT_TIMELINE_LIMIT = 80;
export const CANVAS_AGENT_TIMELINE_TEXT_LIMIT = 6000;

export const CANVAS_AGENT_PROCESS_EVENT_TYPES = [
    "run.planning",
    "run.planning.resumed",
    "run.planning.model_connected",
    "run.planning.thinking",
    "run.planning.tool_call",
    "run.planning.tool_result",
    "run.planning.plan_item",
    "run.planning.plan_draft_reset",
    "run.planning.steer",
    "run.planning.question",
    "run.agent.text",
    "run.video_workflow",
    "task.running",
    "task.created",
    "task.child.completed",
    "task.child.failed",
    "task.completed",
    "task.failed",
    "task.lane",
    "task.self_check",
    "run.review.correcting",
    "run.quote.confirmed",
    "run.quote.auto_approved",
    "run.reflection.started",
    "run.reflection.completed",
    "run.reflection.failed",
    "canvas.ops",
    "run.planned",
    "run.quote_confirmation_required",
    "run.delete_confirmation_required",
    "run.budget_confirmation_required",
    "run.usage",
    "run.completed",
    "run.failed",
    "run.cancelled",
] as const;

const PLANNING_FINISHED = new Set(["canvas.ops", "run.planned", "run.quote_confirmation_required", "run.delete_confirmation_required", "run.budget_confirmation_required", "run.completed", "run.failed", "run.cancelled"]);
const DRAFT_KINDS = new Set(["decision", "deliverable", "canvasAction"]);

export function emptyCanvasAgentProcess(): CanvasAgentProcess {
    return { thinking: "", steps: [], planItems: [], active: true };
}

export function hasCanvasAgentProcessContent(process: CanvasAgentProcess | undefined) {
    return Boolean(process && (process.thinking || process.steps.length || process.planItems.length || process.timeline?.length));
}

export type CanvasAgentProcessEvent = { id?: string | number; type: string; data?: unknown; createdAt?: number };

export function reduceCanvasAgentProcess(state: CanvasAgentProcess, event: CanvasAgentProcessEvent): CanvasAgentProcess {
    const id = Number(event.id);
    if (Number.isFinite(id) && id > 0 && state.lastEventId !== undefined && id <= state.lastEventId) return state;
    const core = reduceProcessCore(state, event);
    if (event.type === "run.planning") return { ...core, timeline: [] };
    const timeline = reduceTimeline(state.timeline || [], core, event);
    if (core === state && timeline === (state.timeline || [])) return state;
    return { ...core, timeline, ...(Number.isFinite(id) && id > 0 ? { lastEventId: id } : {}) };
}

function reduceProcessCore(state: CanvasAgentProcess, event: CanvasAgentProcessEvent): CanvasAgentProcess {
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
        case "run.planning.resumed":
            // 服务重启后从规划检查点续跑：保留已有的过程（思考 / 步骤 / 还在等的提问），不像 run.planning 那样清空。
            return next({ active: true });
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
                    const choices = Array.isArray(item.choices)
                        ? item.choices
                              .map(record)
                              .filter((choice) => text(choice.label))
                              .map((choice) => ({ label: text(choice.label), ...(text(choice.description) ? { description: text(choice.description) } : {}), ...(choice.recommended === true ? { recommended: true } : {}) }))
                        : [];
                    const shots = storyboardShots(item.shots);
                    return [
                        {
                            id,
                            question,
                            ...(options.length ? { options } : {}),
                            ...(choices.length ? { choices } : {}),
                            ...(item.multiSelect === true ? { multiSelect: true } : {}),
                            ...(text(item.stage) ? { stage: text(item.stage) } : {}),
                            ...(text(item.stageLabel) ? { stageLabel: text(item.stageLabel) } : {}),
                            ...(shots.length ? { shots } : {}),
                        },
                    ];
                });
                if (!questions.length) return next({});
                const expiresAt = Number(data.expiresAt);
                const steps = state.steps.some((step) => step.key === key) ? state.steps : [...state.steps, { key, name: "ask_user", summary: `向你提问：${clip(questions[0].question, 60)}`, status: "running" as const, result: "等待你的回答" }].slice(-MAX_STEPS);
                return next({ active: true, steps, question: { id: questionId, questions, status: "pending", ...(Number.isFinite(expiresAt) ? { expiresAt } : {}) } });
            }
            if (status !== "answered" && status !== "skipped" && status !== "timeout") return next({});
            const answers = (Array.isArray(data.answers) ? data.answers : []).map(record).flatMap((item) => (text(item.id) && text(item.answer) ? [{ id: text(item.id), answer: text(item.answer), ...(item.mode === "delegate" || item.mode === "autopilot" ? { mode: item.mode as "delegate" | "autopilot" } : {}) }] : []));
            const result = status === "answered" ? `你回答：${clip(answers.map((item) => item.answer).join("；"), 60)}` : status === "skipped" ? "你让 Agent 自行判断" : "未回答，Agent 自行判断";
            const steerIds = new Set(Array.isArray(data.steerIds) ? data.steerIds.map(text).filter(Boolean) : []);
            const steps = markSteers(state.steps, steerIds, "作为回答").map((step) => (step.key === key ? { ...step, status: "done" as const, result } : step));
            const question = state.question?.id === questionId ? { ...state.question, status: status as CanvasAgentProcessQuestion["status"], ...(answers.length ? { answers } : {}) } : state.question;
            return next({ steps, question });
        }
        case "run.video_workflow": {
            const workflow = videoWorkflow(data);
            return workflow ? next({ videoWorkflow: workflow }) : next({});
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
        case "run.usage": {
            const usage = processUsage(data, false);
            return usage ? next({ usage }) : state;
        }
        default: {
            const workflow = event.type === "run.completed" && data.videoWorkflow ? videoWorkflow(record(data.videoWorkflow)) : undefined;
            // 终态事件带的用量是合计；不带时保留运行中最后一次的「已花」并标为终态。
            const terminal = event.type === "run.completed" || event.type === "run.failed" || event.type === "run.cancelled";
            const finalUsage = terminal ? processUsage(record(data.usage), true) || (state.usage ? { ...state.usage, final: true } : undefined) : undefined;
            if (finalUsage) state = { ...state, usage: finalUsage };
            if (PLANNING_FINISHED.has(event.type)) {
                if (!state.active && !state.steps.some((step) => step.status === "running")) return workflow ? next({ videoWorkflow: workflow }) : finalUsage ? next({}) : state;
                // 规划结束：还在「运行中」的读取步骤按已结束处理（结果事件可能因断线未送达，状态以服务端为准）；没等到回答的问题失效。
                return next({
                    active: false,
                    steps: state.steps.map((step) => (step.status === "running" ? { ...step, status: "done" as const, ...(step.name === "steer" ? { result: "未赶上本次规划" } : step.name === "ask_user" ? { result: "已结束" } : {}) } : step)),
                    ...(state.question?.status === "pending" ? { question: { ...state.question, status: "expired" as const } } : {}),
                    ...(workflow ? { videoWorkflow: workflow } : {}),
                });
            }
            return finalUsage ? next({}) : state;
        }
    }
}

function processUsage(data: Record<string, unknown>, final: boolean): CanvasAgentProcessUsage | undefined {
    const count = (value: unknown) => {
        const number = Number(value);
        return Number.isFinite(number) && number >= 0 ? number : 0;
    };
    const optional = (value: unknown) => (value === undefined || value === null || !Number.isFinite(Number(value)) ? undefined : Number(value));
    if (data.inputTokens === undefined && data.outputTokens === undefined && data.spentPoints === undefined) return undefined;
    const estimatedPoints = optional(data.estimatedPoints);
    const budgetPoints = optional(data.budgetPoints);
    return {
        inputTokens: Math.round(count(data.inputTokens)),
        outputTokens: Math.round(count(data.outputTokens)),
        ...(data.estimatedTokens === true ? { estimatedTokens: true } : {}),
        textPoints: count(data.textPoints),
        taskPoints: count(data.taskPoints),
        pendingTaskPoints: count(data.pendingTaskPoints),
        spentPoints: count(data.spentPoints),
        ...(estimatedPoints !== undefined ? { estimatedPoints } : {}),
        ...(budgetPoints ? { budgetPoints } : {}),
        ...(final ? { final: true } : {}),
    };
}

/** 用量一行：「输入 1.2k · 输出 320 tokens · 12.5 积分」；token 有估算成分时加「约」，运行中显示「已花 / 预计」。 */
export function formatCanvasAgentUsage(usage: CanvasAgentProcessUsage | undefined) {
    if (!usage) return "";
    const tokens = (value: number) => (value >= 10_000 ? `${(value / 1000).toFixed(0)}k` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value));
    const points = (value: number) => String(Number(value.toFixed(2)));
    const parts: string[] = [];
    if (usage.inputTokens || usage.outputTokens) parts.push(`${usage.estimatedTokens ? "约 " : ""}输入 ${tokens(usage.inputTokens)} · 输出 ${tokens(usage.outputTokens)} tokens`);
    if (usage.final) parts.push(`${points(usage.spentPoints)} 积分`);
    else if (usage.estimatedPoints !== undefined && usage.estimatedPoints > usage.spentPoints) parts.push(`已花 ${points(usage.spentPoints)} / 预计 ${points(usage.estimatedPoints)} 积分`);
    else parts.push(`已花 ${points(usage.spentPoints)} 积分`);
    return parts.join(" · ");
}

/** 存进对话消息的形态：思考保留尾部，避免撑大画布项目文档。 */
export function compactCanvasAgentProcess(process: CanvasAgentProcess): CanvasAgentProcess {
    return {
        ...process,
        thinking: process.thinking.length > CANVAS_AGENT_PROCESS_THINKING_LIMIT ? `…${process.thinking.slice(process.thinking.length - CANVAS_AGENT_PROCESS_THINKING_LIMIT)}` : process.thinking,
        steps: process.steps.slice(-MAX_STEPS),
        planItems: process.planItems.slice(0, MAX_PLAN_ITEMS),
        ...(process.timeline ? { timeline: compactTimeline(process.timeline) } : {}),
    };
}

function compactTimeline(timeline: CanvasAgentTimelineItem[]) {
    return timeline.slice(-CANVAS_AGENT_TIMELINE_LIMIT).map((item) => ((item.kind === "text" || item.kind === "thinking") && item.text.length > CANVAS_AGENT_TIMELINE_TEXT_LIMIT ? { ...item, text: `…${item.text.slice(item.text.length - CANVAS_AGENT_TIMELINE_TEXT_LIMIT)}` } : item));
}

/** 已完成的完成模板（「已完成 N 个创作任务。」）：时间线里有任务卡时不再重复展示。 */
const COMPLETION_TEMPLATE = /^已完成 \d+ 个创作任务。/u;

/**
 * 时间线归约：在核心状态（思考 / 步骤 / 计划）更新之后，按事件类型把新内容追加到时间线末尾，或原地更新已有条目
 * （任务卡状态、计划卡内容、正文增量）。只追加、不重排：同一组事件重放得到同一条时间线。
 */
function reduceTimeline(previous: CanvasAgentTimelineItem[], state: CanvasAgentProcess, event: CanvasAgentProcessEvent): CanvasAgentTimelineItem[] {
    const data = record(event.data);
    const at = typeof event.createdAt === "number" && Number.isFinite(event.createdAt) ? event.createdAt : undefined;
    const last = previous[previous.length - 1];
    const push = (item: CanvasAgentTimelineItem) => [...closeThinking(previous, at), item].slice(-CANVAS_AGENT_TIMELINE_LIMIT);
    const has = (key: string) => previous.some((item) => item.key === key);
    const ensurePlan = (items: CanvasAgentTimelineItem[]) => ((state.planItems.length || state.videoWorkflow) && !items.some((item) => item.kind === "plan") ? [...closeThinking(items, at), { kind: "plan" as const, key: "plan" }] : items);
    const addText = (key: string, text: string, source: Extract<CanvasAgentTimelineItem, { kind: "text" }>["source"], extra: Partial<Extract<CanvasAgentTimelineItem, { kind: "text" }>> = {}) => (text && !has(key) ? push({ kind: "text", key, text, source, done: true, ...extra }) : previous);
    switch (event.type) {
        case "run.planning.thinking": {
            const delta = typeof data.text === "string" ? data.text : "";
            if (!delta) return previous;
            if (last?.kind === "thinking" && last.endedAt === undefined) return [...previous.slice(0, -1), { ...last, text: clipTail(last.text + delta) }];
            return [...closeThinking(previous, at), { kind: "thinking" as const, key: `thinking:${previous.length}`, text: delta, ...(at !== undefined ? { startedAt: at } : {}) }].slice(-CANVAS_AGENT_TIMELINE_LIMIT);
        }
        case "run.agent.text": {
            const delta = typeof data.text === "string" ? data.text : "";
            const messageId = text(data.id) || "message";
            if (!delta) return previous;
            const source = messageId === "reflection" ? "reflection" : isStreamedReplyId(messageId) ? "reply" : "model";
            const base = `text:${messageId}`;
            if (last?.kind === "text" && (last.key === base || last.key.startsWith(`${base}#`)) && !last.done) return [...previous.slice(0, -1), { ...last, text: clipTail(last.text + delta) }];
            const key = has(base) ? `${base}#${previous.length}` : base;
            return push({ kind: "text", key, text: delta, source });
        }
        case "run.planning.tool_call":
        case "run.planning.tool_result":
        case "run.planning.steer":
        case "run.planning.question": {
            const added = state.steps.filter((step) => !has(step.key)).map((step) => ({ kind: "step" as const, key: step.key }));
            return added.length ? [...closeThinking(previous, at), ...added].slice(-CANVAS_AGENT_TIMELINE_LIMIT) : previous;
        }
        case "run.planning.plan_item":
            return ensurePlan(previous);
        case "run.video_workflow":
            return state.videoWorkflow && !previous.some((item) => item.kind === "plan") ? [...closeThinking(previous, at), { kind: "plan" as const, key: "plan" }].slice(-CANVAS_AGENT_TIMELINE_LIMIT) : previous;
        case "run.planning.plan_draft_reset": {
            // 草稿被作废（观察后重规划 / 插话 / 修复 / 换渠道）：撤掉计划卡和这版计划已经流出来的回复，
            // 等新草稿出现时再追加到当时的位置（有阶段进度时保留计划卡）。定稿（final）时流式回复保留，由 canvas.ops 的正式回复替换。
            const kept = text(data.reason) === "final" ? previous : previous.filter((item) => !isStreamedReply(item));
            if (!state.planItems.length && !state.videoWorkflow) return kept.filter((item) => item.kind !== "plan");
            return ensurePlan(kept);
        }
        case "run.planning.resumed":
            return push({ kind: "note", key: `note:resumed:${Number.isFinite(Number(event.id)) && Number(event.id) > 0 ? Number(event.id) : previous.length}`, text: CANVAS_AGENT_RESUMED_NOTE });
        case "canvas.ops":
        case "run.quote_confirmation_required":
        case "run.delete_confirmation_required":
        case "run.budget_confirmation_required": {
            let next = ensurePlan(previous);
            const reply = text(data.reply);
            if (reply && !next.some(isSettledReply)) next = settleReply(closeThinking(next, at), reply);
            const auto = autoApprovedNote(data.autoApproved);
            if (event.type === "canvas.ops" && auto && !next.some((item) => item.key === "note:quote-confirmed")) next = [...next, { kind: "note" as const, key: "note:quote-confirmed", text: auto }];
            else if (event.type === "canvas.ops" && data.quoteConfirmed === true && !next.some((item) => item.key === "note:quote-confirmed")) next = [...next, { kind: "note" as const, key: "note:quote-confirmed", text: "已确认视频参数与报价，开始生成" }];
            if (event.type === "canvas.ops" && data.budgetConfirmed === true && !next.some((item) => item.key === "note:budget-confirmed")) next = [...next, { kind: "note" as const, key: "note:budget-confirmed", text: "已确认超出本次预算，继续执行" }];
            // 停下等确认：规划已经结束，模型正文不会再追加，收起流式光标。
            if (event.type !== "canvas.ops") next = closeTexts(next);
            return closeThinking(next, at).slice(-CANVAS_AGENT_TIMELINE_LIMIT);
        }
        case "run.quote.confirmed":
            return has("note:quote-confirmed") ? previous : push({ kind: "note", key: "note:quote-confirmed", text: "已确认视频参数与报价，开始生成" });
        case "run.quote.auto_approved": {
            const key = `note:auto-approved:${text(data.taskId) || previous.length}`;
            return has(key) ? previous : push({ kind: "note", key, text: autoApprovedNote(data) || "已按「自动执行」直接开始生成" });
        }
        case "task.running":
        case "task.created":
        case "task.child.completed":
        case "task.child.failed":
        case "task.completed":
        case "task.failed":
        case "task.lane":
        case "task.self_check": {
            const taskId = text(data.taskId);
            if (!taskId) return previous;
            const key = `task:${taskId}`;
            const nodeIds = Array.isArray(data.outputNodeIds) ? data.outputNodeIds.map(text).filter(Boolean) : [];
            const status: CanvasAgentTaskStatus = event.type === "task.completed" ? "done" : event.type === "task.failed" ? "failed" : event.type === "task.lane" || event.type === "task.self_check" ? taskStatusFromData(data.status) : "running";
            const lane = taskLane(data.lane);
            const selfCheck = taskSelfCheck(data.selfCheck);
            const counts = { ...(Number.isFinite(Number(data.completedCount)) ? { completedCount: Number(data.completedCount) } : {}), ...(Number.isFinite(Number(data.totalCount)) ? { totalCount: Number(data.totalCount) } : {}) };
            const existing = previous.find((item): item is Extract<CanvasAgentTimelineItem, { kind: "task" }> => item.kind === "task" && item.key === key);
            if (existing) {
                const updated = {
                    ...existing,
                    status: event.type === "task.child.completed" || event.type === "task.child.failed" || event.type === "task.created" ? existing.status : status,
                    nodeIds: nodeIds.length ? Array.from(new Set([...existing.nodeIds, ...nodeIds])) : existing.nodeIds,
                    ...counts,
                    ...(lane ? { lane } : {}),
                    ...(selfCheck ? { selfCheck } : {}),
                    ...(status === "failed" && text(data.error) ? { error: clip(text(data.error), 160) } : status === "running" && (event.type === "task.running" || event.type === "task.lane") ? { error: undefined } : {}),
                };
                return previous.map((item) => (item.key === key ? updated : item));
            }
            const order = taskOrder(data);
            const card: Extract<CanvasAgentTimelineItem, { kind: "task" }> = { kind: "task", key, taskId, title: text(data.title) || "创作任务", ...(text(data.type) ? { type: text(data.type) } : {}), status, nodeIds, ...counts, ...(status === "failed" && text(data.error) ? { error: clip(text(data.error), 160) } : {}), ...(order !== undefined ? { order } : {}), ...(lane ? { lane } : {}), ...(selfCheck ? { selfCheck } : {}) };
            return insertTaskCard(closeThinking(previous, at), card).slice(-CANVAS_AGENT_TIMELINE_LIMIT);
        }
        case "run.review.correcting": {
            const count = Number(data.taskCount);
            return push({ kind: "note", key: `note:correcting:${previous.length}`, text: Number.isFinite(count) && count > 0 ? `检查发现 ${count} 项可以更好，正在按建议重做` : "检查发现可以更好的地方，正在按建议重做" });
        }
        case "run.reflection.completed": {
            const suggestions = Array.isArray(data.suggestions) ? data.suggestions.map(text).filter(Boolean).slice(0, 3) : [];
            return previous.map((item) => (item.kind === "text" && item.source === "reflection" ? { ...item, done: true, ...(suggestions.length ? { suggestions } : {}) } : item));
        }
        case "run.reflection.failed":
            return previous.filter((item) => !(item.kind === "text" && item.source === "reflection"));
        case "run.completed": {
            let done = closeTexts(closeThinking(previous, at));
            const reply = text(data.reply);
            // 没有任务的计划（纯回答）不发 canvas.ops：流式回复在这里换成正式回复，而不是再追加一条。
            if (reply && done.some(isStreamedReply)) done = settleReply(done, reply);
            if (done.some((item) => item.kind === "text" && item.source === "reflection")) return done;
            const hasTasks = done.some((item) => item.kind === "task");
            if (!reply || (hasTasks && COMPLETION_TEMPLATE.test(reply)) || done.some((item) => item.kind === "text" && item.text.trim() === reply)) return done;
            return [...done, { kind: "text" as const, key: "text:final", text: reply, source: "final" as const, done: true }];
        }
        case "run.failed":
        case "run.cancelled":
            return closeTexts(closeThinking(previous, at));
        default:
            return previous;
    }
}

const LANE_PHASES = new Set<CanvasAgentTaskLane["phase"]>(["queued", "refine", "generate", "check", "retry", "done", "failed"]);

function taskStatusFromData(value: unknown): CanvasAgentTaskStatus {
    return value === "completed" ? "done" : value === "failed" ? "failed" : "running";
}

/** 事件里的分路状态（task.lane / 任务事件都带）。 */
export function taskLane(value: unknown): CanvasAgentTaskLane | undefined {
    if (!value || typeof value !== "object") return undefined;
    const data = value as Record<string, unknown>;
    const phase = data.phase as CanvasAgentTaskLane["phase"];
    const index = Number(data.index);
    const total = Number(data.total);
    if (!LANE_PHASES.has(phase) || !Number.isInteger(index) || !Number.isInteger(total) || total < 1) return undefined;
    return { index, total, concurrency: Math.max(1, Number(data.concurrency) || 1), phase, retries: Math.max(0, Number(data.retries) || 0) };
}

export function taskSelfCheck(value: unknown): CanvasAgentTaskSelfCheck | undefined {
    if (!value || typeof value !== "object") return undefined;
    const data = value as Record<string, unknown>;
    if (data.status !== "passed" && data.status !== "failed" && data.status !== "skipped") return undefined;
    const issues = Array.isArray(data.issues) ? data.issues.map(text).filter(Boolean).slice(0, 3) : [];
    return { status: data.status, issues, round: Math.max(1, Number(data.round) || 1), ...(text(data.reason) ? { reason: text(data.reason) } : {}) };
}

function autoApprovedNote(value: unknown) {
    if (!value || typeof value !== "object") return "";
    const data = value as Record<string, unknown>;
    const points = Number(data.points);
    const max = Number(data.maxAutoPoints);
    if (!Number.isFinite(points) || !Number.isFinite(max)) return "";
    return `已按「自动执行」直接开始生成（报价 ${Number(points.toFixed(2))} 点，不超过 ${Number(max.toFixed(2))} 点阈值）`;
}

/** 服务重启后从中断处续跑规划时，时间线里的备注。 */
export const CANVAS_AGENT_RESUMED_NOTE = "服务重启，已从中断处继续";

/** 计划 JSON 里 reply 字段的流式输出：run.agent.text 的 id 为 reply-<轮次>。 */
function isStreamedReplyId(id: string) {
    return /^reply-\d+$/u.test(id);
}

function isStreamedReply(item: CanvasAgentTimelineItem) {
    return item.kind === "text" && item.source === "reply" && item.key.startsWith("text:reply-") && !item.settled;
}

/** 正式回复（canvas.ops 等直接带来的，或替换过流式回复的）。 */
function isSettledReply(item: CanvasAgentTimelineItem) {
    return item.kind === "text" && (item.key === "text:reply" || item.settled === true);
}

/**
 * 正式回复到达（canvas.ops / 确认事件 / run.completed）：把最后一段流式回复原地换成正式回复（沿用它的 key，界面不重新打字）；
 * 没有流式回复时照常追加到末尾。其余作废的流式回复一并撤掉，不会出现两条一样的回复。
 */
function settleReply(items: CanvasAgentTimelineItem[], reply: string): CanvasAgentTimelineItem[] {
    let lastIndex = -1;
    items.forEach((item, index) => {
        if (isStreamedReply(item)) lastIndex = index;
    });
    if (lastIndex < 0) return [...items, { kind: "text" as const, key: "text:reply", text: reply, source: "reply" as const, done: true }];
    return items.flatMap((item, index) => (index === lastIndex ? [{ kind: "text" as const, key: item.key, text: reply, source: "reply" as const, done: true, settled: true }] : isStreamedReply(item) ? [] : [item]));
}

/** 任务在计划里的序号：新事件带 taskIndex；旧事件从 taskNodeId（task-<runId>-<index>）末尾取。 */
function taskOrder(data: Record<string, unknown>) {
    const direct = Number(data.taskIndex);
    if (typeof data.taskIndex === "number" && Number.isInteger(direct) && direct >= 0) return direct;
    const match = /-(\d+)$/u.exec(text(data.taskNodeId));
    return match ? Number(match[1]) : undefined;
}

/**
 * 任务卡按计划顺序（镜头 1、2、3…）排列，而不是按开始执行的先后：新卡片紧跟在末尾那一组连续任务卡里时，
 * 插到序号比它大的第一张卡前面；末尾不是任务卡（中间插了说明 / 备注）就照常追加。没有序号的卡保持到达顺序。
 */
export function insertTaskCard(items: CanvasAgentTimelineItem[], card: Extract<CanvasAgentTimelineItem, { kind: "task" }>) {
    if (card.order === undefined) return [...items, card];
    let start = items.length;
    while (start > 0 && items[start - 1].kind === "task") start -= 1;
    for (let index = start; index < items.length; index += 1) {
        const item = items[index];
        if (item.kind === "task" && item.order !== undefined && item.order > card.order) return [...items.slice(0, index), card, ...items.slice(index)];
    }
    return [...items, card];
}

/** 新条目追加前：还在进行的思考段落标记结束（用于「已思考 N 秒」与自动折叠）。 */
function closeThinking(items: CanvasAgentTimelineItem[], at?: number) {
    const last = items[items.length - 1];
    if (last?.kind === "thinking" && last.endedAt === undefined) return [...items.slice(0, -1), { ...last, endedAt: at ?? last.startedAt ?? 0 }];
    if (last?.kind === "text" && !last.done && last.source !== "reflection") return [...items.slice(0, -1), { ...last, done: true }];
    return items;
}

function closeTexts(items: CanvasAgentTimelineItem[]) {
    return items.map((item) => (item.kind === "text" && !item.done ? { ...item, done: true } : item));
}

function clipTail(value: string) {
    return value.length > CANVAS_AGENT_TIMELINE_TEXT_LIMIT ? `…${value.slice(value.length - CANVAS_AGENT_TIMELINE_TEXT_LIMIT)}` : value;
}

/** 计划卡条目的执行状态：产物按标题对上任务卡，对不上时按产物顺序对应第 N 张任务卡。 */
export function canvasAgentPlanItemStatus(item: CanvasAgentPlanDraftItem, timeline: CanvasAgentTimelineItem[] | undefined): CanvasAgentTaskStatus | "pending" | undefined {
    if (item.kind !== "deliverable") return undefined;
    const tasks = (timeline || []).filter((entry): entry is Extract<CanvasAgentTimelineItem, { kind: "task" }> => entry.kind === "task");
    const matched = tasks.find((task) => task.title === item.title) || tasks[item.index];
    return matched ? matched.status : "pending";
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

const WORKFLOW_STATUSES = new Set(["done", "current", "skipped", "pending"]);

function videoWorkflow(value: Record<string, unknown>): CanvasAgentVideoWorkflow | undefined {
    const stages = (Array.isArray(value.stages) ? value.stages : [])
        .map(record)
        .flatMap((item) => (text(item.id) && text(item.label) ? [{ id: text(item.id), label: text(item.label), status: (WORKFLOW_STATUSES.has(text(item.status)) ? text(item.status) : "pending") as CanvasAgentVideoWorkflow["stages"][number]["status"] }] : []));
    if (!stages.length) return undefined;
    const shotCount = Number(value.shotCount);
    const totalSeconds = Number(value.totalSeconds);
    return {
        stages,
        autopilot: value.autopilot === true,
        ...(text(value.current) ? { current: text(value.current) } : {}),
        ...(text(value.currentLabel) ? { currentLabel: text(value.currentLabel) } : {}),
        ...(text(value.nextStage) ? { nextStage: text(value.nextStage) } : {}),
        ...(text(value.nextLabel) ? { nextLabel: text(value.nextLabel) } : {}),
        ...(Number.isFinite(shotCount) && shotCount > 0 ? { shotCount } : {}),
        ...(Number.isFinite(totalSeconds) && totalSeconds > 0 ? { totalSeconds } : {}),
        ...(text(value.continuePrompt) ? { continuePrompt: text(value.continuePrompt) } : {}),
    };
}

export function storyboardShots(value: unknown): CanvasAgentStoryboardShot[] {
    return (Array.isArray(value) ? value : []).map(record).flatMap((item) => {
        const title = text(item.title);
        const content = text(item.content);
        if (!title && !content) return [];
        const seconds = Number(item.seconds);
        return [
            {
                title: title || "镜头",
                content,
                ...(text(item.shotSize) ? { shotSize: text(item.shotSize) } : {}),
                ...(text(item.camera) ? { camera: text(item.camera) } : {}),
                seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 5,
                ...(text(item.dialogue) ? { dialogue: text(item.dialogue) } : {}),
            },
        ];
    });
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

/** 时间线的滚动签名：条目数 + 正文总长 + 任务状态 + 建议数，任何一项变化都让面板跟随到最新。 */
export function canvasAgentTimelineScrollSignature(process: CanvasAgentProcess | undefined) {
    const timeline = process?.timeline;
    if (!timeline?.length) return "";
    let chars = 0;
    let states = "";
    for (const item of timeline) {
        if (item.kind === "text" || item.kind === "thinking") chars += item.text.length;
        if (item.kind === "task") states += item.status[0] + item.nodeIds.length;
        if (item.kind === "text" && item.suggestions) states += `s${item.suggestions.length}`;
    }
    return `${timeline.length}.${chars}.${states}.${process?.planItems.length || 0}`;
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
