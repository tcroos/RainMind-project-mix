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
import { getAgentRun, updateAgentRunInteraction, type AgentRun, type AgentRunQuestion, type AgentRunQuestionItem, type AgentRunStatus } from "./agent-run-store";

export const AGENT_STEER_MAX_CHARS = 1000;
export const AGENT_STEER_MAX_PER_RUN = 10;
/** 计划生成过程中到达的插话最多让计划作废重来几次（之后的插话留给下一轮对话）。 */
export const MAX_STEER_REPLANS = 2;
export const AGENT_ASK_USER_MAX_PER_RUN = boundedInt(process.env.AGENT_ASK_USER_MAX_PER_RUN, 2, 0, 5);
export const AGENT_ASK_USER_TIMEOUT_MS = boundedInt(process.env.AGENT_ASK_USER_TIMEOUT_MS, 10 * 60_000, 10_000, 30 * 60_000);
const ASK_USER_POLL_MS = 800;
const QUESTION_LIMITS = { questions: 3, questionChars: 200, options: 6, optionChars: 40, answerChars: 500 } as const;
/** 可以插话 / 回答的状态：规划中（排队或已认领）。执行阶段（已有任务）不再接受插话。 */
export const AGENT_INTERACTIVE_STATUSES: AgentRunStatus[] = ["planning", "running"];

export const ASK_USER_TOOL_NAME = "ask_user";

export const agentAskUserTool: TextPlanningTool = {
    name: ASK_USER_TOOL_NAME,
    description:
        "向用户提问并等待回答。只在需求存在会明显改变结果、且无法从画布或上下文推断的关键分歧时使用（例如：要几张、选哪种风格方向、改哪个节点）。一次最多 3 个问题，尽量给出 2–4 个候选选项方便用户一键选择。不要为了确认显而易见的事情提问；能合理假设时直接给出计划。",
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
                        options: { type: ["array", "null"], description: "2–4 个候选回答（每个 ≤20 字）；开放问题填 null", items: { type: "string" } },
                    },
                    required: ["question", "options"],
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
            const options = Array.isArray(record.options)
                ? Array.from(new Set(record.options.flatMap((option) => (typeof option === "string" && option.trim() ? [option.trim().slice(0, QUESTION_LIMITS.optionChars)] : []))))
                      .slice(0, QUESTION_LIMITS.options)
                : [];
            return { id: `q${index + 1}`, question, ...(options.length >= 2 ? { options } : {}) };
        })
        .filter((item): item is AgentRunQuestionItem => Boolean(item))
        .slice(0, QUESTION_LIMITS.questions);
    return questions.length ? questions : "ask_user 至少需要 1 个非空问题";
}

export function normalizeQuestionAnswers(question: Pick<AgentRunQuestion, "questions">, value: unknown) {
    const list = Array.isArray(value) ? value : [];
    const known = new Set(question.questions.map((item) => item.id));
    const answers = new Map<string, string>();
    for (const item of list) {
        const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        const id = typeof record.id === "string" ? record.id : "";
        const answer = typeof record.answer === "string" ? record.answer.trim().slice(0, QUESTION_LIMITS.answerChars) : "";
        if (known.has(id) && answer && !answers.has(id)) answers.set(id, answer);
    }
    return Array.from(answers, ([id, answer]) => ({ id, answer }));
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
    options: { signal?: AbortSignal; timeoutMs?: number; pollMs?: number; maxPerRun?: number; now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {},
): Promise<AskUserOutcome> {
    const now = options.now || Date.now;
    const sleep = options.sleep || abortableSleep;
    const timeoutMs = options.timeoutMs ?? AGENT_ASK_USER_TIMEOUT_MS;
    const maxPerRun = options.maxPerRun ?? AGENT_ASK_USER_MAX_PER_RUN;
    const questions = normalizeAskUserArguments(argumentsText);
    if (typeof questions === "string") return { status: "invalid", content: JSON.stringify({ error: `${questions}；请修正参数，或按最合理的假设直接给出计划` }), summary: "提问参数无效" };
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
            if (question.skipped) return { status: "skipped", content: JSON.stringify({ status: "skipped", note: "用户选择跳过这些问题，请按最合理的假设继续，并在 reply 里说明你的假设。" }), summary: "你选择让 Agent 自行判断" };
            return { status: "answered", content: JSON.stringify({ status: "answered", answers: describeAnswers(question) }), summary: `已回答：${answerSummary(question)}` };
        }
        // 等待期间的插话视为自由回答：标记问题已回答，插话照常由 drain 标为已读并回灌。
        const freeSteers = (latest.steers || []).filter((steer) => !steer.appliedAt && !steerBaseline.has(steer.id));
        if (freeSteers.length) {
            const freeText = freeSteers.map((steer) => steer.text).join("\n").slice(0, QUESTION_LIMITS.answerChars);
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
            return { status: "answered", content: JSON.stringify({ status: "answered", freeTextAnswer: freeText }), summary: `已回答：${clip(freeText, 60)}` };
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
                    const answers = question.skipped ? "用户选择跳过，自行判断" : question.timedOut ? "用户未回答，自行判断" : describeAnswers(question).map((item) => `${item.question}：${item.answer}`).join("；");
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
    return (question.answers || []).map((item) => ({ question: byId.get(item.id) || "补充说明", answer: item.answer }));
}

function answerSummary(question: AgentRunQuestion) {
    return clip((question.answers || []).map((item) => item.answer).join("；"), 60);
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
