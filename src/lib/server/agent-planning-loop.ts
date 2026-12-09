/**
 * 画布规划的多轮 ReAct 循环：模型可以先调用只读工具（read_canvas / read_nodes / view_images）观察画布，
 * 每轮工具结果作为 tool 消息回灌，直到调用 create_agent_plan 给出最终计划。
 *
 * - 观察轮数上限 AGENT_PLANNER_MAX_OBSERVATION_ROUNDS（默认 4，环境变量可配 0–8）；用完后强制只允许 create_agent_plan。
 *   总调用数 ≤ 观察轮数 + 1（不含校验修复轮，修复轮仍在执行器里走原有通道）。
 * - 「单轮」模式（custom 协议 / 上游拒绝工具参数时的降级）：仍用原来的 JSON 规划请求；计划里 read_nodes 读了
 *   又要修改的节点（原 B5）在这里作为观察消息回灌，与 ReAct 共用同一个轮数预算与计费规则，不再有第二套通道。
 * - 计费：每轮一次模型调用，各自独立的计费幂等键（第 0 轮沿用 agent-plan / agent-plan-text-only，之后为
 *   agent-plan-step-N）。退费规则：
 *   1. 上游返回无效结构的那一轮：由 onInvalidResponse 当场退回（原有逻辑）；
 *   2. 被替换的计划轮（计划里读了节点又改它，回灌原文后重规划）：当场退回该轮（与原 B5 一致）；
 *   3. 观察轮（模型主动调用只读工具）：计入本次规划，计划被采纳后保留；
 *   4. 本候选渠道的循环任何一处失败 / 被取消：本循环内已扣的所有轮次全部退回，再交给执行器做渠道降级。
 *   采纳后执行器在 refundAcceptedPlan 里一并退回观察轮（计划最终没能落库时）。
 * - 这里不做计划校验 / 冻结 / 报价 / 删除确认：最终计划交回执行器走原有流程，确认语义不变。
 */
import { GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { isPlanningStepUnsupportedError, type PlanningStepMessage, type PlanningToolCall, type TextPlanningTool } from "@/lib/server/text-planning-runtime";
import type { AgentFunctionCallResult } from "./agent-function-call";
import { createIncrementalPlanParser, createJsonStringFieldStreamer, type AgentPlanDraftItem } from "./agent-plan-stream-parser";
import { agentPlannerTools, isAgentPlannerReadTool, plannerToolCallSummary, type PlannerToolResult } from "./agent-planner-tools";
import type { PlanningEventSink } from "./agent-planning-events";
import { AGENT_NO_VISION_NOTE } from "./agent-vision";
import { agentAskUserTool, ASK_USER_TOOL_NAME, MAX_STEER_REPLANS, steerMessage, type AskUserOutcome } from "./agent-run-interaction";

export const AGENT_PLANNER_MAX_OBSERVATION_ROUNDS = boundedInt(process.env.AGENT_PLANNER_MAX_OBSERVATION_ROUNDS, 4, 0, 8);
export const AGENT_PLANNER_REACT_ENABLED = process.env.AGENT_PLANNER_REACT !== "0";

export type PlanningLoopAudit = {
    mode: "react" | "single";
    /** 实际发出的模型调用数（含观察轮、被替换的计划轮、最终计划轮）。 */
    rounds: number;
    observationRounds: number;
    toolCalls: number;
    forcedFinal?: boolean;
    /** 读到的插话条数 / 因插话作废重来的计划数 / 反问次数。 */
    steers?: number;
    steerReplans?: number;
    questions?: number;
    degradedReason?: string;
    /** 本循环保留扣费（未退回）的积分合计。 */
    pointsCost?: number;
};

export type PlanningLoopRoundContext = {
    round: number;
    keyScope: string;
    forceTool?: string;
    textOnly: boolean;
    /** 本轮模型调用的中止信号：run 被暂停 / 取消，或插话打断了这一轮（见 watchSteers）。 */
    signal?: AbortSignal;
    /** 上游已开始返回（已扣费）时交回本轮计费信息：本轮被插话打断时据此退费。 */
    onCharged?: (billing: AgentFunctionCallResult) => void;
};

/**
 * 规划检查点：react 模式每轮工具调用前后保存，进程重启后从这里续跑（不重新观察、不重复提问）。
 * appended 是初始消息之后追加的全部对话（图片去掉）；最后一条是带 toolCalls 的 assistant 消息且没有对应的
 * tool 结果时，表示这些工具调用还没执行完（例如正在等用户回答 ask_user），续跑时先补执行它们。
 */
export type PlanningLoopCheckpoint = {
    round: number;
    appended: PlanningStepMessage[];
    observationRounds: number;
    toolCalls: number;
    questions?: number;
    steers?: number;
    steerReplans?: number;
    observedNodeIds: string[];
    textOnly: boolean;
    /** 已经续跑过几次：续跑后的计费幂等键加后缀，不与中断前那次调用共用。 */
    resumes: number;
};

export type PlanningLoopInput = {
    mode: "react" | "single";
    degradedReason?: string;
    maxObservationRounds?: number;
    finalTool: { name: string; description: string; parameters: Record<string, unknown>; strict?: boolean };
    messages: PlanningStepMessage[];
    /** 原生多轮一步（react 模式）。 */
    requestStep: (
        messages: PlanningStepMessage[],
        context: PlanningLoopRoundContext & { tools: TextPlanningTool[]; onToolArgumentsDelta: (callKey: string, name: string, delta: string) => void; onContentDelta: (delta: string) => void },
    ) => Promise<{ calls: PlanningToolCall[]; billing: AgentFunctionCallResult; content?: string }>;
    /** 单轮 JSON 规划请求（single 模式与 react 降级）。 */
    requestPlan: (messages: PlanningStepMessage[], context: PlanningLoopRoundContext & { onArgumentsDelta: (delta: string) => void }) => Promise<AgentFunctionCallResult>;
    executeTool: (call: PlanningToolCall, options: { imagesSupported: boolean }) => Promise<PlannerToolResult>;
    /**
     * 规划模型能否看图（见 agent-vision.ts）。false：不提供 view_images / view_media、不随消息附图、提示词说明看不到画面；
     * 不传按 true（原有行为：附图被上游拒绝时退回纯文本）。
     */
    visionSupported?: boolean;
    /** 合并 B5：计划读了又要改、但还没观察过的节点原文；返回 undefined 表示计划可以交给执行器。 */
    planObservation: (argumentsText: string, observedNodeIds: ReadonlySet<string>) => Promise<{ text: string; nodeIds: string[] } | undefined>;
    refund: (call: AgentFunctionCallResult) => Promise<unknown>;
    /** 取走用户在运行中追加的要求（插话）；没有时返回空数组。 */
    drainSteers?: () => Promise<string[]>;
    /** 反问：模型调用 ask_user 时原地等待用户回答（仅 react 模式提供该工具）。 */
    askUser?: (call: PlanningToolCall) => Promise<AskUserOutcome>;
    sink?: PlanningEventSink;
    signal?: AbortSignal;
    /** 发给模型的 ask_user 定义（按场景裁剪过的）；不给时用完整定义。 */
    askTool?: TextPlanningTool;
    /** 断点续跑：上次中断时保存的检查点（只在 react 模式使用）。 */
    resume?: PlanningLoopCheckpoint;
    /** 保存检查点（失败不影响规划）。 */
    onCheckpoint?: (checkpoint: PlanningLoopCheckpoint) => Promise<unknown> | unknown;
    /**
     * 插话监听：模型调用进行中有新插话时调用 onSteer（可多次调用，只生效一次）；返回取消监听的函数。
     * 有插话时立即中止这一轮上游调用、带着插话重新规划，而不是等这一轮（常常 10 秒以上）跑完。
     */
    watchSteers?: (onSteer: () => void) => () => void;
};

export type PlanningLoopResult = {
    call: AgentFunctionCallResult;
    /** 计划采纳后仍保留扣费的观察轮（不含最终计划轮）。 */
    observationCharges: AgentFunctionCallResult[];
    /** 去掉图片、工具消息改写为纯文本的完整对话，供修复轮复用。 */
    transcript: Array<{ role: string; content: string }>;
    /** 最后一轮是否只用了纯文本（图片被渠道拒绝）。 */
    textOnly: boolean;
    audit: PlanningLoopAudit;
    draftItems: AgentPlanDraftItem[];
};

/**
 * 让模型像对话一样边说边做：每一步在工具调用之前先用中文对用户说一两句话（正文会以 run.agent.text 流式展示）。
 * 每一步仍必须调用工具；正文里不要出现 JSON、提示词原文或内部字段。
 */
export const AGENT_NARRATION_INSTRUCTION =
    "每一步都必须调用工具。调用工具之前，先用一两句简短、口语化的中文直接对用户说明你接下来要做什么、为什么（例如「我先看看画布上已有的内容。」「信息够了，我来安排：先画一张主图，再写配文。」）；不要复述系统说明，不要在正文里写 JSON、字段名或工具名。";

export const AGENT_NARRATION_REMINDER = "再次提醒：本轮回复先输出一两句对用户说的中文（说明你接下来要做什么），然后再调用工具；调用 create_agent_plan 之前也要先用一句话告诉用户你的安排。这句话是给用户看的，和计划 JSON 里的 reply 字段分开。";

/** 插话打断了正在进行的模型调用。 */
class PlanningSteerInterrupt extends Error {
    constructor(
        readonly charged: AgentFunctionCallResult | undefined,
        readonly narrated: string,
    ) {
        super("planning round interrupted by steer");
        this.name = "PlanningSteerInterrupt";
    }
}

const FORCE_FINAL_NOTE = "只读观察次数已用完。请立即调用 create_agent_plan 给出完整的最终计划，不要再调用其他工具。";

function withReactInstruction(messages: PlanningStepMessage[], remainingRounds: number, canAsk = false, visionSupported = true) {
    const instruction = reactPlanningInstruction(Math.max(0, remainingRounds), canAsk, visionSupported);
    // 「先说再做」的要求同时放在系统消息末尾：规划提示词很长，只放开头时模型常常直接调用工具、一句话也不说。
    if (messages[0]?.role === "system") return [{ ...messages[0], content: `${instruction}\n\n${messages[0].content}\n\n${AGENT_NARRATION_REMINDER}` }, ...messages.slice(1)];
    return [{ role: "system", content: `${instruction}\n\n${AGENT_NARRATION_REMINDER}` }, ...messages];
}

export { AGENT_NO_VISION_NOTE };

export function reactPlanningInstruction(maxObservationRounds: number, canAsk = false, visionSupported = true) {
    const ask = canAsk ? "需求存在会明显改变结果、又无法从画布推断的关键分歧时，可以调用 ask_user 向用户提问并等待回答（尽量给出候选选项；能合理假设就不要问）。" : "";
    const view = visionSupported ? "、view_media（查看图片节点或视频关键帧）" : "";
    return `${visionSupported ? "" : AGENT_NO_VISION_NOTE}你可以分多轮工作：先调用只读工具 read_canvas（分页浏览画布概览）、read_nodes（读取节点全文）${view}观察画布，信息足够后调用 create_agent_plan 提交唯一的最终计划。只读工具不会修改画布；最多还能观察 ${maxObservationRounds} 轮，用完后必须直接给出计划。信息已经足够时不要为了观察而观察，直接调用 create_agent_plan。${ask}${AGENT_NARRATION_INSTRUCTION}`;
}

export async function runAgentPlanningLoop(input: PlanningLoopInput): Promise<PlanningLoopResult> {
    const maxObservationRounds = Math.max(0, input.maxObservationRounds ?? AGENT_PLANNER_MAX_OBSERVATION_ROUNDS);
    const visionSupported = input.visionSupported !== false;
    const textOnlyMessages = (messages: PlanningStepMessage[]) => messages.map(({ images: _images, ...message }) => message);
    // 模型看不到图：一开始就不附图（不靠上游报错再退回纯文本）。
    const initialMessages: PlanningStepMessage[] = visionSupported ? input.messages : textOnlyMessages(input.messages);
    const hasImages = initialMessages.some((message) => message.images?.length);
    const charged: AgentFunctionCallResult[] = [];
    const observed = new Set<string>();
    const audit: PlanningLoopAudit = { mode: input.mode, rounds: 0, observationRounds: 0, toolCalls: 0, ...(input.degradedReason ? { degradedReason: input.degradedReason } : {}) };
    let messages: PlanningStepMessage[] = [...initialMessages];
    let textOnly = false;
    let draftItems: AgentPlanDraftItem[] = [];
    /** 本轮已经把计划 reply 流给了用户：作废这版计划时也要发 plan_draft_reset，前端据此撤掉流式回复。 */
    let replyStreamed = false;
    let mode = input.mode;
    /** 运行中从 react 降级为单轮：第 0 轮已用过 agent-plan 键，JSON 请求换用 agent-plan-json，避免与失败的那次共用计费键。 */
    let degradedAtRuntime = false;
    const canAsk = Boolean(input.askUser);
    // 断点续跑：恢复对话、观察计数与已读节点；续跑后的计费键加后缀（中断前那次调用的扣费不复用、也不重复）。
    const resume = input.resume && input.mode === "react" ? input.resume : undefined;
    const resumes = resume ? resume.resumes + 1 : 0;
    const keySuffix = resumes ? `-r${resumes}` : "";
    let startRound = 0;
    let pendingCalls: PlanningToolCall[] = [];
    if (resume) {
        messages = [...input.messages, ...resume.appended];
        audit.observationRounds = resume.observationRounds;
        audit.toolCalls = resume.toolCalls;
        if (resume.questions) audit.questions = resume.questions;
        if (resume.steers) audit.steers = resume.steers;
        if (resume.steerReplans) audit.steerReplans = resume.steerReplans;
        resume.observedNodeIds.forEach((id) => observed.add(id));
        textOnly = resume.textOnly;
        startRound = resume.round;
        pendingCalls = unansweredToolCalls(messages);
    }
    const checkpoint = async (round: number) => {
        if (!input.onCheckpoint || mode !== "react") return;
        try {
            await input.onCheckpoint({
                round,
                appended: messages.slice(input.messages.length).map(checkpointMessage),
                observationRounds: audit.observationRounds,
                toolCalls: audit.toolCalls,
                ...(audit.questions ? { questions: audit.questions } : {}),
                ...(audit.steers ? { steers: audit.steers } : {}),
                ...(audit.steerReplans ? { steerReplans: audit.steerReplans } : {}),
                observedNodeIds: Array.from(observed),
                textOnly,
                resumes,
            });
        } catch (error) {
            console.warn("Agent planning checkpoint failed", error instanceof Error ? error.message : error);
        }
    };
    /** 取走插话并作为用户消息回灌；返回是否有新插话。 */
    const injectSteers = async () => {
        if (!input.drainSteers) return false;
        const texts = await input.drainSteers().catch(() => [] as string[]);
        if (!texts.length) return false;
        audit.steers = (audit.steers || 0) + texts.length;
        messages.push({ role: "user", content: steerMessage(texts) });
        return true;
    };
    /** 计划提交前又到了插话：这版计划作废（退费）、插话回灌后重规划；超过上限的插话留在下一轮对话处理。 */
    const steerSupersedes = async (call: AgentFunctionCallResult, pushPlanTurn: () => void) => {
        if (!input.drainSteers || (audit.steerReplans || 0) >= MAX_STEER_REPLANS) return false;
        const texts = await input.drainSteers().catch(() => [] as string[]);
        if (!texts.length) return false;
        audit.steers = (audit.steers || 0) + texts.length;
        audit.steerReplans = (audit.steerReplans || 0) + 1;
        charged.splice(charged.indexOf(call), 1);
        await refundQuietly(call);
        pushPlanTurn();
        messages.push({ role: "user", content: `上面这版计划尚未提交。${steerMessage(texts)}` });
        return true;
    };
    /**
     * 包一层模型调用：调用进行中到了插话（且重规划次数没用完）就立即中止这一轮，抛出 PlanningSteerInterrupt，
     * 由外层退掉这一轮的扣费、带着插话重新规划。run 本身被暂停 / 取消时照常抛出原错误。
     */
    const interruptible = async <T>(narration: { text: string }, call: (signal: AbortSignal | undefined, onCharged: (billing: AgentFunctionCallResult) => void) => Promise<T>): Promise<T> => {
        if (!input.watchSteers || !input.drainSteers || (audit.steerReplans || 0) >= MAX_STEER_REPLANS) return call(input.signal, () => undefined);
        const round = new AbortController();
        const signal = input.signal ? AbortSignal.any([input.signal, round.signal]) : round.signal;
        let interrupted = false;
        let billing: AgentFunctionCallResult | undefined;
        const stop = input.watchSteers(() => {
            if (interrupted || input.signal?.aborted) return;
            interrupted = true;
            round.abort(new Error("steer"));
        });
        try {
            return await call(signal, (value) => {
                billing = value;
            });
        } catch (error) {
            if (interrupted && !input.signal?.aborted) throw new PlanningSteerInterrupt(billing, narration.text);
            throw error;
        } finally {
            stop();
        }
    };
    /** 插话打断后：退掉这一轮、作废草稿、把已说出口的半句话收尾，再把插话作为用户消息回灌。 */
    const handleSteerInterrupt = async (interrupt: PlanningSteerInterrupt, round: number) => {
        audit.steerReplans = (audit.steerReplans || 0) + 1;
        if (interrupt.charged) await refundQuietly(interrupt.charged);
        const spoken = interrupt.narrated.trim();
        if (spoken && !/[。！？!?…~～.」）)]$/u.test(spoken)) input.sink?.text(`t${round}`, "…");
        if (draftItems.length || replyStreamed) {
            draftItems = [];
            replyStreamed = false;
            await input.sink?.planDraftReset("steer");
        }
        const texts = await input.drainSteers!().catch(() => [] as string[]);
        if (spoken) messages.push({ role: "assistant", content: spoken.slice(0, 2_000) });
        if (!texts.length) return;
        audit.steers = (audit.steers || 0) + texts.length;
        messages.push({ role: "user", content: `${spoken ? "（你刚才的话被打断了。）" : ""}${steerMessage(texts)}` });
    };

    const startDraft = (round: number) => {
        if (draftItems.length || replyStreamed) void input.sink?.planDraftReset("observation");
        draftItems = [];
        replyStreamed = false;
        input.sink?.setRound(round);
        const parsers = new Map<string, ReturnType<typeof createIncrementalPlanParser>>();
        // 计划 JSON 的 reply 字段边到边推给用户（run.agent.text，id=reply-<轮次>）；同一轮只推第一份计划的 reply。
        let replyKey: string | undefined;
        const reply = createJsonStringFieldStreamer("reply", (delta) => {
            replyStreamed = true;
            input.sink?.text(`reply-${round}`, delta);
        });
        return (key: string, delta: string) => {
            let parser = parsers.get(key);
            if (!parser) {
                parser = createIncrementalPlanParser((item) => {
                    draftItems.push(item);
                    void input.sink?.planItem(item);
                });
                parsers.set(key, parser);
            }
            parser.push(delta);
            replyKey ??= key;
            if (replyKey === key) reply.push(delta);
        };
    };
    const refundQuietly = async (call: AgentFunctionCallResult) => {
        try {
            await input.refund(call);
        } catch (error) {
            console.error("Agent planning round refund failed", error instanceof Error ? error.message : error);
        }
    };
    const rethrowable = (error: unknown) => input.signal?.aborted || error instanceof GenerationSubmissionUncertainError;
    const finish = (call: AgentFunctionCallResult): PlanningLoopResult => {
        const observationCharges = charged.filter((item) => item !== call);
        const kept = [...observationCharges, call].reduce((sum, item) => sum + (Number.isFinite(item.pointsCost) ? item.pointsCost! : 0), 0);
        return {
            call,
            observationCharges,
            transcript: flattenPlanningTranscript(messages),
            textOnly,
            audit: { ...audit, mode, ...(kept > 0 ? { pointsCost: Number(kept.toFixed(4)) } : {}) },
            draftItems,
        };
    };

    try {
        if (pendingCalls.length) {
            // 中断前模型已经发起、但还没拿到结果的工具调用（例如正在等用户回答）：先补执行，不重新调用模型。
            await executeCalls(pendingCalls);
            await checkpoint(startRound + 1);
            startRound += 1;
        }
        for (let round = startRound; ; round += 1) {
            const remaining = maxObservationRounds - audit.observationRounds;
            const forceTool = remaining <= 0 ? input.finalTool.name : undefined;
            const keyScope = `${round === 0 ? (textOnly ? "agent-plan-text-only" : "agent-plan") : `agent-plan-step-${round}`}${keySuffix}`;
            const feed = startDraft(round);
            if (round > 0) await injectSteers();

            if (mode === "react") {
                if (forceTool && round > 0 && !audit.forcedFinal) {
                    audit.forcedFinal = true;
                    messages.push({ role: "user", content: FORCE_FINAL_NOTE });
                }
                // 工具声明始终完整（历史消息里引用过的只读工具必须仍有声明，部分协议会校验）；强制出计划靠 forceTool 限定。
                const tools = [...agentPlannerTools(visionSupported), ...(canAsk ? [input.askTool || agentAskUserTool] : []), input.finalTool];
                const request = (useTextOnly: boolean, scope: string) => {
                    audit.rounds += 1;
                    const outgoing = withReactInstruction(useTextOnly ? textOnlyMessages(messages) : messages, maxObservationRounds - audit.observationRounds, canAsk, visionSupported);
                    const narration = { text: "" };
                    const narrate = createNarrationGate((delta) => {
                        narration.text += delta;
                        input.sink?.text(`t${round}`, delta);
                    });
                    return interruptible(narration, (signal, onCharged) =>
                        input.requestStep(outgoing, { round, keyScope: scope, forceTool, textOnly: useTextOnly, tools, signal, onCharged, onToolArgumentsDelta: (key, name, delta) => name === input.finalTool.name && feed(key, delta), onContentDelta: narrate }),
                    );
                };
                let step: Awaited<ReturnType<PlanningLoopInput["requestStep"]>> | undefined;
                try {
                    step = await request(textOnly, keyScope);
                } catch (error) {
                    if (error instanceof PlanningSteerInterrupt) {
                        await handleSteerInterrupt(error, round);
                        continue;
                    }
                    if (rethrowable(error)) throw error;
                    if (round > 0) {
                        // 中途才被拒（如网关不认 role=tool 消息）：把已有观察转写成纯文本，降级为单轮 JSON 规划继续，不丢观察结果。
                        if (!isPlanningStepUnsupportedError(error)) throw error;
                        mode = "single";
                        degradedAtRuntime = true;
                        audit.mode = "single";
                        audit.degradedReason = `上游不支持多轮工具消息，第 ${round} 轮起降级为单轮：${error instanceof Error ? error.message.slice(0, 160) : "未知原因"}`;
                        messages = flattenPlanningTranscript(messages);
                        textOnly = true;
                        round -= 1;
                        continue;
                    }
                    let cause = error;
                    if (hasImages && !textOnly) {
                        // 渠道不支持图片输入：先退回纯文本再试一次（与原单轮规划一致）。
                        console.warn("Agent planner rejected image input, retrying text-only", error instanceof Error ? error.message : error);
                        textOnly = true;
                        try {
                            step = await request(true, `agent-plan-text-only${keySuffix}`);
                        } catch (textOnlyError) {
                            if (textOnlyError instanceof PlanningSteerInterrupt) {
                                await handleSteerInterrupt(textOnlyError, round);
                                continue;
                            }
                            if (rethrowable(textOnlyError)) throw textOnlyError;
                            cause = textOnlyError;
                        }
                    }
                    if (!step) {
                        if (!isPlanningStepUnsupportedError(cause)) throw cause;
                        // 上游拒绝工具参数 / 不认工具结构：降级为单轮 JSON 规划，原因记入 plannerAudit。
                        mode = "single";
                        degradedAtRuntime = true;
                        audit.mode = "single";
                        audit.degradedReason = `上游不支持多轮工具调用，规划降级为单轮：${cause instanceof Error ? cause.message.slice(0, 160) : "未知原因"}`;
                        textOnly = false;
                        round -= 1;
                        continue;
                    }
                }
                const result = await handleStep(step, round, Boolean(forceTool), feed);
                if (result) return finish(result);
                continue;
            }

            // 单轮 JSON 规划（含 read_nodes 观察回灌）。
            let call: AgentFunctionCallResult;
            const planKey = `${degradedAtRuntime ? (round === 0 ? "agent-plan-json" : `agent-plan-json-step-${round}`) : round === 0 ? "agent-plan" : `agent-plan-step-${round}`}${keySuffix}`;
            const requestPlan = (planMessages: PlanningStepMessage[], scope: string) => {
                audit.rounds += 1;
                return interruptible({ text: "" }, (signal, onCharged) => input.requestPlan(planMessages, { round, keyScope: scope, textOnly, signal, onCharged, onArgumentsDelta: (delta) => feed("json", delta) }));
            };
            try {
                call = await requestPlan(textOnly ? textOnlyMessages(messages) : messages, planKey);
            } catch (error) {
                if (error instanceof PlanningSteerInterrupt) {
                    await handleSteerInterrupt(error, round);
                    continue;
                }
                if (rethrowable(error) || round > 0 || !hasImages || textOnly) throw error;
                console.warn("Agent planner rejected image input, retrying text-only", error instanceof Error ? error.message : error);
                textOnly = true;
                try {
                    call = await requestPlan(textOnlyMessages(messages), `${planKey}-text-only`);
                } catch (textOnlyError) {
                    if (!(textOnlyError instanceof PlanningSteerInterrupt)) throw textOnlyError;
                    await handleSteerInterrupt(textOnlyError, round);
                    continue;
                }
            }
            charged.push(call);
            const observation = audit.observationRounds < maxObservationRounds ? await input.planObservation(call.arguments, observed) : undefined;
            if (!observation) {
                if (await steerSupersedes(call, () => messages.push({ role: "assistant", content: call.arguments.slice(0, 12_000) }))) continue;
                return finish(call);
            }
            await supersedePlan(call, observation);
            messages.push(
                { role: "assistant", content: call.arguments.slice(0, 12_000) },
                {
                    role: "user",
                    content: `观察结果：你在上一轮计划里用 read_nodes 读取的节点完整内容如下（来自本轮画布）：\n${observation.text.slice(0, 12_000)}\n\n请基于这些原文重新返回完整的 create_agent_plan 参数 JSON：要修改这些节点时直接使用原文，不要再为同一批节点写 read_nodes，也不要编造未读到的内容。`,
                },
            );
        }
    } catch (error) {
        // 本候选渠道的循环失败或被取消：退回本循环内所有仍在扣费的轮次，再交给执行器做渠道降级 / 失败处理。
        for (const call of charged) await refundQuietly(call);
        if (draftItems.length || replyStreamed) void input.sink?.planDraftReset("failover");
        throw error;
    }

    async function supersedePlan(call: AgentFunctionCallResult, observation: { text: string; nodeIds: string[] }) {
        // 计划读了节点又要改它：这一版计划作废（退回该轮费用），原文作为观察回灌后重规划。
        charged.splice(charged.indexOf(call), 1);
        await refundQuietly(call);
        observation.nodeIds.forEach((id) => observed.add(id));
        audit.observationRounds += 1;
        const id = `read-${audit.observationRounds}`;
        audit.toolCalls += 1;
        await input.sink?.toolCall({ id, name: "read_nodes", summary: `读取计划要修改的 ${observation.nodeIds.length} 个节点原文` });
        await input.sink?.toolResult({ id, name: "read_nodes", summary: `已读取 ${observation.nodeIds.length} 个节点，正在按原文重新规划`, ok: true });
    }

    /** 处理 react 模式的一步；返回最终计划调用，或 undefined 表示继续下一轮。 */
    async function handleStep(step: Awaited<ReturnType<PlanningLoopInput["requestStep"]>>, round: number, forced: boolean, feed: (key: string, delta: string) => void): Promise<AgentFunctionCallResult | undefined> {
        charged.push(step.billing);
        const final = step.calls.find((call) => call.name === input.finalTool.name);
        if (final) {
            const call = { ...step.billing, arguments: final.arguments };
            charged[charged.length - 1] = call;
            const observation = audit.observationRounds < maxObservationRounds ? await input.planObservation(final.arguments, observed) : undefined;
            if (!observation) {
                const superseded = await steerSupersedes(call, () => {
                    if (final.id === "content") messages.push({ role: "assistant", content: final.arguments.slice(0, 12_000) });
                    else messages.push({ role: "assistant", content: narrationText(step.content), toolCalls: [final] }, { role: "tool", toolCallId: final.id, toolName: final.name, content: "计划未提交：用户刚补充了新要求，见下一条消息。" });
                });
                return superseded ? undefined : call;
            }
            await supersedePlan(call, observation);
            const note = `计划未提交：你要修改的节点还没有读过原文。以下是这些节点的完整内容：\n${observation.text.slice(0, 12_000)}\n\n请基于原文重新调用 create_agent_plan，不要再为同一批节点写 read_nodes。`;
            if (final.id === "content") messages.push({ role: "assistant", content: final.arguments.slice(0, 12_000) }, { role: "user", content: note });
            else messages.push({ role: "assistant", content: narrationText(step.content), toolCalls: [final] }, { role: "tool", toolCallId: final.id, toolName: final.name, content: note });
            await checkpoint(round + 1);
            return undefined;
        }
        if (forced) {
            // 已强制只允许 create_agent_plan，网关却仍返回了只读工具调用：这一步作废并退费，改用单轮 JSON 规划直接要计划。
            charged.pop();
            await refundQuietly(step.billing);
            audit.rounds += 1;
            const call = await input.requestPlan([...flattenPlanningTranscript(messages), { role: "user", content: FORCE_FINAL_NOTE }], { round, keyScope: `agent-plan-final${keySuffix}`, textOnly: true, signal: input.signal, onArgumentsDelta: (delta) => feed("final-json", delta) });
            charged.push(call);
            return call;
        }
        const calls = step.calls.slice(0, 6);
        // 只有提问的一步不占观察轮数（等用户回答不是观察画布）。
        if (!calls.every((call) => call.name === ASK_USER_TOOL_NAME)) audit.observationRounds += 1;
        messages.push({ role: "assistant", content: narrationText(step.content), toolCalls: calls });
        // 先存一次（工具调用还没结果）：进程在等用户回答时重启，续跑会接着等同一个问题，而不是重新问。
        await checkpoint(round);
        await executeCalls(calls);
        await checkpoint(round + 1);
        return undefined;
    }

    /** 执行一步里的工具调用（只读工具 / ask_user），结果作为 tool 消息追加。 */
    async function executeCalls(calls: PlanningToolCall[]) {
        const images: string[] = [];
        for (const call of calls) {
            audit.toolCalls += 1;
            if (call.name === ASK_USER_TOOL_NAME) {
                // 提问与回答由 run.planning.question 事件展示，这里只先把思考刷出去，不再发工具步骤事件。
                await input.sink?.flush();
                // 等待中被暂停 / 取消会抛出中止错误：交给外层退费并由执行器走中止流程。
                const outcome: AskUserOutcome = input.askUser
                    ? await input.askUser(call)
                    : { status: "invalid", content: JSON.stringify({ error: "当前不能向用户提问，请按最合理的假设直接给出计划" }), summary: "当前不能提问" };
                if (outcome.status !== "invalid" && outcome.status !== "limit") audit.questions = (audit.questions || 0) + 1;
                messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: outcome.content });
                continue;
            }
            const name = isAgentPlannerReadTool(call.name) ? call.name : call.name.slice(0, 40);
            await input.sink?.toolCall({ id: call.id, name, summary: plannerToolCallSummary(call.name, call.arguments) });
            let result: PlannerToolResult;
            try {
                result = await input.executeTool(call, { imagesSupported: visionSupported && !textOnly });
            } catch (error) {
                if (input.signal?.aborted) throw error;
                result = { ok: false, content: JSON.stringify({ error: "读取失败，请换个方式或直接给出计划" }), summary: "读取失败" };
            }
            result.readNodeIds?.forEach((id) => observed.add(id));
            if (result.images?.length) images.push(...result.images);
            await input.sink?.toolResult({ id: call.id, name, summary: result.summary, ok: result.ok });
            messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: result.content.slice(0, 30_000) });
        }
        if (images.length && visionSupported) messages.push({ role: "user", content: `以下是看图工具请求的 ${Math.min(images.length, 8)} 张画面，顺序与工具结果 attached 一致。`, images: images.slice(0, 8) });
    }
}

/** 最后一条 assistant 工具调用里还没有 tool 结果的调用（检查点在执行工具前保存时会出现）。 */
export function unansweredToolCalls(messages: PlanningStepMessage[]) {
    let index = messages.length - 1;
    const answered = new Set<string>();
    while (index >= 0 && messages[index]!.role === "tool") {
        answered.add(messages[index]!.toolCallId || "");
        index -= 1;
    }
    const assistant = messages[index];
    if (!assistant || assistant.role !== "assistant" || !assistant.toolCalls?.length) return [];
    return assistant.toolCalls.filter((call) => !answered.has(call.id));
}

/** 检查点里不存图片（体积大、URL 可能过期）：换成文字说明。 */
function checkpointMessage(message: PlanningStepMessage): PlanningStepMessage {
    if (!message.images?.length) return message;
    const { images: _images, ...rest } = message;
    return { ...rest, content: `${message.content}（图片已在中断前查看）` };
}

/**
 * 正文闸门：正文以 { / [ / ``` 开头时是网关把计划 JSON 塞进了正文（没走工具调用），整轮不当作对用户说的话展示。
 * 开头的空白先攒着，确定不是 JSON 后再一并放行。
 */
export function createNarrationGate(emit: (delta: string) => void) {
    let state: "pending" | "open" | "closed" = "pending";
    let pending = "";
    return (delta: string) => {
        if (!delta || state === "closed") return;
        if (state === "open") return emit(delta);
        pending += delta;
        const lead = pending.trimStart();
        if (!lead) return;
        if (lead.startsWith("`") && lead.length < 3) return;
        if (/^(\{|\[|`{3})/u.test(lead)) {
            state = "closed";
            pending = "";
            return;
        }
        state = "open";
        emit(lead);
        pending = "";
    };
}

/** 回灌进多轮对话的 assistant 正文：只保留真正对用户说的话（计划 JSON 走工具调用，不重复）。 */
export function narrationText(content: string | undefined) {
    const text = (content || "").trim();
    return !text || /^(\{|\[|`{3})/u.test(text) ? "" : text.slice(0, 2_000);
}

/** 多轮对话改写为纯文本（去图片、工具消息转写），用于修复轮等只支持普通消息的请求。 */
export function flattenPlanningTranscript(messages: PlanningStepMessage[]) {
    return messages.flatMap((message): Array<{ role: string; content: string }> => {
        if (message.role === "tool") return [{ role: "user", content: `工具 ${message.toolName || "tool"} 的结果：${message.content.slice(0, 12_000)}` }];
        if (message.role === "assistant" && message.toolCalls?.length) return [{ role: "assistant", content: [message.content, ...message.toolCalls.map((call) => `调用工具 ${call.name}：${call.arguments.slice(0, 2_000)}`)].filter(Boolean).join("\n") }];
        if (message.images?.length) return [{ role: message.role, content: `${message.content}（图片已在之前的轮次中查看）` }];
        return [{ role: message.role, content: message.content }];
    });
}

function boundedInt(value: string | undefined, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}
