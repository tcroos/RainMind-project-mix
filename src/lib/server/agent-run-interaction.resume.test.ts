import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentRun } from "./agent-run-store";

const state: { run: AgentRun | null; events: Array<{ type: string; data?: unknown }> } = { run: null, events: [] };

vi.mock("./agent-run-store", () => ({
    getAgentRun: vi.fn(async () => (state.run ? structuredClone(state.run) : null)),
    updateAgentRunInteraction: vi.fn(async (_id: string, mutate: (current: AgentRun) => { patch: Partial<AgentRun>; event?: { type: string; data?: unknown } } | null, allowed?: string[], executionId?: string) => {
        if (!state.run) return null;
        if (allowed && !allowed.includes(state.run.status)) return null;
        if (executionId && state.run.executionId !== executionId) return null;
        const result = mutate(structuredClone(state.run));
        if (!result) return null;
        state.run = { ...state.run, ...result.patch };
        if (result.event) state.events.push(result.event);
        return structuredClone(state.run);
    }),
}));

const { addAgentRunSteer, answerAgentRunQuestion, askAgentRunUser, onAgentRunSteer, validateQuestionOptions, watchAgentRunSteers } = await import("./agent-run-interaction");

function run(patch: Partial<AgentRun> = {}): AgentRun {
    return { id: "agent-1", userId: "u1", conversationId: "c1", surface: "canvas", status: "running", executionId: "exec-1", tasks: [], assetIds: [], referencedAssetIds: [], reviewed: false, ...patch } as unknown as AgentRun;
}

const askArgs = (options: string[] | null, question = "要几张？") => JSON.stringify({ questions: [{ question, options }] });

beforeEach(() => {
    state.run = run();
    state.events = [];
});

describe("ask_user 按工具调用 id 续等", () => {
    it("问题记下 toolCallId；同一个调用重启后接着等同一个问题，不重复提问", async () => {
        let answered = false;
        let sleeps = 0;
        const sleep = vi.fn(async () => {
            if ((sleeps += 1) > 20) throw new Error("waited too long");
            if (answered) return;
            answered = true;
            const pending = state.run!.questions![0]!;
            await answerAgentRunQuestion("agent-1", pending.id, [{ id: pending.questions[0]!.id, answer: "4 张" }], false);
        });
        const first = await askAgentRunUser("agent-1", "exec-1", askArgs(["1 张", "4 张"]), { toolCallId: "call-1", sleep, pollMs: 1 });
        expect(first.status).toBe("answered");
        expect(state.run!.questions).toHaveLength(1);
        expect(state.run!.questions![0]).toMatchObject({ toolCallId: "call-1" });

        // 模拟重启：同一 toolCallId 再调用一次（执行器换了 executionId）
        state.run = { ...state.run!, executionId: "exec-2" };
        const again = await askAgentRunUser("agent-1", "exec-2", askArgs(["1 张", "4 张"]), { toolCallId: "call-1", sleep, pollMs: 1 });
        expect(again.status).toBe("answered");
        expect(state.run!.questions).toHaveLength(1);
        expect(state.events.filter((event) => event.type === "run.planning.question" && (event.data as { status?: string }).status === "pending")).toHaveLength(1);
    });

    it("续等时问题已超时：直接按超时返回", async () => {
        state.run = run({ questions: [{ id: "q1", questions: [{ id: "a", question: "要几张？" }], askedAt: 1, expiresAt: 2, toolCallId: "call-9", timedOut: true }] as AgentRun["questions"] });
        const outcome = await askAgentRunUser("agent-1", "exec-1", askArgs(null), { toolCallId: "call-9", sleep: async () => Promise.reject(new Error("should not wait")) });
        expect(outcome.status).toBe("timeout");
    });

    it("续等时把提问之后的插话当作自由回答（没有提问时的基线时按时间判断）", async () => {
        state.run = run({
            questions: [{ id: "q1", questions: [{ id: "a", question: "什么风格？" }], askedAt: 100, expiresAt: Date.now() + 60_000, toolCallId: "call-2" }] as AgentRun["questions"],
            steers: [
                { id: "old", text: "之前的话", createdAt: 50 },
                { id: "new", text: "赛博朋克", createdAt: 200 },
            ] as AgentRun["steers"],
        });
        const outcome = await askAgentRunUser("agent-1", "exec-1", askArgs(null), { toolCallId: "call-2", sleep: async () => Promise.reject(new Error("should not wait")) });
        expect(outcome.status).toBe("answered");
        expect(outcome.content).toContain("赛博朋克");
        expect(outcome.content).not.toContain("之前的话");
    });
});

describe("ask_user 候选校验：先修复、再丢弃", () => {
    it("秒数序列、重复、过短的候选被识别", () => {
        const { questions, issues } = validateQuestionOptions([
            { id: "q1", question: "每镜多长？", options: ["1 秒", "2 秒", "3 秒"] },
            { id: "q2", question: "什么风格？", options: ["赛博朋克", "赛博 朋克", "水墨"] },
            { id: "q3", question: "要不要字幕？", options: ["要", "不要字幕", "只要标题字幕"] },
            { id: "q4", question: "画幅？", options: ["竖版 9:16", "横版 16:9"] },
        ]);
        expect(issues).toHaveLength(3);
        expect(questions[0]).not.toHaveProperty("options");
        expect(questions[1]!.options).toEqual(["赛博朋克", "水墨"]);
        expect(questions[2]!.options).toEqual(["不要字幕", "只要标题字幕"]);
        expect(questions[3]!.options).toEqual(["竖版 9:16", "横版 16:9"]);
    });

    it("分镜问题里任何纯数字候选都不合格；带说明的短候选保留", () => {
        const { questions, issues } = validateQuestionOptions([
            { id: "q1", question: "分镜怎么调整？", options: ["确认分镜", "5 秒", "整体再紧凑一些"] },
            { id: "q2", question: "选哪个？", options: ["A", "B"], choices: [{ label: "A", description: "暖色方案" }, { label: "B", description: "冷色方案" }] },
        ]);
        expect(questions[0]!.options).toEqual(["确认分镜", "整体再紧凑一些"]);
        expect(issues).toHaveLength(1);
        expect(questions[1]!.options).toEqual(["A", "B"]);
    });

    it("第一次不合格退回给模型修复，不发给用户；修复机会用完后直接去掉不合格候选再提问", async () => {
        const optionRepair = { used: false };
        const first = await askAgentRunUser("agent-1", "exec-1", askArgs(["1 秒", "2 秒", "3 秒"], "每镜多长？"), { optionRepair, sleep: async () => undefined });
        expect(first.status).toBe("invalid");
        expect(first.content).toContain("候选选项不合格");
        expect(state.run!.questions || []).toHaveLength(0);
        expect(optionRepair.used).toBe(true);

        let answered = false;
        let sleeps = 0;
        const sleep = async () => {
            if ((sleeps += 1) > 20) throw new Error("waited too long");
            if (answered) return;
            answered = true;
            const pending = state.run!.questions![0]!;
            await answerAgentRunQuestion("agent-1", pending.id, [{ id: pending.questions[0]!.id, answer: "每镜 3 秒" }], false);
        };
        const second = await askAgentRunUser("agent-1", "exec-1", askArgs(["1 秒", "2 秒", "3 秒"], "每镜多长？"), { optionRepair, sleep, pollMs: 1 });
        expect(second.status).toBe("answered");
        expect(state.run!.questions![0]!.questions[0]).not.toHaveProperty("options");
    });
});

describe("插话监听", () => {
    it("同进程插话立即通知；取消后不再通知", async () => {
        const onSteer = vi.fn();
        const stop = watchAgentRunSteers("agent-1", onSteer, { pollMs: 60_000, load: async () => ({ steers: [] }) });
        await addAgentRunSteer("agent-1", "改成竖版");
        expect(onSteer).toHaveBeenCalledTimes(1);
        stop();
        await addAgentRunSteer("agent-1", "再改");
        expect(onSteer).toHaveBeenCalledTimes(1);
    });

    it("轮询兜底：存储里有未读插话（例如落在别的进程）时触发", async () => {
        vi.useFakeTimers();
        try {
            let steers: AgentRun["steers"] = [];
            const onSteer = vi.fn();
            const stop = watchAgentRunSteers("agent-x", onSteer, { pollMs: 1_500, load: async () => ({ steers }) });
            await vi.advanceTimersByTimeAsync(0);
            expect(onSteer).not.toHaveBeenCalled();
            steers = [{ id: "s1", text: "x", createdAt: 1 }] as AgentRun["steers"];
            await vi.advanceTimersByTimeAsync(1_500);
            expect(onSteer).toHaveBeenCalled();
            stop();
        } finally {
            vi.useRealTimers();
        }
    });

    it("监听器抛错不影响插话落库", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const stop = onAgentRunSteer("agent-1", () => {
            throw new Error("boom");
        });
        expect((await addAgentRunSteer("agent-1", "x")).run).not.toBeNull();
        stop();
        warn.mockRestore();
    });
});
