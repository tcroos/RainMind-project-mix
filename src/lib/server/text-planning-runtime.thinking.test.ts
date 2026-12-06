import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SystemChannelAdvancedConfig, SystemModelChannel } from "@/lib/auth/store";
import { normalizeThinkingConfig } from "@/lib/auth/store-normalizers-channel";
import { fetchInternalApi } from "@/lib/server/internal-origin";
import { requestPlanningStep, requestStructuredText, resetTextPlanningRuntime, resolvePlanningThinking, type PlanningStepMessage, type TextPlanningCandidate } from "./text-planning-runtime";

vi.mock("@/lib/server/internal-origin", () => ({ fetchInternalApi: vi.fn() }));
vi.mock("@/lib/server/channel-runtime-health", () => ({ recordChannelRuntimeFailure: vi.fn(), recordChannelRuntimeSuccess: vi.fn() }));

const mockedFetch = vi.mocked(fetchInternalApi);
const tool = { name: "make_plan", description: "创建计划", parameters: { type: "object", properties: { result: { type: "string" } } } };
const readTool = { name: "read_nodes", description: "读节点", parameters: { type: "object", properties: { nodeIds: { type: "array", items: { type: "string" } } } } };

describe("规划思考按模型开关", () => {
    beforeEach(() => {
        resetTextPlanningRuntime();
        mockedFetch.mockReset();
    });

    it("默认不下发任何推理字段（保持现状）", async () => {
        mockedFetch.mockResolvedValue(Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: '{"result":"ok"}' }] }] }));
        await requestStructuredText(input(candidate({ createPath: "/responses" })));
        expect(requestBody()).not.toHaveProperty("reasoning");
        mockedFetch.mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: '{"result":"ok"}' }] } }] }));
        await requestStructuredText(input(candidate({ apiFormat: "gemini", createPath: "/models/:model:generateContent" })));
        expect(requestBody().generationConfig).toEqual({ responseMimeType: "application/json" });
    });

    it("Responses 开启后下发 reasoning.summary=auto 与 effort，推理摘要进思考回调", async () => {
        mockedFetch.mockResolvedValue(
            Response.json({ output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "先看画布" }] }, { type: "message", content: [{ type: "output_text", text: '{"result":"ok"}' }] }] }),
        );
        const reasoning: string[] = [];
        const result = await requestStructuredText({ ...input(candidate({ createPath: "/responses", thinking: { enabled: true, effort: "low" } })), onReasoningDelta: (delta) => reasoning.push(delta) });
        expect(result.arguments).toBe('{"result":"ok"}');
        expect(requestBody().reasoning).toEqual({ summary: "auto", effort: "low" });
        expect(reasoning.join("")).toContain("先看画布");
    });

    it("模型级配置优先于渠道级：渠道开、模型关时不请求也不展示", async () => {
        const configured = candidate({ createPath: "/responses", thinking: { enabled: true }, modelConfigs: { "model-one": { capability: "text", thinking: { enabled: false } } } });
        expect(resolvePlanningThinking(configured)).toEqual({ enabled: false });
        mockedFetch.mockResolvedValue(Response.json({ choices: [{ message: { reasoning_content: "不该出现", content: '{"result":"ok"}' } }] }));
        const reasoning: string[] = [];
        await requestStructuredText({ ...input(candidate({ thinking: { enabled: false } })), onReasoningDelta: (delta) => reasoning.push(delta) });
        expect(reasoning).toEqual([]);
        expect(requestBody()).not.toHaveProperty("reasoning_effort");
    });

    it("Gemini 开启后 generationConfig 合并 thinkingConfig（includeThoughts + thinkingBudget），保留 JSON 输出", async () => {
        mockedFetch.mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: "想一想", thought: true }, { text: '{"result":"g"}' }] } }] }));
        const reasoning: string[] = [];
        const result = await requestStructuredText({
            ...input(candidate({ apiFormat: "gemini", createPath: "/models/:model:generateContent", thinking: { enabled: true, budgetTokens: 2048 } })),
            onReasoningDelta: (delta) => reasoning.push(delta),
        });
        expect(result.arguments).toBe('{"result":"g"}');
        expect(requestBody().generationConfig).toEqual({ responseMimeType: "application/json", thinkingConfig: { includeThoughts: true, thinkingBudget: 2048 } });
        expect(reasoning).toEqual(["想一想"]);
    });

    it("Chat 只在配置了 effort 时下发 reasoning_effort", async () => {
        mockedFetch.mockImplementation(async () => Response.json({ choices: [{ message: { content: '{"result":"ok"}' } }] }));
        await requestStructuredText(input(candidate({ thinking: { enabled: true } })));
        expect(requestBody()).not.toHaveProperty("reasoning_effort");
        await requestStructuredText(input(candidate({ thinking: { enabled: true, effort: "high" } })));
        expect(requestBody().reasoning_effort).toBe("high");
    });

    it("多轮工具规划：Gemini 带 thinkingConfig，并把 functionCall 的 thoughtSignature 原样带回下一轮", async () => {
        const gemini = candidate({ apiFormat: "gemini", createPath: "/models/:model:generateContent", thinking: { enabled: true } });
        mockedFetch.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: "先读节点", thought: true }, { functionCall: { name: "read_nodes", args: { nodeIds: ["n1"] } }, thoughtSignature: "sig-1" }] } }] }));
        const first = await requestPlanningStep(stepInput(gemini, [{ role: "user", content: "改 n1" }]));
        expect(first.calls).toEqual([{ id: "call-1", name: "read_nodes", arguments: '{"nodeIds":["n1"]}', signature: "sig-1" }]);
        expect(requestBody().generationConfig).toEqual({ thinkingConfig: { includeThoughts: true } });

        mockedFetch.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ functionCall: { name: "make_plan", args: { result: "ok" } } }] } }] }));
        await requestPlanningStep(stepInput(gemini, [{ role: "user", content: "改 n1" }, { role: "assistant", content: "", toolCalls: first.calls }, { role: "tool", toolCallId: "call-1", toolName: "read_nodes", content: "{}" }]));
        const contents = requestBody().contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
        expect(contents[1]).toEqual({ role: "model", parts: [{ functionCall: { name: "read_nodes", args: { nodeIds: ["n1"] } }, thoughtSignature: "sig-1" }] });
    });

    it("多轮工具规划：Responses 开启后下发 reasoning", async () => {
        mockedFetch.mockResolvedValue(Response.json({ output: [{ type: "function_call", call_id: "c1", name: "make_plan", arguments: '{"result":"ok"}' }] }));
        await requestPlanningStep(stepInput(candidate({ createPath: "/responses", thinking: { enabled: true, effort: "medium" } }), [{ role: "user", content: "x" }]));
        expect(requestBody().reasoning).toEqual({ summary: "auto", effort: "medium" });
    });

    it("配置归一化：只保留合法字段，预算封顶 32768", () => {
        expect(normalizeThinkingConfig(undefined)).toBeUndefined();
        expect(normalizeThinkingConfig({})).toBeUndefined();
        expect(normalizeThinkingConfig({ enabled: true, effort: "max", budgetTokens: 99_999, extra: 1 })).toEqual({ enabled: true, budgetTokens: 32_768 });
        expect(normalizeThinkingConfig({ enabled: false })).toEqual({ enabled: false });
    });
});

function input(configured: TextPlanningCandidate) {
    return { origin: "http://127.0.0.1:3000", cookie: "session=test", candidate: configured, messages: [{ role: "user", content: "test" }], tool };
}

function stepInput(configured: TextPlanningCandidate, messages: PlanningStepMessage[]) {
    return { origin: "http://127.0.0.1:3000", cookie: "session=test", candidate: configured, messages, tools: [readTool, tool], finalTool: "make_plan" };
}

function candidate(options: Partial<SystemChannelAdvancedConfig> & { apiFormat?: "openai" | "gemini" } = {}): TextPlanningCandidate {
    const { apiFormat, ...rest } = options;
    const advancedConfig = {
        protocol: "compatible",
        textModel: "model-one",
        imageModel: "",
        videoModel: "",
        createPath: "",
        queryPath: "",
        requestTemplate: "",
        resultField: "",
        statusField: "",
        durationRange: "",
        referenceRule: "",
        supportsReferenceImage: false,
        supportsReferenceVideo: false,
        supportsReferenceAudio: false,
        ...rest,
    } as SystemChannelAdvancedConfig;
    const channel = { id: "c", name: "c", baseUrl: "https://example.com/v1", apiKey: "secret", apiFormat: apiFormat || "openai", models: ["model-one"], enabled: true, advancedConfig } as SystemModelChannel;
    return { channelId: "c", upstreamModel: "model-one", channel };
}

function requestBody() {
    return JSON.parse(String(mockedFetch.mock.calls.at(-1)?.[1]?.body)) as Record<string, unknown>;
}
