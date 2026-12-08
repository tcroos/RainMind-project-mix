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

const { addAgentRunSteer, agentRunInteractionContext, answerAgentRunQuestion, askAgentRunUser, drainAgentRunSteers, normalizeAskUserArguments, normalizeSteerText } = await import("./agent-run-interaction");

function run(patch: Partial<AgentRun> = {}): AgentRun {
    return { id: "agent-1", userId: "u1", conversationId: "c1", surface: "canvas", status: "running", executionId: "exec-1", tasks: [], assetIds: [], referencedAssetIds: [], reviewed: false, ...patch } as unknown as AgentRun;
}

const askArgs = JSON.stringify({ questions: [{ question: "要几张？", options: ["1 张", "4 张"] }, { question: "什么风格？", options: null }] });

beforeEach(() => {
    state.run = run();
    state.events = [];
});

describe("插话", () => {
    it("规划阶段接受插话；取走后标记已读并发 applied 事件", async () => {
        const added = await addAgentRunSteer("agent-1", "改成竖版");
        expect(added.run?.steers).toHaveLength(1);
        expect(state.events[0]).toMatchObject({ type: "run.planning.steer", data: { status: "queued", text: "改成竖版" } });
        expect(await drainAgentRunSteers("agent-1", "exec-1")).toEqual(["改成竖版"]);
        expect(state.run?.steers?.[0]?.appliedAt).toBeTypeOf("number");
        expect(state.events[1]).toMatchObject({ type: "run.planning.steer", data: { status: "applied" } });
        expect(await drainAgentRunSteers("agent-1", "exec-1")).toEqual([]);
    });

    it("已有任务（计划已定）或非画布 run 不接受插话", async () => {
        state.run = run({ tasks: [{ id: "t1" } as AgentRun["tasks"][number]] });
        expect((await addAgentRunSteer("agent-1", "x")).run).toBeNull();
        state.run = run({ surface: "chat" as AgentRun["surface"] });
        expect((await addAgentRunSteer("agent-1", "x")).run).toBeNull();
    });

    it("插话次数有上限；文本会裁剪", async () => {
        state.run = run({ steers: Array.from({ length: 10 }, (_, index) => ({ id: `s${index}`, text: "x", createdAt: 1 })) });
        expect(await addAgentRunSteer("agent-1", "再改")).toMatchObject({ run: null, rejected: "limit" });
        expect(normalizeSteerText("  a\r\nb  ")).toBe("a\nb");
        expect(normalizeSteerText("x".repeat(2000))).toHaveLength(1000);
        expect(normalizeSteerText(42)).toBe("");
    });
});

describe("反问 ask_user", () => {
    it("参数归一化：最多 3 题，选项少于 2 个时省略", () => {
        expect(normalizeAskUserArguments(askArgs)).toEqual([
            { id: "q1", question: "要几张？", options: ["1 张", "4 张"] },
            { id: "q2", question: "什么风格？" },
        ]);
        expect(normalizeAskUserArguments("{")).toBeTypeOf("string");
        expect(normalizeAskUserArguments(JSON.stringify({ questions: [{ question: " " }] }))).toBeTypeOf("string");
    });

    it("等待到用户回答，回答作为工具结果返回", async () => {
        let polls = 0;
        const outcome = await askAgentRunUser("agent-1", "exec-1", askArgs, {
            sleep: async () => {
                polls += 1;
                const question = state.run!.questions![0]!;
                await answerAgentRunQuestion("agent-1", question.id, [{ id: "q1", answer: "4 张" }, { id: "q9", answer: "忽略" }], false);
            },
        });
        expect(polls).toBe(1);
        expect(outcome.status).toBe("answered");
        expect(outcome.content).toContain("4 张");
        expect(outcome.content).not.toContain("忽略");
        expect(state.events.map((event) => (event.data as { status?: string }).status)).toEqual(["pending", "answered"]);
    });

    it("等待期间的插话视为自由回答，插话同时标为已读", async () => {
        const outcome = await askAgentRunUser("agent-1", "exec-1", askArgs, {
            sleep: async () => {
                await addAgentRunSteer("agent-1", "两张就行，偏插画");
            },
        });
        expect(outcome).toMatchObject({ status: "answered" });
        expect(outcome.content).toContain("两张就行");
        expect(state.run?.steers?.[0]?.appliedAt).toBeTypeOf("number");
        expect(await drainAgentRunSteers("agent-1", "exec-1")).toEqual([]);
    });

    it("跳过与超时都让模型自行假设", async () => {
        const skipped = await askAgentRunUser("agent-1", "exec-1", askArgs, {
            sleep: async () => {
                await answerAgentRunQuestion("agent-1", state.run!.questions![0]!.id, [], true);
            },
        });
        expect(skipped.status).toBe("skipped");

        let clock = 1_000;
        const timedOut = await askAgentRunUser("agent-1", "exec-1", askArgs, { timeoutMs: 5_000, now: () => clock, sleep: async () => void (clock += 6_000) });
        expect(timedOut.status).toBe("timeout");
        expect(state.run?.questions?.[1]?.timedOut).toBe(true);
        expect(state.events.at(-1)).toMatchObject({ data: { status: "timeout" } });
    });

    it("提问次数用完、参数无效时不等待", async () => {
        state.run = run({ questions: [1, 2].map((index) => ({ id: `ask-${index}`, questions: [{ id: "q1", question: "?" }], askedAt: 1, expiresAt: 2, answeredAt: 2 })) });
        const sleep = vi.fn(async () => undefined);
        expect((await askAgentRunUser("agent-1", "exec-1", askArgs, { sleep })).status).toBe("limit");
        expect((await askAgentRunUser("agent-1", "exec-1", "{", { sleep })).status).toBe("invalid");
        expect(sleep).not.toHaveBeenCalled();
    });

    it("被暂停（中止）时立即结束等待", async () => {
        const controller = new AbortController();
        await expect(askAgentRunUser("agent-1", "exec-1", askArgs, { signal: controller.signal, sleep: async () => controller.abort() })).rejects.toMatchObject({ name: "AbortError" });
    });

    it("重复回答 / 回答不存在的问题会被拒绝", async () => {
        state.run = run({ questions: [{ id: "ask-1", questions: [{ id: "q1", question: "?" }], askedAt: 1, expiresAt: 2, answeredAt: 2, answers: [{ id: "q1", answer: "a" }] }] });
        expect((await answerAgentRunQuestion("agent-1", "ask-1", [{ id: "q1", answer: "b" }], false)).error).toContain("已经回答");
        expect((await answerAgentRunQuestion("agent-1", "ask-x", [], true)).error).toBe("问题不存在");
    });
});

describe("重新规划时的交互上下文", () => {
    it("汇总此前全部插话与已回答的问题，并把未读插话标为已读", async () => {
        state.run = run({
            steers: [
                { id: "s1", text: "改成竖版", createdAt: 1, appliedAt: 2 },
                { id: "s2", text: "加上标题", createdAt: 3 },
            ],
            questions: [{ id: "ask-1", questions: [{ id: "q1", question: "要几张？" }], askedAt: 1, expiresAt: 9, answeredAt: 2, answers: [{ id: "q1", answer: "4 张" }] }],
        });
        const context = await agentRunInteractionContext("agent-1", "exec-1");
        expect(context).toContain("要几张？：4 张");
        expect(context).toContain("改成竖版");
        expect(context).toContain("加上标题");
        expect(state.run?.steers?.every((steer) => steer.appliedAt)).toBe(true);
    });

    it("没有交互时返回 undefined", async () => {
        expect(await agentRunInteractionContext("agent-1", "exec-1")).toBeUndefined();
    });
});

describe("结构化提问（模型现场生成候选）", () => {
    it("候选支持 { label, description, recommended }，按 label 去重、只保留一个推荐，去掉界面自带的「你来定」", () => {
        const questions = normalizeAskUserArguments(
            JSON.stringify({
                questions: [
                    {
                        question: "想做哪种视频？",
                        options: [
                            { label: "旅行 vlog", description: "记录周末去海边的一天", recommended: true },
                            { label: "产品短片", description: null, recommended: true },
                            { label: "旅行 vlog", description: "重复", recommended: null },
                            { label: "你来定", description: null, recommended: null },
                        ],
                        multiSelect: null,
                        stage: "direction",
                        shots: null,
                    },
                ],
            }),
        );
        expect(questions).toEqual([
            {
                id: "q1",
                question: "想做哪种视频？",
                options: ["旅行 vlog", "产品短片"],
                choices: [{ label: "旅行 vlog", description: "记录周末去海边的一天", recommended: true }, { label: "产品短片" }],
                stage: "direction",
            },
        ]);
    });

    it("旧的纯字符串候选保持旧形态；多选、分镜、非法阶段", () => {
        const questions = normalizeAskUserArguments(
            JSON.stringify({
                questions: [
                    { question: "要几张？", options: ["1 张", "4 张"], multiSelect: true, stage: "nope", shots: null },
                    { question: "分镜如下，可以改时长", options: null, multiSelect: null, stage: "storyboard", shots: [{ title: "开场", content: "清晨街角", shotSize: "全景", camera: "推", seconds: 4, dialogue: null }] },
                ],
            }),
        );
        expect(questions).toEqual([
            { id: "q1", question: "要几张？", options: ["1 张", "4 张"], multiSelect: true },
            { id: "q2", question: "分镜如下，可以改时长", stage: "storyboard", shots: [{ title: "开场", content: "清晨街角", shotSize: "全景", camera: "推", seconds: 4 }] },
        ]);
    });

    it("回答：你来定 / 剩下的你定 带 mode；分镜题交回编辑后的分镜；未知题目忽略", async () => {
        state.run = run({
            questions: [{ id: "ask-1", askedAt: 1, expiresAt: Date.now() + 60_000, questions: [{ id: "q1", question: "类型？", options: ["a", "b"] }, { id: "q2", question: "分镜", shots: [{ title: "开场", content: "街角", seconds: 4 }] }] }],
        });
        const result = await answerAgentRunQuestion(
            "agent-1",
            "ask-1",
            [
                { id: "q1", answer: "", mode: "delegate" },
                { id: "q2", answer: "", shots: [{ title: "开场", content: "街角", seconds: 6 }, { title: "结尾", content: "夕阳", seconds: 3 }] },
                { id: "q9", answer: "x" },
            ],
            false,
        );
        expect(result.error).toBeUndefined();
        expect(state.run?.questions?.[0]?.answers).toEqual([
            { id: "q1", answer: "你来定", mode: "delegate" },
            { id: "q2", answer: "确认分镜", shots: [{ title: "开场", content: "街角", seconds: 6 }, { title: "结尾", content: "夕阳", seconds: 3 }] },
        ]);
    });

    it("等到「剩下的你定」：工具结果告诉模型打开 autopilot、不再提问；分镜回答以编辑后的为准", async () => {
        const args = JSON.stringify({ questions: [{ question: "分镜如下", options: null, multiSelect: null, stage: "storyboard", shots: [{ title: "开场", content: "街角", shotSize: null, camera: null, seconds: 4, dialogue: null }] }] });
        let polls = 0;
        const outcome = await askAgentRunUser("agent-1", "exec-1", args, {
            pollMs: 1,
            maxPerRun: 4,
            sleep: async () => {
                polls += 1;
                if (polls === 1) {
                    const id = state.run!.questions![0]!.id;
                    await answerAgentRunQuestion("agent-1", id, [{ id: "q1", answer: "", mode: "autopilot", shots: [{ title: "开场", content: "街角", seconds: 8 }] }], false);
                }
            },
        });
        expect(outcome.status).toBe("answered");
        const content = JSON.parse(outcome.content);
        expect(content.answers[0]).toMatchObject({ answer: expect.stringContaining("剩下的你定"), shots: [{ title: "开场", content: "街角", seconds: 8 }], totalSeconds: 8 });
        expect(content.note).toContain("autopilot=true");
        expect(content.note).toContain("最终分镜");
        expect(outcome.summary).toContain("1 镜，8 秒");
    });

    it("视频工作流：确认上一阶段与下一阶段的问题合在一起时拆开，只发确认问题，其余退回给模型", async () => {
        const args = JSON.stringify({
            questions: [
                { question: "角色设定图满意吗？", options: [{ label: "满意，继续场景", description: null, recommended: true }, { label: "重画角色·小林", description: null, recommended: null }], multiSelect: null, stage: "characters", shots: null },
                { question: "主要场景是哪里？", options: [{ label: "海边", description: null, recommended: true }, { label: "城市屋顶", description: null, recommended: null }], multiSelect: null, stage: "scenes", shots: null },
            ],
        });
        let polls = 0;
        const outcome = await askAgentRunUser("agent-1", "exec-1", args, {
            pollMs: 1,
            maxPerRun: 4,
            videoGuided: true,
            confirmStage: "characters",
            sleep: async () => {
                polls += 1;
                if (polls === 1) await answerAgentRunQuestion("agent-1", state.run!.questions![0]!.id, [{ id: "q1", answer: "重画角色·小林" }], false);
            },
        });
        expect(state.run?.questions?.[0]?.questions).toEqual([expect.objectContaining({ id: "q1", question: "角色设定图满意吗？", stage: "characters" })]);
        expect(state.events[0]).toMatchObject({ type: "run.planning.question", data: { questions: [expect.objectContaining({ question: "角色设定图满意吗？" })] } });
        const content = JSON.parse(outcome.content);
        expect(content.deferredQuestions).toEqual(["主要场景是哪里？"]);
        expect(content.deferredNote).toContain("单独提问");
    });

    it("非视频工作流不拆分；没有确认问题时原样发出", async () => {
        const args = JSON.stringify({ questions: [{ question: "要几张？", options: ["1 张", "4 张"] }, { question: "什么风格？", options: null }] });
        let polls = 0;
        await askAgentRunUser("agent-1", "exec-1", args, {
            pollMs: 1,
            videoGuided: true,
            confirmStage: "characters",
            sleep: async () => {
                polls += 1;
                if (polls === 1) await answerAgentRunQuestion("agent-1", state.run!.questions![0]!.id, [], true);
            },
        });
        expect(state.run?.questions?.[0]?.questions).toHaveLength(2);
    });

    it("没拆开的合并问题（旧数据 / 识别漏网）：确认题选了重画又答了别的题，告诉模型只规划重画、其他回答已保存", async () => {
        const args = JSON.stringify({ questions: [{ question: "角色满意吗？", options: ["满意，继续", "重画小林"] }, { question: "主要场景？", options: ["海边", "屋顶"] }] });
        let polls = 0;
        const outcome = await askAgentRunUser("agent-1", "exec-1", args, {
            pollMs: 1,
            maxPerRun: 4,
            sleep: async () => {
                polls += 1;
                if (polls === 1) await answerAgentRunQuestion("agent-1", state.run!.questions![0]!.id, [{ id: "q1", answer: "重画小林" }, { id: "q2", answer: "海边" }], false);
            },
        });
        const content = JSON.parse(outcome.content);
        expect(content.note).toContain("只规划重画");
        expect(content.answers).toEqual([expect.objectContaining({ answer: "重画小林" }), expect.objectContaining({ answer: "海边" })]);
    });
});

