import { describe, expect, it, vi } from "vitest";

import { TextPlanningRequestError, type PlanningStepMessage, type PlanningToolCall } from "@/lib/server/text-planning-runtime";
import type { AgentFunctionCallResult } from "./agent-function-call";
import { createNarrationGate, flattenPlanningTranscript, narrationText, runAgentPlanningLoop, type PlanningLoopInput } from "./agent-planning-loop";

const finalTool = { name: "create_agent_plan", description: "计划", parameters: { type: "object" } };
const planArgs = JSON.stringify({ intent: "generation", deliverables: [{ title: "主视觉", type: "image" }] });
const base: PlanningStepMessage[] = [
    { role: "system", content: "系统提示" },
    { role: "user", content: '{"requirement":"做海报"}' },
];

type StepScript = Array<PlanningToolCall[] | Error>;

function harness(script: StepScript, overrides: Partial<PlanningLoopInput> = {}) {
    const stepCalls: Array<{ messages: PlanningStepMessage[]; keyScope: string; forceTool?: string; tools: string[] }> = [];
    const planCalls: Array<{ messages: PlanningStepMessage[]; keyScope: string }> = [];
    const refunds: string[] = [];
    let index = 0;
    const billing = (keyScope: string, args = ""): AgentFunctionCallResult => ({ arguments: args, pointsCost: 1, pointsRecordId: `points-${keyScope}`, protocol: "chat" });
    const input: PlanningLoopInput = {
        mode: "react",
        maxObservationRounds: 2,
        finalTool,
        messages: base,
        requestStep: vi.fn<PlanningLoopInput["requestStep"]>(async (messages, context) => {
            stepCalls.push({ messages, keyScope: context.keyScope, forceTool: context.forceTool, tools: context.tools.map((tool) => tool.name) });
            const next = script[index++];
            if (!next) throw new Error("script exhausted");
            if (next instanceof Error) throw next;
            for (const call of next) if (call.name === finalTool.name) context.onToolArgumentsDelta(call.id, call.name, call.arguments);
            return { calls: next, billing: billing(context.keyScope, JSON.stringify(next)) };
        }),
        requestPlan: vi.fn<PlanningLoopInput["requestPlan"]>(async (messages, context) => {
            planCalls.push({ messages, keyScope: context.keyScope });
            context.onArgumentsDelta(planArgs);
            return billing(context.keyScope, planArgs);
        }),
        executeTool: vi.fn<PlanningLoopInput["executeTool"]>(async (call) => ({ ok: true, content: JSON.stringify({ nodes: [{ ref: "n2", content: `原文 of ${call.arguments}` }] }), summary: "已读取 1 个节点", readNodeIds: ["text-2"] })),
        planObservation: vi.fn(async () => undefined),
        refund: vi.fn(async (call: AgentFunctionCallResult) => {
            refunds.push(call.pointsRecordId || "");
        }),
        ...overrides,
    };
    return { input, stepCalls, planCalls, refunds };
}

const read = (id: string, nodeIds = ["n2"]): PlanningToolCall => ({ id, name: "read_nodes", arguments: JSON.stringify({ nodeIds }) });
const final = (id = "plan"): PlanningToolCall => ({ id, name: "create_agent_plan", arguments: planArgs });

describe("画布规划多轮 ReAct 循环", () => {
    it("观察结果作为 tool 消息回灌，直到 create_agent_plan；每轮独立计费键，观察轮采纳后保留扣费", async () => {
        const { input, stepCalls, refunds } = harness([[read("c1")], [final()]]);
        const result = await runAgentPlanningLoop(input);

        expect(stepCalls.map((call) => call.keyScope)).toEqual(["agent-plan", "agent-plan-step-1"]);
        const second = stepCalls[1]!.messages;
        expect(second.at(-2)).toEqual({ role: "assistant", content: "", toolCalls: [read("c1")] });
        expect(second.at(-1)).toMatchObject({ role: "tool", toolCallId: "c1", toolName: "read_nodes" });
        expect(String(second.at(-1)!.content)).toContain("原文 of");
        // 每轮都把 ReAct 说明放进系统消息，且原系统提示保留
        expect(second[0]!.content).toContain("read_canvas");
        expect(second[0]!.content).toContain("系统提示");
        expect(result.call).toMatchObject({ arguments: planArgs, pointsRecordId: "points-agent-plan-step-1" });
        expect(result.observationCharges.map((item) => item.pointsRecordId)).toEqual(["points-agent-plan"]);
        expect(result.audit).toMatchObject({ mode: "react", rounds: 2, observationRounds: 1, toolCalls: 1, pointsCost: 2 });
        expect(refunds).toEqual([]);
        expect(result.draftItems).toEqual([{ kind: "deliverable", index: 0, type: "image", title: "主视觉" }]);
        // 修复轮用的纯文本记录：工具消息转写成普通消息
        expect(result.transcript.some((message) => message.role === "user" && message.content.startsWith("工具 read_nodes 的结果"))).toBe(true);
    });

    it("观察轮数用完后强制只允许 create_agent_plan，总调用数不超过上限 + 1", async () => {
        const { input, stepCalls } = harness([[read("c1")], [read("c2")], [final()]]);
        const result = await runAgentPlanningLoop(input);
        expect(stepCalls).toHaveLength(3);
        expect(stepCalls[0]!.tools).toEqual(["read_canvas", "read_nodes", "view_images", "view_media", "create_agent_plan"]);
        expect(stepCalls[2]!.forceTool).toBe("create_agent_plan");
        expect(stepCalls[2]!.tools).toEqual(["read_canvas", "read_nodes", "view_images", "view_media", "create_agent_plan"]);
        expect(stepCalls[2]!.messages.some((message) => message.role === "user" && message.content.includes("只读观察次数已用完"))).toBe(true);
        expect(result.audit).toMatchObject({ forcedFinal: true, observationRounds: 2, rounds: 3 });
    });

    it("模型不能看图：不提供看图工具、首轮就去掉附图、说明里写明看不到画面，工具执行时 imagesSupported=false", async () => {
        const withImage: PlanningStepMessage[] = [base[0]!, { ...base[1]!, images: ["data:image/jpeg;base64,AAAA"] }];
        const { input, stepCalls } = harness([[read("c1")], [final()]], { messages: withImage, visionSupported: false });
        await runAgentPlanningLoop(input);
        expect(stepCalls[0]!.tools).toEqual(["read_canvas", "read_nodes", "create_agent_plan"]);
        expect(stepCalls.every((call) => call.messages.every((message) => !message.images?.length))).toBe(true);
        expect(stepCalls[0]!.messages[0]!.content).toContain("你当前看不到任何图片或视频画面");
        expect(stepCalls[0]!.messages[0]!.content).not.toContain("view_media");
        expect(vi.mocked(input.executeTool).mock.calls[0]![1]).toEqual({ imagesSupported: false });
    });

    it("看图工具返回的画面（含视频关键帧）随下一条用户消息附上，最多 8 张", async () => {
        const view: PlanningToolCall = { id: "v1", name: "view_media", arguments: JSON.stringify({ nodeIds: ["n1", "n2"] }) };
        const frames = Array.from({ length: 10 }, (_, index) => `data:image/jpeg;base64,F${index}`);
        const { input, stepCalls } = harness([[view], [final()]], { executeTool: vi.fn(async () => ({ ok: true, content: "{}", summary: "已查看", images: frames })) });
        await runAgentPlanningLoop(input);
        const attached = stepCalls[1]!.messages.at(-1)!;
        expect(attached.role).toBe("user");
        expect(attached.images).toHaveLength(8);
    });

    it("强制出计划后网关仍返回读取调用：该轮退费并改用单轮 JSON 规划拿计划", async () => {
        const { input, planCalls, refunds } = harness([[read("c1")], [read("c2")], [read("c3")]]);
        const result = await runAgentPlanningLoop(input);
        expect(refunds).toEqual(["points-agent-plan-step-2"]);
        expect(planCalls.map((call) => call.keyScope)).toEqual(["agent-plan-final"]);
        expect(planCalls[0]!.messages.every((message) => !message.images && !(message as PlanningStepMessage).toolCalls)).toBe(true);
        expect(result.call.pointsRecordId).toBe("points-agent-plan-final");
        expect(result.observationCharges).toHaveLength(2);
    });

    it("循环中途失败时退回本循环内所有已扣费的轮次", async () => {
        const { input, refunds } = harness([[read("c1")], new TextPlanningRequestError("上游 502", 502)]);
        await expect(runAgentPlanningLoop(input)).rejects.toThrow("上游 502");
        expect(refunds).toEqual(["points-agent-plan"]);
    });

    it("上游拒绝工具参数（400）时降级为单轮 JSON 规划并记录原因", async () => {
        const { input, planCalls, stepCalls } = harness([new TextPlanningRequestError("tools not supported", 400, false)]);
        const result = await runAgentPlanningLoop(input);
        expect(stepCalls).toHaveLength(1);
        expect(planCalls.map((call) => call.keyScope)).toEqual(["agent-plan-json"]);
        // 降级后的 JSON 请求不带 ReAct 工具说明
        expect(planCalls[0]!.messages[0]!.content).toBe("系统提示");
        expect(result.audit).toMatchObject({ mode: "single", degradedReason: expect.stringContaining("上游不支持多轮工具调用") });
    });

    it("中途才被拒绝工具消息时，把已有观察转写成纯文本并降级为单轮 JSON，观察轮扣费保留", async () => {
        const { input, planCalls, refunds } = harness([[read("c1")], new TextPlanningRequestError("role tool not supported", 422, false)]);
        const result = await runAgentPlanningLoop(input);
        expect(planCalls.map((call) => call.keyScope)).toEqual(["agent-plan-json-step-1"]);
        expect(planCalls[0]!.messages.some((message) => message.role === "user" && message.content.startsWith("工具 read_nodes 的结果"))).toBe(true);
        expect(planCalls[0]!.messages.every((message) => !(message as PlanningStepMessage).toolCalls && message.role !== "tool")).toBe(true);
        expect(refunds).toEqual([]);
        expect(result.observationCharges.map((item) => item.pointsRecordId)).toEqual(["points-agent-plan"]);
        expect(result.audit).toMatchObject({ mode: "single", degradedReason: expect.stringContaining("第 1 轮起降级") });
    });

    it("首轮带图被拒时先退回纯文本再试", async () => {
        const withImage = [base[0]!, { ...base[1]!, images: ["data:image/png;base64,AAA"] }];
        const { input, stepCalls } = harness([new TextPlanningRequestError("image rejected", 400, false), [final()]], { messages: withImage });
        const result = await runAgentPlanningLoop(input);
        expect(stepCalls.map((call) => call.keyScope)).toEqual(["agent-plan", "agent-plan-text-only"]);
        expect(stepCalls[0]!.messages[1]!.images).toHaveLength(1);
        expect(stepCalls[1]!.messages[1]!.images).toBeUndefined();
        expect(result.textOnly).toBe(true);
    });

    it("合并 B5：计划读了又要改、但没观察过的节点 → 该版计划退费、原文作为工具结果回灌后重规划", async () => {
        const planObservation = vi
            .fn<PlanningLoopInput["planObservation"]>()
            .mockResolvedValueOnce({ text: "n3「文案」；内容：原文", nodeIds: ["text-3"] })
            .mockResolvedValueOnce(undefined);
        const { input, stepCalls, refunds } = harness([[final("p1")], [final("p2")]], { planObservation });
        const result = await runAgentPlanningLoop(input);
        expect(refunds).toEqual(["points-agent-plan"]);
        expect(stepCalls[1]!.messages.at(-1)).toMatchObject({ role: "tool", toolCallId: "p1" });
        expect(String(stepCalls[1]!.messages.at(-1)!.content)).toContain("内容：原文");
        expect(planObservation.mock.calls[1]![1]).toEqual(new Set(["text-3"]));
        expect(result.audit.observationRounds).toBe(1);
        expect(result.observationCharges).toEqual([]);
    });

    it("单轮模式（custom 协议）沿用 JSON 规划，并用同一预算做 read_nodes 观察回灌", async () => {
        const planObservation = vi
            .fn<PlanningLoopInput["planObservation"]>()
            .mockResolvedValueOnce({ text: "n3 原文", nodeIds: ["text-3"] })
            .mockResolvedValueOnce(undefined);
        const { input, planCalls, stepCalls, refunds } = harness([], { mode: "single", degradedReason: "custom 协议没有原生工具消息，规划降级为单轮", planObservation });
        const result = await runAgentPlanningLoop(input);
        expect(stepCalls).toHaveLength(0);
        expect(planCalls.map((call) => call.keyScope)).toEqual(["agent-plan", "agent-plan-step-1"]);
        expect(String(planCalls[1]!.messages.at(-1)!.content)).toContain("n3 原文");
        expect(refunds).toEqual(["points-agent-plan"]);
        expect(result.audit).toMatchObject({ mode: "single", rounds: 2, degradedReason: expect.stringContaining("custom") });
    });

    it("工具执行异常只作为失败结果回灌，不中断规划", async () => {
        const { input, stepCalls } = harness([[read("c1")], [final()]], {
            executeTool: vi.fn(async () => {
                throw new Error("boom");
            }),
        });
        const sink = {
            setRound: vi.fn(),
            thinking: vi.fn(),
            toolCall: vi.fn(async () => undefined),
            toolResult: vi.fn(async () => undefined),
            planItem: vi.fn(async () => undefined),
            planDraftReset: vi.fn(async () => undefined),
            flush: vi.fn(async () => undefined),
            close: vi.fn(),
        };
        await runAgentPlanningLoop({ ...input, sink: sink as never });
        expect(String(stepCalls[1]!.messages.at(-1)!.content)).toContain("读取失败");
        expect(sink.toolResult).toHaveBeenCalledWith(expect.objectContaining({ id: "c1", ok: false, summary: "读取失败" }));
        expect(sink.planItem).toHaveBeenCalledWith(expect.objectContaining({ kind: "deliverable", title: "主视觉" }));
    });

    it("纯文本转写去掉图片与工具结构", () => {
        const flat = flattenPlanningTranscript([
            { role: "assistant", content: "", toolCalls: [read("c1")] },
            { role: "tool", toolCallId: "c1", toolName: "read_nodes", content: "{}" },
            { role: "user", content: "图片", images: ["data:x"] },
        ]);
        expect(flat).toEqual([
            { role: "assistant", content: `调用工具 read_nodes：${read("c1").arguments}` },
            { role: "user", content: "工具 read_nodes 的结果：{}" },
            { role: "user", content: "图片（图片已在之前的轮次中查看）" },
        ]);
    });
});

describe("边说边做：规划轮的正文流", () => {
    it("每轮工具调用前的正文以 t<round> 流给 sink，并作为 assistant 正文回灌进下一轮", async () => {
        const texts: Array<[string, string]> = [];
        const sink = { text: (id: string, delta: string) => texts.push([id, delta]), setRound: () => undefined, planItem: async () => undefined, planDraftReset: async () => undefined, toolCall: async () => undefined, toolResult: async () => undefined, flush: async () => undefined } as unknown as NonNullable<PlanningLoopInput["sink"]>;
        const script: Array<{ content: string; calls: PlanningToolCall[] }> = [
            { content: "我先看看画布上有什么。", calls: [read("c1")] },
            { content: "好，我来安排一张主视觉。", calls: [final()] },
        ];
        let index = 0;
        const seen: PlanningStepMessage[][] = [];
        const { input } = harness([], {
            sink,
            requestStep: async (messages, context) => {
                seen.push(messages);
                const next = script[index++]!;
                for (const char of next.content) context.onContentDelta(char);
                return { calls: next.calls, content: next.content, billing: { arguments: "", pointsCost: 1, pointsRecordId: `p${index}` } };
            },
        });
        await runAgentPlanningLoop(input);
        expect(texts.filter(([id]) => id === "t0").map(([, delta]) => delta).join("")).toBe("我先看看画布上有什么。");
        expect(texts.filter(([id]) => id === "t1").map(([, delta]) => delta).join("")).toBe("好，我来安排一张主视觉。");
        expect(seen[1]!.find((message) => message.role === "assistant")).toMatchObject({ content: "我先看看画布上有什么。", toolCalls: [read("c1")] });
        // 说明里要求先说再调工具，不再要求「不要输出自然语言」
        expect(seen[0]![0]!.content).toContain("先用一两句简短");
        expect(seen[0]![0]!.content).not.toContain("不要输出自然语言");
    });

    it("正文闸门：以 JSON / 代码围栏开头的正文（网关把计划塞进正文）整轮不展示", () => {
        const out: string[] = [];
        const json = createNarrationGate((delta) => out.push(delta));
        ["  ", "{", '"intent"', ":1}"].forEach(json);
        const fence = createNarrationGate((delta) => out.push(delta));
        ["`", "``json", "{}"].forEach(fence);
        expect(out).toEqual([]);
        const prose = createNarrationGate((delta) => out.push(delta));
        ["\n", "我先", "看看。"].forEach(prose);
        expect(out).toEqual(["我先", "看看。"]);
        expect(narrationText('{"a":1}')).toBe("");
        expect(narrationText(" 好的 ")).toBe("好的");
    });
});
