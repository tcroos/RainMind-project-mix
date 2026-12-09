import type { CanvasAssistantSession } from "../types";
import type { CanvasAgentRunStage } from "./canvas-agent-progress";
import type { CreativeAgentRun } from "@/services/api/creative";

export type CanvasAssistantRunState = {
    runId?: string;
    assistantMessageId: string;
    paused: boolean;
    stage: CanvasAgentRunStage;
    run?: CreativeAgentRun;
    quoteAction?: "confirm" | "cancel";
    /** 视频确认卡上正在按新参数重新报价的任务 */
    requotingTaskId?: string;
    quoteActionError?: string;
    /** 确认时服务端报价已变化：保留确认前的合计，卡片显示新旧对比 */
    previousQuoteTotal?: number;
};

export type CanvasAssistantRunStates = Record<string, CanvasAssistantRunState>;

export function setCanvasAssistantRun(states: CanvasAssistantRunStates, sessionId: string, run: CanvasAssistantRunState) {
    return { ...states, [sessionId]: run };
}

export function patchCanvasAssistantRun(states: CanvasAssistantRunStates, sessionId: string, runId: string, patch: Partial<CanvasAssistantRunState>) {
    const current = states[sessionId];
    return current?.runId === runId ? { ...states, [sessionId]: { ...current, ...patch } } : states;
}

export function clearCanvasAssistantRun(states: CanvasAssistantRunStates, sessionId: string, identity: string) {
    const current = states[sessionId];
    if (!current || (current.runId !== identity && current.assistantMessageId !== identity)) return states;
    const next = { ...states };
    delete next[sessionId];
    return next;
}

export function findCanvasAssistantRunSession(sessions: CanvasAssistantSession[], runId: string, conversationId?: string) {
    return sessions.find((session) => session.messages.some((item) => item.runId === runId)) || (conversationId ? sessions.find((session) => session.conversationId === conversationId) : undefined);
}

export type RestorableCanvasRun = Pick<CreativeAgentRun, "id" | "conversationId" | "status">;

/**
 * 刷新后把仍在进行（含待确认报价）的 run 接回对话。
 * 旧逻辑在「找到了对话、但里面还没有助手消息」时（待确认阶段只有用户那句话）另起一个新会话，
 * 而当前激活的仍是原会话，于是报价卡挂在看不见的会话上——审查 N-c4「刷新后报价卡消失」。
 * 现在：找到对话就在原对话里续上——有带 runId 的助手消息就复用，否则在末尾补一条说明；
 * 当前激活会话为空/不存在/就是这条对话时切到它。
 */
export function restoreCanvasAssistantRunSession(
    sessions: CanvasAssistantSession[],
    activeSessionId: string | null,
    run: RestorableCanvasRun,
    makeId: () => string,
    createSession: () => CanvasAssistantSession,
): { sessions: CanvasAssistantSession[]; sessionId: string; assistantId: string; activeSessionId: string | null } {
    const text = run.status === "awaiting_confirmation" ? "上次的创作计划还在等你确认，核对后即可开始。" : "已恢复刷新前仍在执行的 Agent 任务。";
    const found = findCanvasAssistantRunSession(sessions, run.id, run.conversationId);
    const activeSession = sessions.find((session) => session.id === activeSessionId);
    if (!found) {
        const assistantId = makeId();
        const session: CanvasAssistantSession = { ...createSession(), conversationId: run.conversationId, title: "进行中的 Agent 任务", messages: [{ id: assistantId, runId: run.id, role: "assistant", text }] };
        const switchTo = !activeSession || activeSession.messages.length === 0;
        return { sessions: [session, ...sessions], sessionId: session.id, assistantId, activeSessionId: switchTo ? session.id : activeSessionId };
    }
    const existing = found.messages.find((item) => item.runId === run.id);
    const assistantId = existing?.id || makeId();
    const restored: CanvasAssistantSession = {
        ...found,
        conversationId: run.conversationId,
        messages: existing ? found.messages : [...found.messages, { id: assistantId, runId: run.id, role: "assistant", text }],
    };
    const switchTo = !activeSession || activeSession.id === found.id || activeSession.messages.length === 0;
    return { sessions: sessions.map((session) => (session.id === found.id ? restored : session)), sessionId: found.id, assistantId, activeSessionId: switchTo ? found.id : activeSessionId };
}
