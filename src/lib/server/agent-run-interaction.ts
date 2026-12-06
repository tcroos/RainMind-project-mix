/**
 * 画布 Agent 运行中的人机交互：插话（steer）与反问（ask_user）。
 *
 * 插话：规划阶段（run 处于 planning / running 且还没有任务）用户可以追加要求。要求先落到 run.steers，
 * 规划循环每一轮开始前、以及拿到最终计划准备提交前取走未读的插话，作为一条用户消息回灌给模型；
 * 计划生成过程中到达的插话会让这版计划作废重规划（有上限，见 MAX_STEER_REPLANS）。
 *
 * 反问：规划模型可以调用 ask_user 工具（每个 run 最多 AGENT_ASK_USER_MAX_PER_RUN 次，每次 1–3 个问题）。
 * 问题落到 run.questions 并发出 run.planning.question 事件，规划在服务端原地等待：
 * - 用户回答（answer 动作）或在等待期间插话（插话视为自由回答）→ 把回答作为工具结果交还模型；
 * - 用户选择跳过 / 等待超时 → 告诉模型按最合理的假设继续，并在回复里说明假设；
 * - run 被暂停 / 取消（AbortSignal）→ 立即结束等待，由执行器走原有的中止流程。
 * 等待期间执行器租约照常续期；进程重启会丢失这次等待，恢复后的重新规划会带上已回答的问题与全部插话（见
 * agentRunInteractionContext），不会把同一个问题再问一遍。
 */
import { nanoid } from "nanoid";
import type { TextPlanningTool } from "@/lib/server/text-planning-runtime";
import { getAgentRun, updateAgentRunInteraction, type AgentRun, type AgentRunQuestion, type AgentRunQuestionAnswer, type AgentRunQuestionChoice, type AgentRunQuestionItem, type AgentRunStatus } from "./agent-run-store";
import { isRedrawAnswer, isStageConfirmationQuestion, isVideoWorkflowStage, normalizeVideoWorkflowShots, splitStageConfirmationQuestions, VIDEO_WORKFLOW_STAGES, videoWorkflowTotalSeconds, type VideoWorkflowStage } from "./agent-video-workflow";

export const AGENT_STEER_MAX_CHARS = 1000;
export const AGENT_STEER_MAX_PER_RUN = 10;
/** 计划生成过程中到达的插话最多让计划作废重来几次（之后的插话留给下一轮对话）。 */
export const MAX_STEER_REPLANS = 2;
export const AGENT_ASK_USER_MAX_PER_RUN = boundedInt(process.env.AGENT_ASK_USER_MAX_PER_RUN, 2, 0, 5);
export const AGENT_ASK_USER_TIMEOUT_MS = boundedInt(process.env.AGENT_ASK_USER_TIMEOUT_MS, 10 * 60_000, 10_000, 30 * 60_000);
const ASK_USER_POLL_MS = 800;
const QUESTION_LIMITS = { questions: 3, questionChars: 200, options: 6, optionChars: 40, descriptionChars: 80, answerChars: 500 } as const;
/** 可以插话 / 回答的状态：规划中（排队或已认领）。执行阶段（已有任务）不再接受插话。 */
export const AGENT_INTERACTIVE_STATUSES: AgentRunStatus[] = ["planning", "running"];

export const ASK_USER_TOOL_NAME = "ask_user";

const nullableString = (description: string) => ({ type: ["string", "null"], description });
const shotSchema = {
    type: "object",
    properties: {
        title: { type: "string", description: "镜头标题（≤16 字）" },
        content: { type: "string", description: "画面内容" },
        shotSize: nullableString("景别，如 远景 / 全景 / 中景 / 近景 / 特写"),
        camera: nullableString("运镜，如 固定 / 推 / 拉 / 摇 / 跟拍"),
        seconds: { type: "number", description: "时长（秒）" },
        dialogue: nullableString("台词或旁白；没有填 null"),
    },
    required: ["title", "content", "shotSize", "camera", "seconds", "dialogue"],
    additionalProperties: false,
};

export const agentAskUserTool: TextPlanningTool = {
    name: ASK_USER_TOOL_NAME,
    description:
        "向用户提问并等待回答。只在需求存在会明显改变结果、且无法从画布或上下文推断的关键分歧时使用（例如：要几张、选哪种风格方向、改哪个节点），或在引导式创作流程里逐阶段请用户做选择 / 确认产物。一次最多 3 个问题。每个问题的 options 要根据用户已经说过的话现场生成 2–4 个具体候选（label 简短，description 一句话说明，最推荐的一个 recommended=true），不要套用固定清单；界面会始终提供自由输入框和「你来定」，不要把这些写进 options。开放问题 options 填 null。不要为了确认显而易见的事情提问；能合理假设时直接给出计划。",
    strict: true,
    parameters: {
        type: "object",
        properties: {
            questions: {
                type: "array",
                description: "1–3 个问题",
                items: {
                    type: "object",
                    properties: {
                        question: { type: "string", description: "问题本身，简短具体（≤60 字）" },
                        options: {
                            type: ["array", "null"],
                            description: "2–4 个根据上下文现场生成的候选；开放问题填 null",
                            items: {
                                type: "object",
                                properties: {
                                    label: { type: "string", description: "候选本身（≤16 字）" },
                                    description: nullableString("一句话说明这个候选意味着什么（≤40 字）；不需要时 null"),
                                    recommended: { type: ["boolean", "null"], description: "是否为你最推荐的候选（每题最多一个 true）" },
                                },
                                required: ["label", "description", "recommended"],
                                additionalProperties: false,
                            },
                        },
                        multiSelect: { type: ["boolean", "null"], description: "是否允许多选；默认 null=单选" },
                        stage: { type: ["string", "null"], enum: [...VIDEO_WORKFLOW_STAGES, null], description: "引导式视频创作的阶段；其他情况 null" },
                        shots: { type: ["array", "null"], description: "仅分镜表阶段：交给用户编辑的分镜列表；其他情况 null", items: shotSchema },
                    },
                    required: ["question", "options", "multiSelect", "stage", "shots"],
                    additionalProperties: false,
                },
            },
        },
        required: ["questions"],
        additionalProperties: false,
    },
};

export function isAgentRunInteractive(run: Pick<AgentRun, "status" | "tasks" | "surface">) {
    return run.surface === "canvas" && AGENT_INTERACTIVE_STATUSES.includes(run.status) && !run.tasks.length;
}

export function normalizeSteerText(value: unknown) {
    const text = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
    return text ? text.slice(0, AGENT_STEER_MAX_CHARS) : "";
}

export function normalizeAskUserArguments(argumentsText: string): AgentRunQuestionItem[] | string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(argumentsText || "{}");
    } catch {
        return "ask_user 参数不是合法 JSON";
    }
    const list = Array.isArray((parsed as { questions?: unknown })?.questions) ? ((parsed as { questions: unknown[] }).questions as unknown[]) : [];
    const questions = list
        .map((item, index): AgentRunQuestionItem | undefined => {
            const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
            const question = typeof record.question === "string" ? record.question.trim().slice(0, QUESTION_LIMITS.questionChars) : "";
            if (!question) return undefined;
            const choices = normalizeQuestionChoices(record.options);
            const shots = normalizeVideoWorkflowShots(record.shots);
            const stage = isVideoWorkflowStage(record.stage) ? record.stage : undefined;
            return {
                id: `q${index + 1}`,
                question,
                ...(choices.length >= 2 ? { options: choices.map((choice) => choice.label) } : {}),
                // 只有模型真的给了说明或推荐时才存结构化候选；纯字符串候选保持旧形态。
                ...(choices.length >= 2 && choices.some((choice) => choice.description || choice.recommended) ? { choices } : {}),
                ...(record.multiSelect === true && choices.length >= 2 ? { multiSelect: true } : {}),
                ...(stage ? { stage } : {}),
                ...(shots.length ? { shots } : {}),
            };
        })
        .filter((item): item is AgentRunQuestionItem => Boolean(item))
        .slice(0, QUESTION_LIMITS.questions);
    return questions.length ? questions : "ask_user 至少需要 1 个非空问题";
}

/** 候选：兼容旧的纯字符串和新的 { label, description, recommended }；按 label 去重，最多一个推荐。 */
export function normalizeQuestionChoices(value: unknown): AgentRunQuestionChoice[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    let recommended = false;
    const choices: AgentRunQuestionChoice[] = [];
    for (const option of value) {
        const record = typeof option === "string" ? { label: option } : option && typeof option === "object" ? (option as Record<string, unknown>) : {};
        const label = typeof record.label === "string" ? record.label.trim().slice(0, QUESTION_LIMITS.optionChars) : "";
        if (!label || seen.has(label) || DELEGATE_LABELS.has(label)) continue;
        seen.add(label);
        const description = typeof record.description === "string" ? record.description.trim().slice(0, QUESTION_LIMITS.descriptionChars) : "";
        const isRecommended = record.recommended === true && !recommended;
        if (isRecommended) recommended = true;
        choices.push({ label, ...(description ? { description } : {}), ...(isRecommended ? { recommended: true } : {}) });
    }
    return choices.slice(0, QUESTION_LIMITS.options);
}

/** 界面固定提供的「你来定」类选项：模型即使写进 options 也去掉，避免出现两个。 */
const DELEGATE_LABELS = new Set(["你来定", "你决定", "让 Agent 决定", "剩下的你定", "其他", "自定义"]);

export function normalizeQuestionAnswers(question: Pick<AgentRunQuestion, "questions">, value: unknown): AgentRunQuestionAnswer[] {
    const list = Array.isArray(value) ? value : [];
    const known = new Map(question.questions.map((item) => [item.id, item]));
    const answers = new Map<string, AgentRunQuestionAnswer>();
    for (const item of list) {
        const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        const id = typeof record.id === "string" ? record.id : "";
        const target = known.get(id);
        if (!target || answers.has(id)) continue;
        const mode = record.mode === "delegate" || record.mode === "autopilot" ? record.mode : undefined;
        const shots = target.shots?.length ? normalizeVideoWorkflowShots(record.shots) : [];
        const answer = typeof record.answer === "string" ? record.answer.trim().slice(0, QUESTION_LIMITS.answerChars) : "";
        const text = answer || (mode === "autopilot" ? "剩下的你定" : mode === "delegate" ? "你来定" : shots.length ? "确认分镜" : "");
        if (!text) continue;
        answers.set(id, { id, answer: text, ...(mode ? { mode } : {}), ...(shots.length ? { shots } : {}) });
    }
    return Array.from(answers.values());
}

/** 用户插话：落到 run.steers 并发事件。返回更新后的 run，状态不允许时返回 null。 */
export async function addAgentRunSteer(runId: string, text: string) {
    const id = `steer-${nanoid(8)}`;
    const createdAt = Date.now();
    let rejected: "limit" | undefined;
    const updated = await updateAgentRunInteraction(
        runId,
        (current) => {
            if (!isAgentRunInteractive(current)) return null;
            const steers = current.steers || [];
            if (steers.length >= AGENT_STEER_MAX_PER_RUN) {
                rejected = "limit";
                return null;
            }
            return { patch: { steers: [...steers, { id, text, createdAt }] }, event: { type: "run.planning.steer", data: { id, text, status: "queued" } } };
        },
        AGENT_INTERACTIVE_STATUSES,
    );
    return { run: updated, id, rejected };
}

/** 用户回答反问（或跳过）。 */
export async function answerAgentRunQuestion(runId: string, questionId: string, answersValue: unknown, skipped: boolean) {
    let error: string | undefined;
    const updated = await updateAgentRunInteraction(
        runId,
        (current) => {
            const questions = current.questions || [];
            const question = questions.find((item) => item.id === questionId);
            if (!question) {
                error = "问题不存在";
                return null;
            }
            if (question.answeredAt || question.timedOut) {
                error = "这个问题已经回答过或已超时";
                return null;
            }
            const answers = skipped ? [] : normalizeQuestionAnswers(question, answersValue);
            if (!skipped && !answers.length) {
                error = "请至少回答一个问题";
                return null;
            }
            const answeredAt = Date.now();
            return {
                patch: { questions: questions.map((item) => (item.id === questionId ? { ...item, answeredAt, answers, ...(skipped ? { skipped: true } : {}) } : item)) },
                event: { type: "run.planning.question", data: { id: questionId, status: skipped ? "skipped" : "answered", answers } },
            };
        },
        AGENT_INTERACTIVE_STATUSES,
    );
    return { run: updated, error };
}

/** 取走未读插话（标记 appliedAt 并发 applied 事件）；执行权丢失或没有新插话时返回空数组。 */
export async function drainAgentRunSteers(runId: string, executionId?: string) {
    let drained: string[] = [];
    await updateAgentRunInteraction(
        runId,
        (current) => {
            const pending = (current.steers || []).filter((steer) => !steer.appliedAt);
            if (!pending.length) return null;
            const appliedAt = Date.now();
            const ids = new Set(pending.map((steer) => steer.id));
            drained = pending.map((steer) => steer.text);
            return {
                patch: { steers: (current.steers || []).map((steer) => (ids.has(steer.id) ? { ...steer, appliedAt } : steer)) },
                event: { type: "run.planning.steer", data: { ids: Array.from(ids), status: "applied" } },
            };
        },
        ["running"],
        executionId,
    ).catch((error: unknown) => {
        drained = [];
        console.warn("Agent steer drain failed", error instanceof Error ? error.message : error);
    });
    return drained;
}

export function steerMessage(texts: string[]) {
    return `用户在你工作过程中补充了新的要求（与之前的需求冲突时以这里为准）：\n${texts.map((text, index) => `${index + 1}. ${text}`).join("\n")}\n\n请据此调整：需要时可以再观察画布，最终仍调用 create_agent_plan 提交完整计划。`;
}

export type AskUserOutcome = { status: "answered" | "skipped" | "timeout" | "limit" | "invalid"; content: string; summary: string };

/**
 * ask_user：落库问题、发事件，原地等待回答 / 插话 / 超时 / 中止。
 * 返回给模型的工具结果文本与给用户看的一行摘要。
 */
export async function askAgentRunUser(
    runId: string,
    executionId: string,
    argumentsText: string,
    options: {
        signal?: AbortSignal;
        timeoutMs?: number;
        pollMs?: number;
        maxPerRun?: number;
        now?: () => number;
        sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
        /** 视频引导创作：「确认上一阶段产物」的问题必须单独提问，合在一起的问题会被拆开。 */
        videoGuided?: boolean;
        /** 本轮待确认的阶段（上一阶段产物还没被确认时）。 */
        confirmStage?: VideoWorkflowStage;
    } = {},
): Promise<AskUserOutcome> {
    const now = options.now || Date.now;
    const sleep = options.sleep || abortableSleep;
    const timeoutMs = options.timeoutMs ?? AGENT_ASK_USER_TIMEOUT_MS;
    const maxPerRun = options.maxPerRun ?? AGENT_ASK_USER_MAX_PER_RUN;
    const normalized = normalizeAskUserArguments(argumentsText);
    if (typeof normalized === "string") return { status: "invalid", content: JSON.stringify({ error: `${normalized}；请修正参数，或按最合理的假设直接给出计划` }), summary: "提问参数无效" };
    // 确认问题与下一阶段的问题合在一张卡上时，用户选「重画」会让另一半回答失去意义：只发确认问题，其余退回给模型。
    const split = options.videoGuided ? splitStageConfirmationQuestions(normalized, options.confirmStage) : { questions: normalized, deferred: [] };
    const questions = split.questions;
    const deferredNote = split.deferred.length
        ? { deferredQuestions: split.deferred.map((item) => item.question), deferredNote: "确认上一阶段产物的问题必须单独提问：以上问题这次没有发给用户。用户确认满意后，再用一次 ask_user 提这些问题；用户要重画则先只规划重画。" }
        : {};
    const id = `ask-${nanoid(8)}`;
    const askedAt = now();
    let limited = false;
    const asked = await updateAgentRunInteraction(
        runId,
        (current) => {
            const existing = current.questions || [];
            if (existing.length >= maxPerRun) {
                limited = true;
                return null;
            }
            const question: AgentRunQuestion = { id, questions, askedAt, expiresAt: askedAt + timeoutMs };
            return { patch: { questions: [...existing, question] }, event: { type: "run.planning.question", data: { id, questions, status: "pending", expiresAt: question.expiresAt } } };
        },
        ["running"],
        executionId,
    );
    if (limited) return { status: "limit", content: JSON.stringify({ error: "本次任务的提问次数已用完。请按最合理的假设直接给出计划，并在 reply 里说明你的假设。" }), summary: "提问次数已用完" };
    if (!asked) throw new Error("Agent 状态已变化，无法提问");
    const steerBaseline = new Set((asked.steers || []).map((steer) => steer.id));

    while (true) {
        if (options.signal?.aborted) throw abortError();
        const latest = await getAgentRun(runId);
        if (!latest || latest.executionId !== executionId) throw abortError();
        const question = latest.questions?.find((item) => item.id === id);
        if (question?.answeredAt) {
            if (question.skipped) return { status: "skipped", content: JSON.stringify({ status: "skipped", note: "用户选择跳过这些问题，请按最合理的假设继续，并在 reply 里说明你的假设。", ...deferredNote }), summary: "你选择让 Agent 自行判断" };
            return { status: "answered", content: JSON.stringify({ status: "answered", answers: describeAnswers(question), ...answerNotes(question, options.confirmStage), ...deferredNote }), summary: `已回答：${answerSummary(question)}` };
        }
        // 等待期间的插话视为自由回答：标记问题已回答，插话照常由 drain 标为已读并回灌。
        const freeSteers = (latest.steers || []).filter((steer) => !steer.appliedAt && !steerBaseline.has(steer.id));
        if (freeSteers.length) {
            const freeText = freeSteers
                .map((steer) => steer.text)
                .join("\n")
                .slice(0, QUESTION_LIMITS.answerChars);
            await updateAgentRunInteraction(
                runId,
                (current) => {
                    const target = current.questions?.find((item) => item.id === id);
                    if (!target || target.answeredAt || target.timedOut) return null;
                    const answeredAt = now();
                    return {
                        patch: {
                            questions: current.questions!.map((item) => (item.id === id ? { ...item, answeredAt, answers: [{ id: "free", answer: freeText }] } : item)),
                            steers: (current.steers || []).map((steer) => (freeSteers.some((free) => free.id === steer.id) ? { ...steer, appliedAt: answeredAt } : steer)),
                        },
                        event: { type: "run.planning.question", data: { id, status: "answered", answers: [{ id: "free", answer: freeText }], steerIds: freeSteers.map((steer) => steer.id) } },
                    };
                },
                ["running"],
                executionId,
            );
            return { status: "answered", content: JSON.stringify({ status: "answered", freeTextAnswer: freeText, ...deferredNote }), summary: `已回答：${clip(freeText, 60)}` };
        }
        if (now() >= askedAt + timeoutMs) {
            await updateAgentRunInteraction(
                runId,
                (current) => {
                    const target = current.questions?.find((item) => item.id === id);
                    if (!target || target.answeredAt || target.timedOut) return null;
                    return { patch: { questions: current.questions!.map((item) => (item.id === id ? { ...item, timedOut: true } : item)) }, event: { type: "run.planning.question", data: { id, status: "timeout" } } };
                },
                ["running"],
                executionId,
            );
            const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
            return { status: "timeout", content: JSON.stringify({ status: "timeout", note: `用户在 ${minutes} 分钟内没有回答。请按最合理的假设继续，并在 reply 里说明你的假设。` }), summary: "等待超时，Agent 将自行判断" };
        }
        await sleep(options.pollMs ?? ASK_USER_POLL_MS, options.signal);
    }
}

/**
 * 重新规划（暂停后恢复、重试）时的交互上下文：此前全部插话 + 已回答的问题，作为一条用户消息补进规划输入，
 * 并把插话标为已读，避免模型把同一个问题再问一遍、或丢掉用户之前的补充。
 */
export async function agentRunInteractionContext(runId: string, executionId: string) {
    const run = await getAgentRun(runId);
    if (!run) return undefined;
    const steers = run.steers || [];
    const answered = (run.questions || []).filter((question) => question.answeredAt || question.timedOut);
    if (steers.some((steer) => !steer.appliedAt)) await drainAgentRunSteers(runId, executionId);
    if (!steers.length && !answered.length) return undefined;
    const parts: string[] = [];
    if (answered.length) {
        parts.push(
            `你之前向用户提过的问题与回答（不要重复提问）：\n${answered
                .map((question) => {
                    const answers = question.skipped
                        ? "用户选择跳过，自行判断"
                        : question.timedOut
                          ? "用户未回答，自行判断"
                          : describeAnswers(question)
                                .map((item) => `${item.question}：${item.answer}${"shots" in item && item.shots ? `（最终分镜：${JSON.stringify(item.shots)}）` : ""}`)
                                .join("；");
                    return `- ${question.questions.map((item) => item.question).join(" / ")} → ${answers}`;
                })
                .join("\n")}`,
        );
    }
    if (steers.length) parts.push(steerMessage(steers.map((steer) => steer.text)));
    return parts.join("\n\n");
}

function describeAnswers(question: AgentRunQuestion) {
    const byId = new Map(question.questions.map((item) => [item.id, item.question]));
    return (question.answers || []).map((item) => ({
        question: byId.get(item.id) || "补充说明",
        answer: item.mode === "delegate" ? "你来定（这个问题由你按最合理的判断决定）" : item.mode === "autopilot" ? "剩下的你定（之后所有阶段由你自主完成，不再提问）" : item.answer,
        ...(item.shots?.length ? { shots: item.shots, totalSeconds: videoWorkflowTotalSeconds(item.shots) } : {}),
    }));
}

/** 回答附带的说明：用户选了「剩下的你定」时提醒模型打开 autopilot；交回了分镜时以它为准。 */
function answerNotes(question: AgentRunQuestion, confirmStage?: VideoWorkflowStage) {
    const answers = question.answers || [];
    const notes: string[] = [];
    // 旧数据 / 拆分漏网：确认问题选了重画，同时还回答了别的问题——这些回答由工作流状态保存，重画确认后直接使用。
    const confirmIds = new Set(question.questions.filter((item) => isStageConfirmationQuestion(item, confirmStage)).map((item) => item.id));
    const redraw = answers.some((item) => confirmIds.has(item.id) && isRedrawAnswer(item));
    if (redraw && answers.some((item) => !confirmIds.has(item.id))) notes.push("用户选择重画，同时回答了其他问题：这次只规划重画（videoWorkflow.stage 保持上一阶段）；其他回答已被保存，重画完成、用户确认满意后直接使用，不要再问。");
    if (answers.some((item) => item.mode === "autopilot")) notes.push("用户把剩下的决定都交给你：本轮不要再调用 ask_user，计划里 videoWorkflow.autopilot=true，按最合理的判断继续推进。");
    if (answers.some((item) => item.shots?.length)) notes.push("answers 里的 shots 是用户编辑后的最终分镜（时长、增删都以它为准），后续计划与 videoWorkflow.shots 必须使用它。");
    return notes.length ? { note: notes.join("") } : {};
}

function answerSummary(question: AgentRunQuestion) {
    return clip((question.answers || []).map((item) => (item.shots?.length ? `${item.answer}（${item.shots.length} 镜，${videoWorkflowTotalSeconds(item.shots)} 秒）` : item.answer)).join("；"), 60);
}

function clip(value: string, max: number) {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function abortError() {
    const error = new Error("Agent run aborted");
    error.name = "AbortError";
    return error;
}

function abortableSleep(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve) => {
        if (signal?.aborted) return resolve();
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function boundedInt(value: string | undefined, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}
