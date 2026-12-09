/**
 * 规划过程事件（流式思考 / 工具调用 / 计划草稿）的服务端合并与落库节流。
 *
 * - 思考增量先进缓冲，满足「距上次落库 ≥ flushMs」或「缓冲 ≥ flushChars 字」才落一条 run.planning.thinking；
 *   空闲时由定时器兜底刷出，保证不会每个 token 一条事件。
 * - 所有事件串行落库（保持顺序）；落库失败只记日志，不影响规划本身。
 * - 思考文本只会是模型真实返回的推理内容：没有推理流时什么都不发。落库前会抹掉与 Skill 正文 / 系统提示词逐字相同的
 *   片段（模型有时会原样复述提示词），并保留尾部若干字符到下一批，避免敏感片段被切在两批之间漏过。
 * - 单个 run 的思考总量有上限，超出后不再落库（前端只显示已有内容）。
 * - 正文（模型在工具调用之外对用户说的话，如「我先看看画布」）走同一套合并节流，事件为 run.agent.text
 *   （data.id 区分同一 run 里的不同消息，同 id 的增量前端按顺序拼接）。思考与正文交替时先刷出另一路缓冲，保证时间顺序。
 */
import type { AgentPlanDraftItem } from "./agent-plan-stream-parser";

export const PLANNING_THINKING_FLUSH_MS = 300;
export const PLANNING_THINKING_FLUSH_CHARS = 200;
export const PLANNING_THINKING_MAX_CHARS = 20_000;
const REDACTION_MIN_CHARS = 16;

export const AGENT_TEXT_EVENT = "run.agent.text";
export const AGENT_TEXT_MAX_CHARS = 12_000;

export type PlanningEvent = { type: string; data?: unknown };
export type PlanningEventSink = ReturnType<typeof createPlanningEventSink>;

export function createPlanningEventSink(options: {
    emit: (event: PlanningEvent) => Promise<unknown>;
    secrets?: string[];
    flushMs?: number;
    flushChars?: number;
    maxChars?: number;
    now?: () => number;
    setTimer?: (callback: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}) {
    const flushMs = options.flushMs ?? PLANNING_THINKING_FLUSH_MS;
    const flushChars = options.flushChars ?? PLANNING_THINKING_FLUSH_CHARS;
    const maxChars = options.maxChars ?? PLANNING_THINKING_MAX_CHARS;
    const now = options.now || Date.now;
    const setTimer = options.setTimer || ((callback: () => void, ms: number) => setTimeout(callback, ms));
    const clearTimer = options.clearTimer || ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    const secrets = redactionFragments(options.secrets || []);
    // 保留的尾部长度 = 最长敏感片段长度：任何被切开的片段都会在下一批完整出现后再匹配。
    const holdbackChars = secrets[0]?.length || 0;
    let buffer = "";
    let lastFlushAt = now();
    let emittedChars = 0;
    let timer: unknown;
    let queue: Promise<void> = Promise.resolve();
    let round = 0;
    let textBuffer = "";
    let textId = "";
    let textLastFlushAt = now();
    let textEmittedChars = 0;
    let textTimer: unknown;

    const enqueue = (event: PlanningEvent) => {
        queue = queue.then(() => options.emit(event).then(() => undefined)).catch((error: unknown) => console.warn("Agent planning event dropped", error instanceof Error ? error.message : error));
        return queue;
    };
    const cancelTimer = () => {
        if (timer === undefined) return;
        clearTimer(timer);
        timer = undefined;
    };
    const flushThinking = (final: boolean) => {
        cancelTimer();
        if (!buffer) return;
        const cleaned = redact(buffer, secrets);
        // 非最终批次保留尾部：可能是被切开的敏感片段的前半段。
        const holdback = final ? 0 : Math.min(cleaned.length, holdbackChars);
        const ready = cleaned.slice(0, cleaned.length - holdback);
        buffer = cleaned.slice(cleaned.length - holdback);
        lastFlushAt = now();
        if (!ready || emittedChars >= maxChars) return;
        const text = ready.slice(0, maxChars - emittedChars);
        emittedChars += text.length;
        void enqueue({ type: "run.planning.thinking", data: { text, round } });
    };
    const flushText = (final: boolean) => {
        if (textTimer !== undefined) {
            clearTimer(textTimer);
            textTimer = undefined;
        }
        if (!textBuffer) return;
        const cleaned = redact(textBuffer, secrets);
        const holdback = final ? 0 : Math.min(cleaned.length, holdbackChars);
        const ready = cleaned.slice(0, cleaned.length - holdback);
        textBuffer = cleaned.slice(cleaned.length - holdback);
        textLastFlushAt = now();
        if (!ready || textEmittedChars >= AGENT_TEXT_MAX_CHARS) return;
        const text = ready.slice(0, AGENT_TEXT_MAX_CHARS - textEmittedChars);
        textEmittedChars += text.length;
        void enqueue({ type: AGENT_TEXT_EVENT, data: { id: textId, text, round } });
    };
    const scheduleText = () => {
        if (textTimer !== undefined) return;
        textTimer = setTimer(() => {
            textTimer = undefined;
            flushText(false);
            if (textBuffer) scheduleText();
        }, flushMs);
    };
    const flushAll = () => {
        flushThinking(true);
        flushText(true);
    };
    const schedule = () => {
        if (timer !== undefined) return;
        timer = setTimer(() => {
            timer = undefined;
            flushThinking(false);
            if (buffer) schedule();
        }, flushMs);
    };

    return {
        setRound(value: number) {
            round = value;
        },
        thinking(delta: string) {
            if (!delta || emittedChars >= maxChars) return;
            flushText(true);
            buffer += delta;
            if (buffer.length >= flushChars + holdbackChars || now() - lastFlushAt >= flushMs) flushThinking(false);
            if (buffer) schedule();
        },
        /** 对用户说的正文增量；id 换了视为新的一条消息（先刷出上一条）。 */
        text(id: string, delta: string) {
            if (!delta || textEmittedChars >= AGENT_TEXT_MAX_CHARS) return;
            flushThinking(true);
            if (textId && textId !== id) flushText(true);
            textId = id;
            textBuffer += delta;
            if (textBuffer.length >= flushChars + holdbackChars || now() - textLastFlushAt >= flushMs) flushText(false);
            if (textBuffer) scheduleText();
        },
        /** 立即排队一条任意事件（先刷出思考与正文缓冲，保持顺序）。 */
        event(event: PlanningEvent) {
            flushAll();
            return enqueue(event);
        },
        toolCall(data: { id: string; name: string; summary: string }) {
            flushAll();
            return enqueue({ type: "run.planning.tool_call", data: { ...data, round } });
        },
        toolResult(data: { id: string; name: string; summary: string; ok: boolean }) {
            flushAll();
            return enqueue({ type: "run.planning.tool_result", data: { ...data, round } });
        },
        planItem(item: AgentPlanDraftItem) {
            flushAll();
            return enqueue({ type: "run.planning.plan_item", data: { ...item, round } });
        },
        planDraftReset(reason: "observation" | "repair" | "failover" | "final" | "steer", items?: AgentPlanDraftItem[]) {
            flushAll();
            return enqueue({ type: "run.planning.plan_draft_reset", data: { reason, round, ...(items ? { items } : {}) } });
        },
        /** 刷出所有缓冲并等待已排队的事件落库。 */
        async flush() {
            flushAll();
            await queue;
        },
        /** 停止定时器（规划结束 / 异常时调用）。 */
        close() {
            cancelTimer();
            if (textTimer !== undefined) clearTimer(textTimer);
            textTimer = undefined;
        },
    };
}

/** 把 Skill 正文、系统提示词切成句子级片段，用于逐字匹配抹除。 */
export function redactionFragments(sources: string[]) {
    const fragments = new Set<string>();
    for (const source of sources) {
        for (const part of source.split(/[\n。；;！!？?]/u)) {
            const fragment = part.trim();
            if (fragment.length >= REDACTION_MIN_CHARS) fragments.add(fragment.slice(0, 200));
        }
    }
    return Array.from(fragments).sort((left, right) => right.length - left.length);
}

export function redact(text: string, fragments: string[]) {
    let output = text;
    for (const fragment of fragments) if (output.includes(fragment)) output = output.split(fragment).join("［内部说明已省略］");
    return output;
}
