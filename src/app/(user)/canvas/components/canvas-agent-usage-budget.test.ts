import { describe, expect, it, vi } from "vitest";
import { canvasAgentBudgetLabel, normalizeCanvasAgentBudget, readCanvasAgentDefaultBudget, resolveCanvasAgentRunBudget, writeCanvasAgentDefaultBudget } from "./canvas-agent-budget";
import { emptyCanvasAgentProcess, formatCanvasAgentUsage, reduceCanvasAgentProcess, type CanvasAgentProcess } from "./canvas-agent-process";
import { canvasAgentConfirmationStageText } from "./canvas-agent-run-client";

const reduce = (events: Array<{ id?: number; type: string; data?: unknown }>, start: CanvasAgentProcess = emptyCanvasAgentProcess()) => events.reduce((state, event) => reduceCanvasAgentProcess(state, event), start);

describe("Agent 用量归约", () => {
    it("运行中按 run.usage 更新「已花 / 预计」，终态带来合计", () => {
        const running = reduce([{ id: 1, type: "run.usage", data: { inputTokens: 1200, outputTokens: 300, textPoints: 1.5, taskPoints: 4, pendingTaskPoints: 8, spentPoints: 5.5, estimatedPoints: 13.5, budgetPoints: 50 } }]);
        expect(running.usage).toEqual({ inputTokens: 1200, outputTokens: 300, textPoints: 1.5, taskPoints: 4, pendingTaskPoints: 8, spentPoints: 5.5, estimatedPoints: 13.5, budgetPoints: 50 });
        expect(formatCanvasAgentUsage(running.usage)).toBe("输入 1.2k · 输出 300 tokens · 已花 5.5 / 预计 13.5 积分");

        const done = reduce([{ id: 2, type: "run.completed", data: { usage: { inputTokens: 1500, outputTokens: 420, estimatedTokens: true, textPoints: 2, taskPoints: 12, pendingTaskPoints: 0, spentPoints: 14 } } }], running);
        expect(done.usage).toMatchObject({ final: true, spentPoints: 14, estimatedTokens: true });
        expect(formatCanvasAgentUsage(done.usage)).toBe("约 输入 1.5k · 输出 420 tokens · 14 积分");
        // 同一事件重放不变
        expect(reduceCanvasAgentProcess(done, { id: 2, type: "run.completed", data: {} })).toBe(done);
    });

    it("取消 / 失败没带用量时沿用最后一次并标为合计；没有任何用量时不显示", () => {
        const running = reduce([{ id: 1, type: "run.usage", data: { inputTokens: 10, outputTokens: 2, textPoints: 0.5, spentPoints: 0.5 } }]);
        const cancelled = reduce([{ id: 2, type: "run.cancelled" }], running);
        expect(cancelled.usage).toMatchObject({ final: true, spentPoints: 0.5 });
        expect(reduce([{ id: 1, type: "run.cancelled" }]).usage).toBeUndefined();
        expect(formatCanvasAgentUsage(undefined)).toBe("");
        expect(formatCanvasAgentUsage({ inputTokens: 0, outputTokens: 0, textPoints: 0, taskPoints: 0, pendingTaskPoints: 0, spentPoints: 0, final: true })).toBe("0 积分");
        expect(formatCanvasAgentUsage({ inputTokens: 25_000, outputTokens: 9, textPoints: 1, taskPoints: 0, pendingTaskPoints: 0, spentPoints: 1 })).toBe("输入 25k · 输出 9 tokens · 已花 1 积分");
    });

    it("超预算确认结束规划阶段，确认后的计划带一条备注", () => {
        const planning = reduce([{ id: 1, type: "run.planning.thinking", data: { delta: "想一想" } }]);
        expect(planning.active).toBe(true);
        const waiting = reduce([{ id: 2, type: "run.budget_confirmation_required", data: { reply: "先做 4 张图" } }], planning);
        expect(waiting.active).toBe(false);
        expect(waiting.timeline?.some((item) => item.kind === "text" && item.text === "先做 4 张图")).toBe(true);
        const confirmed = reduce([{ id: 3, type: "canvas.ops", data: { ops: [], budgetConfirmed: true } }], waiting);
        expect(confirmed.timeline?.some((item) => item.kind === "note" && item.text.includes("超出本次预算"))).toBe(true);
    });

    it("等待确认的运行行文案：预算优先，其次删除、视频报价", () => {
        expect(canvasAgentConfirmationStageText({ budgetConfirmation: { digest: "d", estimatedPoints: 2, limitPoints: 1, spentPoints: 0 }, deleteConfirmation: { digest: "x", message: "", nodes: [] } })).toContain("预算");
        expect(canvasAgentConfirmationStageText({ deleteConfirmation: { digest: "x", message: "", nodes: [] } })).toContain("删除");
        expect(canvasAgentConfirmationStageText({})).toContain("视频");
    });
});

describe("本次预算", () => {
    it("对话设置优先于默认，null 表示本对话不限", () => {
        expect(resolveCanvasAgentRunBudget(30, 100)).toEqual({ budgetPoints: 30, budgetSource: "conversation" });
        expect(resolveCanvasAgentRunBudget(undefined, 100)).toEqual({ budgetPoints: 100, budgetSource: "default" });
        expect(resolveCanvasAgentRunBudget(null, 100)).toEqual({});
        expect(resolveCanvasAgentRunBudget(undefined, undefined)).toEqual({});
        expect(canvasAgentBudgetLabel(undefined, 50)).toBe("预算 50");
        expect(canvasAgentBudgetLabel(null, 50)).toBe("预算不限");
        expect(normalizeCanvasAgentBudget("12.345")).toBe(12.35);
        expect(normalizeCanvasAgentBudget(0)).toBeUndefined();
        expect(normalizeCanvasAgentBudget(5_000_000)).toBe(1_000_000);
    });

    it("默认预算按用户存在本机", () => {
        const store = new Map<string, string>();
        vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key) });
        writeCanvasAgentDefaultBudget(80, "u1");
        expect(readCanvasAgentDefaultBudget("u1")).toBe(80);
        expect(readCanvasAgentDefaultBudget("u2")).toBeUndefined();
        writeCanvasAgentDefaultBudget(undefined, "u1");
        expect(readCanvasAgentDefaultBudget("u1")).toBeUndefined();
        vi.unstubAllGlobals();
    });
});
