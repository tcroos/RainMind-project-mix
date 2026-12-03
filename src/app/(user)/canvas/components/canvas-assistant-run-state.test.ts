import { describe, expect, it } from "vitest";

import type { CanvasAssistantSession } from "../types";
import { clearCanvasAssistantRun, findCanvasAssistantRunSession, patchCanvasAssistantRun, restoreCanvasAssistantRunSession, setCanvasAssistantRun } from "./canvas-assistant-run-state";

const planning = { key: "planning" as const, text: "正在规划" };

describe("Canvas assistant run state", () => {
    it("keeps independent runs bound to their own local sessions", () => {
        const first = setCanvasAssistantRun({}, "session-one", { runId: "run-one", assistantMessageId: "message-one", paused: false, stage: planning });
        const second = setCanvasAssistantRun(first, "session-two", { runId: "run-two", assistantMessageId: "message-two", paused: true, stage: { key: "paused", text: "已暂停" } });

        expect(second["session-one"]?.runId).toBe("run-one");
        expect(second["session-two"]?.runId).toBe("run-two");
        expect(patchCanvasAssistantRun(second, "session-one", "run-one", { paused: true })["session-one"]?.paused).toBe(true);
        expect(clearCanvasAssistantRun(second, "session-one", "run-one")).toEqual({ "session-two": second["session-two"] });
    });

    it("does not let a late watcher clear a newer run in the same session", () => {
        const current = setCanvasAssistantRun({}, "session", { runId: "new-run", assistantMessageId: "new-message", paused: false, stage: planning });
        expect(clearCanvasAssistantRun(current, "session", "old-run")).toBe(current);
        expect(patchCanvasAssistantRun(current, "session", "old-run", { paused: true })).toBe(current);
    });

    it("restores a run only through its persisted stable id", () => {
        const sessions = [
            { ...session("one", [{ id: "message-one", runId: "run-one", role: "assistant", text: "结果" }]), conversationId: "conversation-one" },
            { ...session("two", [{ id: "message-two", role: "assistant", text: "相同提示词" }]), conversationId: "conversation-two" },
        ];
        expect(findCanvasAssistantRunSession(sessions, "run-one")?.id).toBe("one");
        expect(findCanvasAssistantRunSession(sessions, "missing", "conversation-two")?.id).toBe("two");
        expect(findCanvasAssistantRunSession(sessions, "missing")).toBeUndefined();
    });
});

function session(id: string, messages: CanvasAssistantSession["messages"]): CanvasAssistantSession {
    return { id, title: id, messages, createdAt: "2026-08-11T00:00:00.000Z", updatedAt: "2026-08-11T00:00:00.000Z" };
}

describe("restoreCanvasAssistantRunSession (N-c4 刷新后报价卡消失)", () => {
    const mkSession = (id: string, messages: CanvasAssistantSession["messages"], conversationId?: string): CanvasAssistantSession => ({ id, title: id, conversationId, messages, createdAt: "", updatedAt: "" });
    let counter = 0;
    const makeId = () => `id-${++counter}`;
    const makeSession = () => mkSession(`new-${++counter}`, []);

    it("continues in the same (active) conversation when only the user message was persisted", () => {
        const sessions = [mkSession("chat", [{ id: "u1", role: "user", text: "生成2张图再做一个视频" }], "conv-1")];
        const restored = restoreCanvasAssistantRunSession(sessions, "chat", { id: "run-1", conversationId: "conv-1", status: "awaiting_confirmation" }, makeId, makeSession);
        expect(restored.sessions).toHaveLength(1);
        expect(restored.sessionId).toBe("chat");
        expect(restored.activeSessionId).toBe("chat");
        const appended = restored.sessions[0].messages.at(-1);
        expect(appended).toMatchObject({ id: restored.assistantId, runId: "run-1", role: "assistant" });
        expect(appended?.text).toContain("等你确认");
    });

    it("reuses the assistant message already bound to the run and never rebinds an older answer", () => {
        const messages: CanvasAssistantSession["messages"] = [
            { id: "old", role: "assistant", text: "上一轮的回答" },
            { id: "u2", role: "user", text: "新需求" },
            { id: "a2", runId: "run-2", role: "assistant", text: "进行中" },
        ];
        const restored = restoreCanvasAssistantRunSession([mkSession("chat", messages, "conv-1")], "chat", { id: "run-2", conversationId: "conv-1", status: "running" }, makeId, makeSession);
        expect(restored.assistantId).toBe("a2");
        expect(restored.sessions[0].messages).toHaveLength(3);

        const noBinding = restoreCanvasAssistantRunSession([mkSession("chat", messages.slice(0, 2), "conv-1")], "chat", { id: "run-3", conversationId: "conv-1", status: "running" }, makeId, makeSession);
        expect(noBinding.assistantId).not.toBe("old");
        expect(noBinding.sessions[0].messages.find((item) => item.id === "old")?.runId).toBeUndefined();
    });

    it("creates a session for an unknown conversation and switches to it only when the active one is empty", () => {
        const empty = restoreCanvasAssistantRunSession([mkSession("blank", [])], "blank", { id: "run-4", conversationId: "conv-x", status: "awaiting_confirmation" }, makeId, makeSession);
        expect(empty.sessions).toHaveLength(2);
        expect(empty.activeSessionId).toBe(empty.sessionId);

        const busy = restoreCanvasAssistantRunSession([mkSession("other", [{ id: "u", role: "user", text: "别的对话" }], "conv-y")], "other", { id: "run-5", conversationId: "conv-x", status: "running" }, makeId, makeSession);
        expect(busy.activeSessionId).toBe("other");
    });
});
