import { describe, expect, it, vi } from "vitest";

import type { PlanningStepMessage, PlanningToolCall } from "@/lib/server/text-planning-runtime";
import type { AgentFunctionCallResult } from "./agent-function-call";
import { runAgentPlanningLoop, unansweredToolCalls, type PlanningLoopCheckpoint, type PlanningLoopInput } from "./agent-planning-loop";
import type { PlanningEventSink } from "./agent-planning-events";

const finalTool = { name: "create_agent_plan", description: "计划", parameters: { type: "object" } };
const planArgs = JSON.stringify({ reply: "好的，我来做一张主视觉。", intent: "generation", deliverables: [{ title: "主视觉", type: "image" }] });
const base: PlanningStepMessage[] = [
    { role: "system", content: "系统提示" },
    { role: "user", content: '{"requirement":"做海报"}' },
];

const billing = (keyScope: string, args = ""): AgentFunctionCallResult => ({ arguments: args, pointsCost: 1, pointsRecordId: `points-${keyScope}`, protocol: "chat" });
const final = (id = "plan"): PlanningToolCall => ({ id, name: "create_agent_plan", arguments: planArgs });
const read = (id: string): PlanningToolCall => ({ id, name: "read_canvas", arguments: "{}" });
const ask = (id: string): PlanningToolCall => ({ id, name: "ask_user", arguments: JSON.stringify({ questions: [{ question: "要几张？", options: ["1 张", "4 张"] }] }) });

function fakeSink() {
    const texts: Array<{ id: string; delta: string }> = [];
    const resets: string[] = [];
    const sink = {
        setRound: vi.fn(),
        thinking: vi.fn(),
        text: vi.fn((id: string, delta: string) => texts.push({ id, delta })),
        event: vi.fn(async () => undefined),
        toolCall: vi.fn(async () => undefined),
        toolResult: vi.fn(async () => undefined),
        planItem: vi.fn(async () => undefined),
        planDraftReset: vi.fn(async (reason: string) => {
            resets.push(reason);
        }),
        flush: vi.fn(async () => undefined),
    };
    return { sink: sink as unknown as PlanningEventSink, texts, resets };
}

type Step = PlanningToolCall[] | ((messages: PlanningStepMessage[], context: Parameters<PlanningLoopInput["requestStep"]>[1]) => Promise<{ calls: PlanningToolCall[]; billing: AgentFunctionCallResult }>);

function harness(script: Step[], overrides: Partial<PlanningLoopInput> = {}) {
    const stepCalls: Array<{ messages: PlanningStepMessage[]; keyScope: string }> = [];
    const refunds: string[] = [];
    const checkpoints: PlanningLoopCheckpoint[] = [];
    let index = 0;
    const input: PlanningLoopInput = {
        mode: "react",
        maxObservationRounds: 2,
        finalTool,
        messages: base,
        requestStep: vi.fn<PlanningLoopInput["requestStep"]>(async (messages, context) => {
            stepCalls.push({ messages: [...messages], keyScope: context.keyScope });
            const next = script[index++];
            if (!next) throw new Error("script exhausted");
            if (typeof next === "function") return next(messages, context);
            for (const call of next) if (call.name === finalTool.name) context.onToolArgumentsDelta(call.id, call.name, call.arguments);
            return { calls: next, billing: billing(context.keyScope, JSON.stringify(next)) };
        }),
        requestPlan: vi.fn<PlanningLoopInput["requestPlan"]>(async (_messages, context) => billing(context.keyScope, planArgs)),
        executeTool: vi.fn<PlanningLoopInput["executeTool"]>(async () => ({ ok: true, content: '{"nodes":[]}', summary: "已读取画布" })),
        planObservation: vi.fn(async () => undefined),
        refund: vi.fn(async (call: AgentFunctionCallResult) => {
            refunds.push(call.pointsRecordId || "");
        }),
        onCheckpoint: (checkpoint) => {
            checkpoints.push(structuredClone(checkpoint));
        },
        ...overrides,
    };
    return { input, stepCalls, refunds, checkpoints };
}

describe("规划检查点", () => {
    it("工具执行前后各存一次：执行前的检查点带着还没结果的调用", async () => {
        const { input, checkpoints } = harness([[read("c1")], [final()]]);
        await runAgentPlanningLoop(input);
        expect(checkpoints.map((item) => item.round)).toEqual([0, 1]);
        expect(unansweredToolCalls([...base, ...checkpoints[0]!.appended]).map((call) => call.id)).toEqual(["c1"]);
        expect(unansweredToolCalls([...base, ...checkpoints[1]!.appended])).toEqual([]);
        expect(checkpoints[1]).toMatchObject({ observationRounds: 1, toolCalls: 1, resumes: 0, textOnly: false });
    });

    it("检查点不存图片：view_images 的图片换成文字说明", async () => {
        const executeTool = vi.fn<PlanningLoopInput["executeTool"]>(async () => ({ ok: true, content: "{}", summary: "已查看", images: ["data:image/png;base64,AAAA"] }));
        const { input, checkpoints } = harness([[{ id: "v1", name: "view_images", arguments: "{}" }], [final()]], { executeTool });
        await runAgentPlanningLoop(input);
        const last = checkpoints.at(-1)!;
        expect(JSON.stringify(last)).not.toContain("base64");
    });

    it("续跑：等待中的 ask_user 不重新调用模型，用同一个 toolCallId 接着等，之后的计费键带 -r1", async () => {
        const askUser = vi.fn<NonNullable<PlanningLoopInput["askUser"]>>(async () => ({ status: "answered", content: '{"status":"answered"}', summary: "已回答：4 张" }));
        const resume: PlanningLoopCheckpoint = {
            round: 1,
            appended: [
                { role: "assistant", content: "", toolCalls: [read("c1")] },
                { role: "tool", toolCallId: "c1", toolName: "read_canvas", content: "{}" },
                { role: "assistant", content: "我先问一下数量。", toolCalls: [ask("q1")] },
            ],
            observationRounds: 1,
            toolCalls: 2,
            observedNodeIds: ["text-1"],
            textOnly: false,
            resumes: 0,
        };
        const { input, stepCalls, checkpoints } = harness([[final()]], { askUser, resume });
        const result = await runAgentPlanningLoop(input);
        expect(askUser).toHaveBeenCalledTimes(1);
        expect(askUser.mock.calls[0]![0]).toMatchObject({ id: "q1", name: "ask_user" });
        // 只调用了一次模型（出计划），轮次从 2 开始，计费键带续跑后缀
        expect(stepCalls.map((call) => call.keyScope)).toEqual(["agent-plan-step-2-r1"]);
        const sent = stepCalls[0]!.messages;
        expect(sent.some((message) => message.role === "tool" && message.toolCallId === "q1")).toBe(true);
        expect(sent.some((message) => message.role === "tool" && message.toolCallId === "c1")).toBe(true);
        expect(result.audit).toMatchObject({ observationRounds: 1, toolCalls: 3 });
        expect(checkpoints[0]).toMatchObject({ round: 2, resumes: 1 });
    });

    it("续跑：中断前没跑完的只读调用先补执行", async () => {
        const resume: PlanningLoopCheckpoint = { round: 0, appended: [{ role: "assistant", content: "", toolCalls: [read("c1")] }], observationRounds: 1, toolCalls: 0, observedNodeIds: [], textOnly: false, resumes: 1 };
        const { input, stepCalls } = harness([[final()]], { resume });
        await runAgentPlanningLoop(input);
        expect(input.executeTool).toHaveBeenCalledTimes(1);
        expect(stepCalls.map((call) => call.keyScope)).toEqual(["agent-plan-step-1-r2"]);
    });

    it("single 模式忽略检查点", async () => {
        const resume: PlanningLoopCheckpoint = { round: 3, appended: [], observationRounds: 2, toolCalls: 4, observedNodeIds: [], textOnly: false, resumes: 0 };
        const { input } = harness([], { mode: "single", resume });
        const result = await runAgentPlanningLoop(input);
        expect(vi.mocked(input.requestPlan).mock.calls[0]![1].keyScope).toBe("agent-plan");
        expect(result.audit.observationRounds).toBe(0);
    });
});

describe("插话打断进行中的规划调用", () => {
    /** 一个会一直挂着、直到被中止的模型调用：开始返回时交回计费，并说了半句话。 */
    const hanging = (spoken: string) => async (_messages: PlanningStepMessage[], context: Parameters<PlanningLoopInput["requestStep"]>[1]) => {
        context.onCharged?.(billing(context.keyScope));
        context.onContentDelta(spoken);
        return await new Promise<never>((_resolve, reject) => {
            context.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
    };

    it("立即中止本轮、退费、半句话收尾，并带着插话重新规划", async () => {
        let fire: (() => void) | undefined;
        const watchSteers = vi.fn((onSteer: () => void) => {
            fire = onSteer;
            return () => {
                fire = undefined;
            };
        });
        const queue: string[][] = [["改成竖版"]];
        const drainSteers = vi.fn(async () => queue.shift() || []);
        const { sink, texts } = fakeSink();
        const { input, stepCalls, refunds } = harness(
            [
                async (messages, context) => {
                    const pending = hanging("我先看看画布")(messages, context);
                    setTimeout(() => fire?.(), 5);
                    return pending;
                },
                [final()],
            ],
            { watchSteers, drainSteers, sink },
        );
        const result = await runAgentPlanningLoop(input);
        expect(refunds).toEqual(["points-agent-plan"]);
        expect(texts.filter((item) => item.id === "t0").map((item) => item.delta).join("")).toBe("我先看看画布…");
        const replan = stepCalls[1]!.messages;
        expect(replan.some((message) => message.role === "assistant" && message.content === "我先看看画布")).toBe(true);
        expect(replan.some((message) => message.role === "user" && message.content.includes("被打断") && message.content.includes("改成竖版"))).toBe(true);
        expect(result.audit).toMatchObject({ steers: 1, steerReplans: 1 });
        // 重规划换下一轮的计费键，不与被退费的那次共用
        expect(stepCalls.map((call) => call.keyScope)).toEqual(["agent-plan", "agent-plan-step-1"]);
        expect(result.call.pointsRecordId).toBe("points-agent-plan-step-1");
        expect(watchSteers).toHaveBeenCalled();
    });

    it("重规划次数用完后不再监听插话", async () => {
        const watchSteers = vi.fn(() => () => undefined);
        const resume: PlanningLoopCheckpoint = { round: 1, appended: [], observationRounds: 0, toolCalls: 0, observedNodeIds: [], textOnly: false, resumes: 0, steerReplans: 2 };
        const { input } = harness([[final()]], { watchSteers, drainSteers: async () => [], resume });
        await runAgentPlanningLoop(input);
        expect(watchSteers).not.toHaveBeenCalled();
    });

    it("run 本身被中止时照常抛出，不当作插话", async () => {
        const controller = new AbortController();
        let fire: (() => void) | undefined;
        const watchSteers = (onSteer: () => void) => {
            fire = onSteer;
            return () => undefined;
        };
        const { input, refunds } = harness(
            [
                async (_messages, context) => {
                    context.onCharged?.(billing(context.keyScope));
                    setTimeout(() => {
                        controller.abort();
                        fire?.();
                    }, 5);
                    return await new Promise<never>((_resolve, reject) => context.signal?.addEventListener("abort", () => reject(new Error("run aborted")), { once: true }));
                },
            ],
            { watchSteers, drainSteers: async () => ["x"], signal: controller.signal },
        );
        await expect(runAgentPlanningLoop(input)).rejects.toThrow("run aborted");
        expect(refunds).toEqual([]);
    });
});

describe("计划 reply 流式输出", () => {
    it("reply 字段以 reply-<轮次> 推给用户；被观察作废时发 plan_draft_reset", async () => {
        const { sink, texts, resets } = fakeSink();
        let first = true;
        const planObservation = vi.fn(async () => {
            if (!first) return undefined;
            first = false;
            return { text: "原文", nodeIds: ["n1"] };
        });
        const { input } = harness([[final("p1")], [final("p2")]], { sink, planObservation });
        await runAgentPlanningLoop(input);
        expect(texts.filter((item) => item.id === "reply-0").map((item) => item.delta).join("")).toBe("好的，我来做一张主视觉。");
        expect(texts.filter((item) => item.id === "reply-1").map((item) => item.delta).join("")).toBe("好的，我来做一张主视觉。");
        expect(resets).toContain("observation");
    });

    it("只有 reply 还没有草稿条目时被插话打断，也会发 plan_draft_reset(steer)", async () => {
        let fire: (() => void) | undefined;
        const watchSteers = (onSteer: () => void) => {
            fire = onSteer;
            return () => undefined;
        };
        const queue: string[][] = [["换个颜色"]];
        const { sink, resets } = fakeSink();
        const { input } = harness(
            [
                async (_messages, context) => {
                    context.onToolArgumentsDelta("p1", finalTool.name, '{"reply":"好的，我');
                    setTimeout(() => fire?.(), 5);
                    return await new Promise<never>((_resolve, reject) => context.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
                },
                [final()],
            ],
            { sink, watchSteers, drainSteers: async () => queue.shift() || [] },
        );
        await runAgentPlanningLoop(input);
        expect(resets).toContain("steer");
    });
});
