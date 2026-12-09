import { describe, expect, it, vi } from "vitest";
import { callTokenUsage, checkAgentRunBudget, createAgentRunUsageMeter, createTokenUsageScanner, estimateTokenCount, readTokenUsage, readTokenUsageFromRaw, summarizeAgentRunUsage } from "./agent-run-usage";

describe("token 用量解析", () => {
    it("读 chat / responses / gemini 三种 usage", () => {
        expect(readTokenUsage({ usage: { prompt_tokens: 120, completion_tokens: 30 } })).toEqual({ inputTokens: 120, outputTokens: 30 });
        expect(readTokenUsage({ type: "response.completed", response: { usage: { input_tokens: 50, output_tokens: 7 } } })).toEqual({ inputTokens: 50, outputTokens: 7 });
        expect(readTokenUsage({ usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, thoughtsTokenCount: 5 } })).toEqual({ inputTokens: 40, outputTokens: 15 });
        expect(readTokenUsage({ choices: [] })).toBeUndefined();
        expect(readTokenUsage(null)).toBeUndefined();
    });

    it("流式响应保留最后一次 usage，忽略非 JSON 行", () => {
        const raw = ["event: response.output_text.delta", 'data: {"type":"response.output_text.delta","delta":"hi"}', 'data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}', "data: not-json usage", 'data: {"type":"response.completed","response":{"usage":{"input_tokens":90,"output_tokens":12}}}', "data: [DONE]"].join("\n");
        expect(readTokenUsageFromRaw(raw)).toEqual({ inputTokens: 90, outputTokens: 12 });
        const scanner = createTokenUsageScanner();
        scanner.payload({ usage: { prompt_tokens: 3, completion_tokens: 4 } });
        expect(scanner.result()).toEqual({ inputTokens: 3, outputTokens: 4 });
    });

    it("上游没给时按字符估算并标记 estimated", () => {
        expect(estimateTokenCount("")).toBe(0);
        expect(estimateTokenCount("你好世界")).toBe(4);
        expect(estimateTokenCount("abcdefgh")).toBe(2);
        expect(callTokenUsage(undefined, [{ content: "画一只猫" }], "好的")).toEqual({ inputTokens: 4, outputTokens: 2, estimated: true });
        expect(callTokenUsage({ inputTokens: 9, outputTokens: 1 }, [], "")).toEqual({ inputTokens: 9, outputTokens: 1 });
    });
});

describe("用量累计与预算", () => {
    it("累计 token 与积分，估算的部分一直标记", () => {
        const meter = createAgentRunUsageMeter({ inputTokens: 10, outputTokens: 2, textPoints: 1 });
        meter.addTokens({ inputTokens: 5, outputTokens: 5, estimated: true });
        meter.addTokens(undefined);
        meter.addPoints(0.5);
        meter.addPoints(-3);
        meter.setEstimatedTaskPoints(20.004);
        expect(meter.snapshot()).toEqual({ inputTokens: 15, outputTokens: 7, textPoints: 1.5, estimatedTokens: true, estimatedTaskPoints: 20 });
    });

    it("已花 + 预计超出预算才拦，digest 绑定金额", () => {
        expect(checkAgentRunBudget({ id: "r" }, 5, 100)).toEqual({ exceeded: false });
        expect(checkAgentRunBudget({ id: "r", budget: { limitPoints: 30, source: "default" } }, 5, 25)).toEqual({ exceeded: false });
        const over = checkAgentRunBudget({ id: "r", budget: { limitPoints: 30, source: "conversation" } }, 5, 26);
        expect(over).toMatchObject({ exceeded: true, estimatedPoints: 31, limitPoints: 30, spentPoints: 5 });
        const other = checkAgentRunBudget({ id: "r", budget: { limitPoints: 30, source: "conversation" } }, 5, 40);
        expect(over.exceeded && other.exceeded && over.digest !== other.digest).toBe(true);
    });

    it("汇总生成任务积分：成功的计实扣，进行中的单列，失败的不计", async () => {
        const listTasks = vi.fn(async () => [
            { status: "success", payload: {}, estimatedPoints: 8 },
            { status: "running", payload: {}, estimatedPoints: 4 },
            { status: "failed", payload: {}, estimatedPoints: 99 },
        ]);
        const summary = await summarizeAgentRunUsage({ id: "r", userId: "u", usage: { inputTokens: 100, outputTokens: 20, textPoints: 2, estimatedTaskPoints: 12 }, budget: { limitPoints: 50, source: "default" } }, { listTasks: listTasks as never });
        expect(summary).toEqual({ inputTokens: 100, outputTokens: 20, textPoints: 2, taskPoints: 8, pendingTaskPoints: 4, spentPoints: 10, estimatedPoints: 14, budgetPoints: 50 });
        const failing = await summarizeAgentRunUsage({ id: "r", userId: "u" }, { listTasks: vi.fn(async () => Promise.reject(new Error("db"))) as never });
        expect(failing).toMatchObject({ spentPoints: 0, taskPoints: 0 });
    });
});
