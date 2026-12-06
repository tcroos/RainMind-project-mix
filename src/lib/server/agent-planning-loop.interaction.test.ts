import { describe, expect, it, vi } from "vitest";

import type { PlanningStepMessage, PlanningToolCall } from "@/lib/server/text-planning-runtime";
import type { AgentFunctionCallResult } from "./agent-function-call";
import { runAgentPlanningLoop, type PlanningLoopInput } from "./agent-planning-loop";

const finalTool = { name: "create_agent_plan", description: "计划", parameters: { type: "object" } };
const planArgs = JSON.stringify({ intent: "generation", deliverables: [{ title: "主视觉", type: "image" }] });
const base: PlanningStepMessage[] = [
    { role: "system", content: "系统提示" },
    { role: "user", content: '{"requirement":"做海报"}' },
];

function harness(script: PlanningToolCall[][], overrides: Partial<PlanningLoopInput> = {}) {
    const stepCalls: Array<{ messages: PlanningStepMessage[]; keyScope: string; tools: string[] }> = [];
    const refunds: string[] = [];
    let index = 0;
    const billing = (keyScope: string, args = ""): AgentFunctionCallResult => ({ arguments: args, pointsCost: 1, pointsRecordId: `points-${keyScope}`, protocol: "chat" });
    const input: PlanningLoopInput = {
        mode: "react",
        maxObservationRounds: 2,
        finalTool,
        messages: base,
        requestStep: vi.fn<PlanningLoopInput["requestStep"]>(async (messages, context) => {
            stepCalls.push({ messages: [...messages], keyScope: context.keyScope, tools: context.tools.map((tool) => tool.name) });
            const next = script[index++];
            if (!next) throw new Error("script exhausted");
            return { calls: next, billing: billing(context.keyScope, JSON.stringify(next)) };
        }),
        requestPlan: vi.fn<PlanningLoopInput["requestPlan"]>(async (_messages, context) => billing(context.keyScope, planArgs)),
        executeTool: vi.fn<PlanningLoopInput["executeTool"]>(async () => ({ ok: true, content: "{}", summary: "已读取" })),
        planObservation: vi.fn(async () => undefined),
        refund: vi.fn(async (call: AgentFunctionCallResult) => {
            refunds.push(call.pointsRecordId || "");
        }),
        ...overrides,
    };
    return { input, stepCalls, refunds };
}

const final = (id = "plan"): PlanningToolCall => ({ id, name: "create_agent_plan", arguments: planArgs });
const read = (id: string): PlanningToolCall => ({ id, name: "read_canvas", arguments: "{}" });
const ask = (id: string): PlanningToolCall => ({ id, name: "ask_user", arguments: JSON.stringify({ questions: [{ question: "要几张？", options: ["1 张", "4 张"] }] }) });

describe("规划循环：运行中插话", () => {
    it("下一轮开始前取走插话，作为用户消息回灌", async () => {
        const queue: string[][] = [["改成竖版"]];
        const drainSteers = vi.fn(async () => queue.shift() || []);
        const { input, stepCalls } = harness([[read("c1")], [final()]], { drainSteers });
        const result = await runAgentPlanningLoop(input);
        const second = stepCalls[1]!.messages;
        expect(second.some((message) => message.role === "user" && message.content.includes("改成竖版"))).toBe(true);
        expect(result.audit.steers).toBe(1);
    });

    it("计划提交前到达的插话让这版计划作废（退费）并重规划", async () => {
        const queue: string[][] = [["背景换成白色"]];
        const drainSteers = vi.fn(async () => queue.shift() || []);
        const { input, stepCalls, refunds } = harness([[final("p1")], [final("p2")]], { drainSteers });
        const result = await runAgentPlanningLoop(input);
        expect(stepCalls).toHaveLength(2);
        expect(refunds).toEqual(["points-agent-plan"]);
        expect(result.call.pointsRecordId).toBe("points-agent-plan-step-1");
        const second = stepCalls[1]!.messages;
        expect(second.some((message) => message.role === "tool" && message.toolCallId === "p1")).toBe(true);
        expect(second.at(-1)!.content).toContain("背景换成白色");
        expect(result.audit).toMatchObject({ steers: 1, steerReplans: 1 });
    });

    it("插话导致的重规划有上限，超过后直接采纳计划", async () => {
        const drainSteers = vi.fn(async () => ["再改一下"]);
        const { input, stepCalls } = harness([[final("p1")], [final("p2")], [final("p3")], [final("p4")]], { drainSteers });
        const result = await runAgentPlanningLoop(input);
        expect(result.audit.steerReplans).toBe(2);
        // 第 0 轮 + 两次重规划；第三版计划被采纳
        expect(result.call.pointsRecordId).toBe("points-agent-plan-step-2");
        expect(stepCalls.length).toBeLessThanOrEqual(3);
    });
});

describe("规划循环：反问 ask_user", () => {
    it("提供 askUser 时声明 ask_user 工具；回答作为工具结果回灌，且不占观察轮数", async () => {
        const askUser = vi.fn<NonNullable<PlanningLoopInput["askUser"]>>(async () => ({ status: "answered", content: JSON.stringify({ status: "answered", answers: [{ question: "要几张？", answer: "4 张" }] }), summary: "已回答：4 张" }));
        const { input, stepCalls } = harness([[ask("a1")], [final()]], { askUser });
        const result = await runAgentPlanningLoop(input);
        expect(stepCalls[0]!.tools).toContain("ask_user");
        expect(stepCalls[0]!.messages[0]!.content).toContain("ask_user");
        expect(askUser).toHaveBeenCalledWith(expect.objectContaining({ id: "a1", name: "ask_user" }));
        const second = stepCalls[1]!.messages;
        expect(second.at(-1)).toMatchObject({ role: "tool", toolCallId: "a1", toolName: "ask_user" });
        expect(String(second.at(-1)!.content)).toContain("4 张");
        expect(result.audit).toMatchObject({ observationRounds: 0, questions: 1 });
    });

    it("没有 askUser 时不声明 ask_user", async () => {
        const { input, stepCalls } = harness([[final()]]);
        await runAgentPlanningLoop(input);
        expect(stepCalls[0]!.tools).not.toContain("ask_user");
        expect(stepCalls[0]!.messages[0]!.content).not.toContain("ask_user");
    });

    it("等待回答时被中止：退回本循环已扣费轮次并抛出", async () => {
        const controller = new AbortController();
        const askUser = vi.fn<NonNullable<PlanningLoopInput["askUser"]>>(async () => {
            controller.abort();
            const error = new Error("Agent run aborted");
            error.name = "AbortError";
            throw error;
        });
        const { input, refunds } = harness([[ask("a1")], [final()]], { askUser, signal: controller.signal });
        await expect(runAgentPlanningLoop(input)).rejects.toThrow("aborted");
        expect(refunds).toEqual(["points-agent-plan"]);
    });
});
