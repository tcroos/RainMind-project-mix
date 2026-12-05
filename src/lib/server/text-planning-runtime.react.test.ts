import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SystemChannelAdvancedConfig, SystemModelChannel } from "@/lib/auth/store";
import { fetchInternalApi } from "@/lib/server/internal-origin";
import { geminiSchema, isPlanningStepUnsupportedError, planningStepUnsupportedReason, requestPlanningStep, requestStructuredText, resetTextPlanningRuntime, type PlanningStepMessage, type TextPlanningCandidate } from "./text-planning-runtime";

vi.mock("@/lib/server/internal-origin", () => ({ fetchInternalApi: vi.fn() }));
vi.mock("@/lib/server/channel-runtime-health", () => ({ recordChannelRuntimeFailure: vi.fn(), recordChannelRuntimeSuccess: vi.fn() }));

const mockedFetch = vi.mocked(fetchInternalApi);
const tool = { name: "make_plan", description: "创建计划", parameters: { type: "object", properties: { result: { type: "string" } } } };
const readTool = {
    name: "read_nodes",
    description: "读节点",
    strict: true,
    parameters: {
        type: "object",
        properties: { nodeIds: { type: "array", items: { type: "string" } }, page: { type: ["integer", "null"] }, kind: { type: ["string", "null"], enum: ["a", null] } },
        required: ["nodeIds", "page", "kind"],
        additionalProperties: false,
    },
};

function sse(lines: unknown[]) {
    return new Response(lines.map((line) => `data: ${typeof line === "string" ? line : JSON.stringify(line)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

describe("推理流解析（单轮 JSON 规划）", () => {
    beforeEach(() => {
        resetTextPlanningRuntime();
        mockedFetch.mockReset();
    });

    it("chat：reasoning_content / reasoning 只进思考回调，不污染 JSON 正文；正文增量原样交给参数回调", async () => {
        mockedFetch.mockResolvedValue(
            sse([
                { choices: [{ delta: { reasoning_content: "先理解" } }] },
                { choices: [{ delta: { reasoning: "需求，" } }] },
                { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "再拆分" }] } }] },
                { choices: [{ delta: { content: '{"result":' } }] },
                { choices: [{ delta: { content: '"ok"}' } }] },
                "[DONE]",
            ]),
        );
        const reasoning: string[] = [];
        const args: string[] = [];
        const result = await requestStructuredText({ ...input(candidate("newapi")), stream: true, onReasoningDelta: (delta) => reasoning.push(delta), onArgumentsDelta: (delta) => args.push(delta) });
        expect(result.arguments).toBe('{"result":"ok"}');
        expect(reasoning).toEqual(["先理解", "需求，", "再拆分"]);
        expect(args.join("")).toBe('{"result":"ok"}');
    });

    it("responses：reasoning summary 事件进思考回调，output_text 进正文", async () => {
        mockedFetch.mockResolvedValue(
            sse([{ type: "response.reasoning_summary_text.delta", delta: "分析画布" }, { type: "response.reasoning_text.delta", delta: "，选择模型" }, { type: "response.output_text.delta", delta: '{"result":"responses"}' }, "[DONE]"]),
        );
        const reasoning: string[] = [];
        const result = await requestStructuredText({ ...input(candidate("compatible", { createPath: "/responses" })), stream: true, onReasoningDelta: (delta) => reasoning.push(delta) });
        expect(result.arguments).toBe('{"result":"responses"}');
        expect(reasoning.join("")).toBe("分析画布，选择模型");
    });

    it("gemini：thought parts 进思考回调，不拼进正文", async () => {
        mockedFetch.mockResolvedValue(
            new Response([JSON.stringify({ candidates: [{ content: { parts: [{ text: "想一想 {不是 JSON", thought: true }] } }] }), JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"result":"gemini"}' }] } }] })].join("\n"), {
                headers: { "content-type": "application/x-ndjson" },
            }),
        );
        const reasoning: string[] = [];
        const result = await requestStructuredText({
            ...input(candidate("compatible", { apiFormat: "gemini", createPath: "/models/:model:generateContent", streaming: { enabled: true, path: "/models/:model:streamGenerateContent", format: "ndjson" } })),
            stream: true,
            onReasoningDelta: (delta) => reasoning.push(delta),
        });
        expect(result.arguments).toBe('{"result":"gemini"}');
        expect(reasoning).toEqual(["想一想 {不是 JSON"]);
    });

    it("完整响应（非流式）时推理一次性给出；没有推理内容时不调用回调", async () => {
        mockedFetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { reasoning_content: "完整推理", content: '{"result":"ok"}' } }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{"result":"ok"}' } }] }));
        const first: string[] = [];
        await requestStructuredText({ ...input(candidate("newapi")), onReasoningDelta: (delta) => first.push(delta) });
        expect(first).toEqual(["完整推理"]);
        const second: string[] = [];
        await requestStructuredText({ ...input(candidate("newapi")), onReasoningDelta: (delta) => second.push(delta) });
        expect(second).toEqual([]);
    });
});

describe("多轮规划单步请求（四种协议）", () => {
    beforeEach(() => {
        resetTextPlanningRuntime();
        mockedFetch.mockReset();
    });

    const history: PlanningStepMessage[] = [
        { role: "system", content: "系统" },
        { role: "user", content: "需求" },
        { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "read_nodes", arguments: '{"nodeIds":["n2"]}' }] },
        { role: "tool", toolCallId: "call-1", toolName: "read_nodes", content: '{"nodes":[]}' },
        { role: "user", content: "图片", images: ["data:image/png;base64,AAA"] },
    ];

    it("chat：下发多个工具 + required，回灌 assistant.tool_calls 与 role=tool；流式按 index 合并参数并转发推理", async () => {
        mockedFetch.mockResolvedValue(
            sse([
                { choices: [{ delta: { reasoning_content: "需要看节点" } }] },
                { choices: [{ delta: { tool_calls: [{ index: 0, id: "call-2", type: "function", function: { name: "read_nodes", arguments: '{"nodeIds":' } }] } }] },
                { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '["n3"]}' } }] } }] },
                { choices: [{ delta: { tool_calls: [{ index: 1, id: "call-3", function: { name: "make_plan", arguments: '{"result":"x"}' } }] } }] },
                "[DONE]",
            ]),
        );
        const reasoning: string[] = [];
        const deltas: Array<[string, string, string]> = [];
        const result = await requestPlanningStep({ ...stepInput(candidate("newapi"), history), stream: true, onReasoningDelta: (delta) => reasoning.push(delta), onToolArgumentsDelta: (key, name, delta) => deltas.push([key, name, delta]) });
        expect(result.calls).toEqual([
            { id: "call-2", name: "read_nodes", arguments: '{"nodeIds":["n3"]}' },
            { id: "call-3", name: "make_plan", arguments: '{"result":"x"}' },
        ]);
        expect(reasoning).toEqual(["需要看节点"]);
        expect(deltas.filter(([, name]) => name === "make_plan").map(([, , delta]) => delta)).toEqual(['{"result":"x"}']);
        const body = requestBody();
        expect(body).toMatchObject({ stream: true, tool_choice: "required" });
        expect((body.tools as Array<{ function: { name: string } }>).map((item) => item.function.name)).toEqual(["read_nodes", "make_plan"]);
        const messages = body.messages as Array<Record<string, unknown>>;
        expect(messages[2]).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "read_nodes", arguments: '{"nodeIds":["n2"]}' } }] });
        expect(messages[3]).toEqual({ role: "tool", tool_call_id: "call-1", content: '{"nodes":[]}' });
        expect(messages[4]).toMatchObject({
            role: "user",
            content: [
                { type: "text", text: "图片" },
                { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
            ],
        });
        expect(new Headers(mockedFetch.mock.calls[0]?.[1]?.headers).get("idempotency-key")).toBe("step-key:chat-steps-stream");
    });

    it("chat：强制最终工具时 tool_choice 指定函数；网关忽略工具直接返回 JSON 正文时视为最终工具调用", async () => {
        mockedFetch.mockResolvedValue(Response.json({ choices: [{ message: { content: '```json\n{"result":"plain"}\n```' } }] }));
        const result = await requestPlanningStep({ ...stepInput(candidate("newapi"), history), forceTool: "make_plan" });
        expect(requestBody()).toMatchObject({ tool_choice: { type: "function", function: { name: "make_plan" } } });
        expect(result.calls).toEqual([{ id: "content", name: "make_plan", arguments: '{"result":"plain"}' }]);
    });

    it("responses：function_call / function_call_output 回灌；流式事件合并参数，reasoning summary 进思考", async () => {
        mockedFetch.mockResolvedValue(
            sse([
                { type: "response.reasoning_summary_text.delta", delta: "先读画布" },
                { type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: "fc_1", call_id: "call_9", name: "read_canvas", arguments: "" } },
                { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: '{"page":' },
                { type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 0, delta: "2}" },
                { type: "response.function_call_arguments.done", item_id: "fc_1", output_index: 0, arguments: '{"page":2}' },
                { type: "response.completed", response: { output: [{ type: "function_call", id: "fc_1", call_id: "call_9", name: "read_canvas", arguments: '{"page":2}' }] } },
            ]),
        );
        const reasoning: string[] = [];
        const result = await requestPlanningStep({ ...stepInput(candidate("compatible", { createPath: "/responses" }), history), stream: true, onReasoningDelta: (delta) => reasoning.push(delta) });
        expect(result.calls).toEqual([{ id: "call_9", name: "read_canvas", arguments: '{"page":2}' }]);
        expect(reasoning).toEqual(["先读画布"]);
        const body = requestBody();
        expect(body).toMatchObject({ tool_choice: "required", stream: true });
        const items = body.input as Array<Record<string, unknown>>;
        expect(items[2]).toEqual({ type: "function_call", call_id: "call-1", name: "read_nodes", arguments: '{"nodeIds":["n2"]}' });
        expect(items[3]).toEqual({ type: "function_call_output", call_id: "call-1", output: '{"nodes":[]}' });
    });

    it("gemini：functionCall / functionResponse 回灌、schema 去掉 type 数组与 additionalProperties，thought 进思考", async () => {
        mockedFetch.mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: "看看", thought: true }, { functionCall: { name: "make_plan", args: { result: "g" } } }] } }] }));
        const reasoning: string[] = [];
        const result = await requestPlanningStep({ ...stepInput(candidate("compatible", { apiFormat: "gemini", createPath: "/models/:model:generateContent" }), history), forceTool: "make_plan", onReasoningDelta: (delta) => reasoning.push(delta) });
        expect(result.calls).toEqual([{ id: "call-1", name: "make_plan", arguments: '{"result":"g"}' }]);
        expect(reasoning).toEqual(["看看"]);
        const body = requestBody();
        expect(String(mockedFetch.mock.calls[0]?.[0])).toContain("/models/model-one:generateContent");
        expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["make_plan"] } });
        const contents = body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
        expect(contents[1]).toEqual({ role: "model", parts: [{ functionCall: { name: "read_nodes", args: { nodeIds: ["n2"] } } }] });
        expect(contents[2]).toEqual({ role: "user", parts: [{ functionResponse: { name: "read_nodes", response: { content: '{"nodes":[]}' } } }] });
        expect(contents[3]!.parts[1]).toEqual({ inlineData: { mimeType: "image/png", data: "AAA" } });
        const declaration = (body.tools as Array<{ functionDeclarations: Array<{ parameters: Record<string, unknown> }> }>)[0]!.functionDeclarations[0]!;
        expect(JSON.stringify(declaration.parameters)).not.toContain("additionalProperties");
        expect(geminiSchema(readTool.parameters)).toMatchObject({ properties: { page: { type: "integer", nullable: true }, kind: { type: "string", nullable: true, enum: ["a"] } } });
    });

    it("custom 协议不支持多轮工具消息：给出降级原因，请求时报 501（可降级）", async () => {
        const custom = candidate("custom", { createPath: "/run", requestTemplate: '{"input":"{{prompt}}"}', resultField: "data.text" });
        expect(planningStepUnsupportedReason(custom)).toContain("custom");
        expect(planningStepUnsupportedReason(candidate("newapi"))).toBeUndefined();
        expect(planningStepUnsupportedReason(candidate("globalaiopc", { globalAiOpcPreset: "text-claude-native" } as never))).toBeDefined();
        const error = await requestPlanningStep(stepInput(custom, history)).catch((value: unknown) => value);
        expect(isPlanningStepUnsupportedError(error)).toBe(true);
        expect(mockedFetch).not.toHaveBeenCalled();
    });

    it("流式被拒（400）时回退一次完整请求；没有任何工具调用时退回无效响应费用", async () => {
        mockedFetch
            .mockResolvedValueOnce(new Response("stream unsupported", { status: 400 }))
            .mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [{ id: "c", function: { name: "read_nodes", arguments: { nodeIds: ["n1"] } } }] } }] }));
        const result = await requestPlanningStep({ ...stepInput(candidate("newapi"), history), stream: true });
        expect(result.calls).toEqual([{ id: "c", name: "read_nodes", arguments: '{"nodeIds":["n1"]}' }]);
        expect(result.fallbackReason).toBeTruthy();

        mockedFetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "我不想调用工具" } }] }));
        const onInvalidResponse = vi.fn(async () => undefined);
        const error = await requestPlanningStep({ ...stepInput(candidate("newapi"), history), onInvalidResponse }).catch((value: unknown) => value);
        expect(onInvalidResponse).toHaveBeenCalledTimes(1);
        expect(isPlanningStepUnsupportedError(error)).toBe(true);
    });
});

function input(configured: TextPlanningCandidate) {
    return { origin: "http://127.0.0.1:3000", cookie: "session=test", candidate: configured, messages: [{ role: "user", content: "test" }], tool };
}

function stepInput(configured: TextPlanningCandidate, messages: PlanningStepMessage[]) {
    return { origin: "http://127.0.0.1:3000", cookie: "session=test", candidate: configured, messages, tools: [readTool, tool], finalTool: "make_plan", headers: { "Idempotency-Key": "step-key" } };
}

function candidate(protocol: NonNullable<SystemChannelAdvancedConfig>["protocol"], options: Partial<SystemChannelAdvancedConfig> & { apiFormat?: "openai" | "gemini" } = {}): TextPlanningCandidate {
    const id = `${protocol}-channel`;
    const advancedConfig = {
        protocol,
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
        ...options,
    } satisfies SystemChannelAdvancedConfig;
    const channel = { id, name: id, baseUrl: "https://example.com/v1", apiKey: "secret", apiFormat: options.apiFormat || "openai", models: ["model-one"], enabled: true, advancedConfig } satisfies SystemModelChannel;
    return { channelId: id, upstreamModel: "model-one", channel };
}

function requestBody() {
    return JSON.parse(String(mockedFetch.mock.calls.at(-1)?.[1]?.body)) as Record<string, unknown>;
}
