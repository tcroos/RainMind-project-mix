import { createTokenUsageScanner, readTokenUsage, readTokenUsageFromRaw, type TokenUsage } from "./agent-token-usage";
import type { SystemModelChannel } from "@/lib/auth/store";
import type { SystemChannelThinkingConfig } from "@/lib/auth/store-types";
import { recordChannelRuntimeFailure, recordChannelRuntimeSuccess } from "@/lib/server/channel-runtime-health";
import { fetchInternalApi } from "@/lib/server/internal-origin";
import { resolveModelRequestTimeoutMs } from "@/lib/server/model-request-policy";
import { buildProviderRequest, isProviderBusinessError, readProviderError, readProviderString, readProviderValue } from "@/lib/server/provider-task-config";
import { extractJsonObjectText } from "@/lib/server/structured-model-output";
import { decodeSystemAiHeaderValue, SYSTEM_AI_LOGICAL_MODEL_HEADER, SYSTEM_AI_POINTS_IDEMPOTENCY_HEADER, SYSTEM_AI_UPSTREAM_MODEL_HEADER, systemAiBillingHeaders } from "@/lib/server/system-ai-billing";
import { interpolateModelPath, resolveTextProtocol } from "@/lib/server/text-protocol-resolver";
import { resolveChannelModelConfig } from "@/lib/channel-protocol-registry";

export type TextPlanningProtocol = "responses" | "chat" | "gemini" | "custom";
export type TextPlanningCandidate = {
    channelId: string;
    upstreamModel: string;
    channel: SystemModelChannel;
    capabilityProfile?: { timeoutMs?: number };
};
/** strict=true 时按 OpenAI Structured Outputs 严格模式下发（Chat/Responses 原生工具）；Gemini 不支持该字段，下发前去掉。 */
/** images：随该条消息一起发给规划模型的图片（data: / https: 地址），用于「规划看图」；custom 协议不支持时丢弃。 */
export type PlanningMessage = { role: string; content: string; images?: string[] };
export type TextPlanningTool = { name: string; description: string; parameters: Record<string, unknown>; strict?: boolean };
export type TextPlanningCall = { arguments: string; headers: Headers; protocol: TextPlanningProtocol; elapsedMs: number; transport?: "stream" | "complete"; fallbackReason?: string; /** 上游返回的 token 用量（没有返回时缺省） */ usage?: TokenUsage };
type TextPlanningRequestErrorReason = "http" | "transport" | "invalid-structure";
export type StructuredTextFailureCode = "invalid-response-json" | "missing-structured-result" | "invalid-structured-result";

type RuntimeState = {
    preferred?: TextPlanningProtocol;
    consecutiveFailures: number;
    cooldownUntil?: number;
    successCount: number;
    failureCount: number;
    averageLatencyMs?: number;
    lastFailureAt?: number;
    lastSuccessAt?: number;
};

export type StructuredTextRequest = {
    origin: string;
    cookie: string;
    candidate: TextPlanningCandidate;
    messages: PlanningMessage[];
    tool: TextPlanningTool;
    headers?: HeadersInit;
    fallbackHeaders?: HeadersInit;
    signal?: AbortSignal;
    allowNaturalLanguage?: boolean;
    preferNativeTools?: boolean;
    allowRepair?: boolean;
    validateArguments?: (argumentsText: string) => boolean;
    onInvalidResponse?: (headers: Headers) => Promise<unknown>;
    stream?: boolean;
    streamFallback?: boolean;
    /** 流式响应开始（上游已接受请求、已扣费）；headers 是响应头（含计费信息），调用方可据此在中途中止时退费。 */
    onStreamStart?: (headers?: Headers) => Promise<void> | void;
    /** 模型推理（思考）增量：chat 的 reasoning_content / reasoning、responses 的 reasoning summary 事件、gemini 的 thought parts。没有推理内容时不会调用。 */
    onReasoningDelta?: (delta: string) => void;
    /** 结构化参数的原始增量（工具参数优先，没有工具参数时为正文 JSON），用于计划草稿的增量解析。 */
    onArgumentsDelta?: (delta: string) => void;
};

type ProtocolRequest = {
    protocol: TextPlanningProtocol;
    variant: "json" | "tool" | "repair" | "steps";
    path: string;
    body: Record<string, unknown>;
    resultField?: string;
    stream?: boolean;
    streamFormat?: "sse" | "ndjson";
};

const FAILURE_COOLDOWN_MS = 30_000;
const TEXT_RESULT_KEYS = ["output_text", "text", "content", "response", "result"];
const states = new Map<string, RuntimeState>();

export class TextPlanningRequestError extends Error {
    constructor(
        message: string,
        readonly status = 502,
        readonly retryable = status >= 500 || status === 408 || status === 429,
        readonly reason: TextPlanningRequestErrorReason = "http",
        readonly failureCode?: StructuredTextFailureCode,
    ) {
        super(message);
        this.name = "TextPlanningRequestError";
    }
}

export function isStructuredTextFailure(error: unknown): error is TextPlanningRequestError {
    return error instanceof TextPlanningRequestError && error.reason === "invalid-structure";
}

export function rankTextPlanningCandidates<T extends TextPlanningCandidate>(candidates: T[], now = Date.now()) {
    return candidates
        .map((candidate, index) => ({ candidate, index, state: states.get(runtimeKey(candidate)) }))
        .sort((left, right) => candidateScore(left.state, now) - candidateScore(right.state, now) || left.index - right.index)
        .map(({ candidate }) => candidate);
}

export function preferredTextPlanningProtocol(candidate: TextPlanningCandidate): TextPlanningProtocol {
    return planningProtocolRequest(candidate, [], "json").protocol;
}

/** 规划思考开关：模型级配置优先，其次渠道级；都没配时返回 undefined（不主动请求、上游返回则展示）。 */
export function resolvePlanningThinking(candidate: TextPlanningCandidate): SystemChannelThinkingConfig | undefined {
    return resolveChannelModelConfig(candidate.channel.advancedConfig, candidate.upstreamModel)?.thinking || candidate.channel.advancedConfig?.thinking;
}

/** 开关为关闭时去掉推理回调：上游即使返回推理内容也不转发给前端。 */
function withThinkingVisibility<T extends { candidate: TextPlanningCandidate; onReasoningDelta?: (delta: string) => void }>(input: T): T {
    return resolvePlanningThinking(input.candidate)?.enabled === false && input.onReasoningDelta ? { ...input, onReasoningDelta: undefined } : input;
}

/** 各协议请求推理内容的字段；只在开关明确开启时下发，避免不认识这些字段的网关报 400。 */
function responsesReasoningFields(thinking: SystemChannelThinkingConfig | undefined) {
    return thinking?.enabled === true ? { reasoning: { summary: "auto", ...(thinking.effort ? { effort: thinking.effort } : {}) } } : {};
}

function chatReasoningFields(thinking: SystemChannelThinkingConfig | undefined) {
    return thinking?.enabled === true && thinking.effort ? { reasoning_effort: thinking.effort } : {};
}

function geminiThinkingConfig(thinking: SystemChannelThinkingConfig | undefined) {
    return thinking?.enabled === true ? { thinkingConfig: { includeThoughts: true, ...(thinking.budgetTokens ? { thinkingBudget: thinking.budgetTokens } : {}) } } : undefined;
}

export async function requestStructuredText(rawInput: StructuredTextRequest): Promise<TextPlanningCall> {
    const input = withThinkingVisibility(rawInput);
    const startedAt = Date.now();
    const messages = planningMessages(input);
    const requests = planningProtocolRequests(input, messages);
    try {
        for (const [index, request] of requests.entries()) {
            try {
                const response = await requestTextProtocol(input, request);
                if (request.stream) await input.onStreamStart?.(response.headers);
                return await readStructuredResponse(input, request, response, startedAt);
            } catch (error) {
                if (input.stream && input.streamFallback !== false && index === 0 && shouldFallbackFromStream(error)) {
                    const fallback = await requestStructuredText({ ...input, stream: false, streamFallback: false });
                    return { ...fallback, fallbackReason: error instanceof Error ? error.message : "上游不支持流式规划" };
                }
                if (index === requests.length - 1 || (!shouldFallbackFromNativeTool(error, request) && !shouldRepairStructuredResponse(error, request))) throw error;
            }
        }
        throw new TextPlanningRequestError("模型没有返回所需的结构化结果", 502, false);
    } catch (error) {
        // 主动中止（暂停 / 取消 / 插话打断）不是渠道故障，不计入渠道失败与冷却。
        if (!input.signal?.aborted) recordTextFailure(input.candidate, error);
        throw error;
    }
}

export function getTextPlanningRuntime(candidate: TextPlanningCandidate) {
    const current = states.get(runtimeKey(candidate));
    return current ? { ...current } : undefined;
}

export function resetTextPlanningRuntime() {
    states.clear();
}

function planningProtocolRequests(input: StructuredTextRequest, messages: PlanningMessage[]) {
    const promptRequest = planningProtocolRequest(input.candidate, messages, "json", undefined, input.stream === true);
    if (input.allowRepair === false) {
        return input.preferNativeTools && promptRequest.protocol !== "custom" ? [planningProtocolRequest(input.candidate, messages, "tool", input.tool), promptRequest] : [promptRequest];
    }
    const recoveryRequest = planningProtocolRequest(input.candidate, planningMessages(input, true), "repair");
    if (!input.preferNativeTools || promptRequest.protocol === "custom") return [promptRequest, recoveryRequest];
    return [planningProtocolRequest(input.candidate, messages, "tool", input.tool), promptRequest, recoveryRequest];
}

function planningProtocolRequest(candidate: TextPlanningCandidate, messages: PlanningMessage[], variant: ProtocolRequest["variant"], tool?: TextPlanningTool, requestedStream = false): ProtocolRequest {
    const resolved = resolveTextProtocol({
        model: candidate.upstreamModel,
        apiFormat: candidate.channel.apiFormat,
        advancedConfig: candidate.channel.advancedConfig,
        throughSystemProxy: true,
    });
    const modelStreaming = resolveChannelModelConfig(candidate.channel.advancedConfig, candidate.upstreamModel)?.streaming;
    const streaming = modelStreaming || candidate.channel.advancedConfig?.streaming;
    const hasExplicitStreamPath = Boolean(streaming?.path?.trim());
    const streamEnabled = streaming?.enabled === true || (streaming?.enabled !== false && resolved.kind !== "custom" && resolved.kind !== "gemini");
    const stream = requestedStream && variant === "json" && streamEnabled && (resolved.kind === "chat" || resolved.kind === "responses" || hasExplicitStreamPath);
    const streamPath = resolved.kind === "gemini" ? interpolateModelPath(streaming?.path || resolved.path, candidate.upstreamModel) : streaming?.path || resolved.path;
    const streamFormat = streaming?.format || (resolved.kind === "gemini" ? "ndjson" : "sse");
    const thinking = resolvePlanningThinking(candidate);
    if (resolved.kind === "responses") return responsesRequest(candidate.upstreamModel, messages, stream ? streamPath : resolved.path, variant === "tool" ? tool : undefined, variant, stream, thinking);
    if (resolved.kind === "gemini") return geminiRequest(candidate.upstreamModel, messages, stream ? streamPath : resolved.path, variant === "tool" ? tool : undefined, variant, stream, streamFormat, thinking);
    if (resolved.kind === "custom") return customRequest(candidate.upstreamModel, stream ? streamPath : resolved.path, resolved.requestTemplate!, resolved.resultField!, messages, variant, stream, streamFormat);
    return chatRequest(candidate.upstreamModel, messages, stream ? streamPath : resolved.path, variant === "tool" ? tool : undefined, variant, stream, streamFormat, thinking);
}

function chatRequest(
    model: string,
    messages: PlanningMessage[],
    path = "/chat/completions",
    tool?: TextPlanningTool,
    variant: ProtocolRequest["variant"] = "json",
    stream = false,
    streamFormat: ProtocolRequest["streamFormat"] = "sse",
    thinking?: SystemChannelThinkingConfig,
): ProtocolRequest {
    return {
        protocol: "chat",
        variant,
        path,
        body: {
            model,
            messages: messages.map(chatMessage),
            ...(tool ? { tools: [{ type: "function", function: tool }], tool_choice: { type: "function", function: { name: tool.name } } } : variant === "json" || variant === "repair" ? { response_format: { type: "json_object" } } : {}),
            ...chatReasoningFields(thinking),
            ...(stream ? { stream: true } : {}),
        },
        ...(stream ? { stream: true, streamFormat } : {}),
    };
}

function responsesRequest(model: string, messages: PlanningMessage[], path = "/responses", tool?: TextPlanningTool, variant: ProtocolRequest["variant"] = "json", stream = false, thinking?: SystemChannelThinkingConfig): ProtocolRequest {
    return {
        protocol: "responses",
        variant,
        path,
        body: {
            model,
            input: messages.map(responsesMessage),
            ...(tool ? { tools: [{ type: "function", ...tool }], tool_choice: { type: "function", name: tool.name } } : variant === "json" || variant === "repair" ? { text: { format: { type: "json_object" } } } : {}),
            ...responsesReasoningFields(thinking),
            ...(stream ? { stream: true } : {}),
        },
        ...(stream ? { stream: true, streamFormat: "sse" } : {}),
    };
}

function geminiRequest(
    model: string,
    messages: PlanningMessage[],
    configuredPath: string,
    tool?: TextPlanningTool,
    variant: ProtocolRequest["variant"] = "json",
    stream = false,
    streamFormat: ProtocolRequest["streamFormat"] = "ndjson",
    thinking?: SystemChannelThinkingConfig,
): ProtocolRequest {
    const systemText = messages
        .filter((message) => message.role === "system")
        .map((message) => message.content)
        .join("\n\n");
    const path = configuredPath || `/models/${encodeURIComponent(model.replace(/^models\//, ""))}:generateContent`;
    const thinkingConfig = geminiThinkingConfig(thinking);
    const jsonOutput = !tool && (variant === "json" || variant === "repair");
    const generationConfig = { ...(jsonOutput ? { responseMimeType: "application/json" } : {}), ...(thinkingConfig || {}) };
    return {
        protocol: "gemini",
        variant,
        path,
        body: {
            contents: messages.filter((message) => message.role !== "system").map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }, ...geminiImageParts(message.images)] })),
            ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
            ...(tool ? { tools: [{ functionDeclarations: [geminiFunctionDeclaration(tool)] }], toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [tool.name] } } } : {}),
            ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
            ...(stream ? { stream: true } : {}),
        },
        ...(stream ? { stream: true, streamFormat } : {}),
    };
}

function customRequest(
    model: string,
    configuredPath: string,
    requestTemplate: string,
    resultField: string,
    messages: PlanningMessage[],
    variant: ProtocolRequest["variant"],
    stream = false,
    streamFormat: ProtocolRequest["streamFormat"] = "sse",
): ProtocolRequest {
    const prompt = messages.map((message) => `${message.role}: ${message.content}`).join("\n\n");
    const promptJson = messages.find((message) => message.role === "user")?.content || "";
    const values = { model, messages: messages.map(({ images: _images, ...message }) => message), prompt, input: prompt, text: prompt, prompt_json: parsePromptJsonValue(promptJson), stream };
    return { protocol: "custom", variant, path: configuredPath, body: buildProviderRequest(requestTemplate, values, values), resultField, ...(stream ? { stream: true, streamFormat } : {}) };
}

function parsePromptJsonValue(value: string) {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

async function requestTextProtocol(input: Pick<StructuredTextRequest, "origin" | "cookie" | "candidate" | "headers" | "fallbackHeaders" | "signal">, request: ProtocolRequest) {
    const base = `${input.origin}/api/ai/system/${encodeURIComponent(input.candidate.channelId)}`;
    const headers = request.variant === "repair" ? repairRequestHeaders(input) : new Headers(request.variant !== "tool" && request.variant !== "steps" && input.fallbackHeaders ? input.fallbackHeaders : input.headers);
    headers.set("content-type", "application/json");
    if (input.cookie) headers.set("cookie", input.cookie);
    scopeProtocolIdempotency(headers, request.protocol, request.variant, request.stream);
    const timeoutSignal = AbortSignal.timeout(resolveModelRequestTimeoutMs(input.candidate, "text"));
    const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
    try {
        return await fetchInternalApi(`${base}${normalizePath(request.path)}`, { method: "POST", headers, body: JSON.stringify(request.body), cache: "no-store", signal });
    } catch (error) {
        if (input.signal?.aborted) throw error;
        throw new TextPlanningRequestError(isTimeoutError(error) ? "文本模型规划响应超时，正在切换备用渠道" : "文本模型渠道暂时无法连接", 504, true, "transport");
    }
}

function repairRequestHeaders(input: Pick<StructuredTextRequest, "headers" | "fallbackHeaders" | "candidate">) {
    const headers = new Headers(input.fallbackHeaders || input.headers);
    const logicalModel = decodeSystemAiHeaderValue(headers.get(SYSTEM_AI_LOGICAL_MODEL_HEADER)?.trim() || "");
    const businessRequestId = headers.get(SYSTEM_AI_POINTS_IDEMPOTENCY_HEADER)?.trim();
    const upstreamModel = decodeSystemAiHeaderValue(headers.get(SYSTEM_AI_UPSTREAM_MODEL_HEADER)?.trim() || "") || input.candidate.upstreamModel;
    if (!logicalModel || !businessRequestId) return headers;
    Object.entries(systemAiBillingHeaders(logicalModel, `${businessRequestId}:repair`, upstreamModel)).forEach(([name, value]) => headers.set(name, value));
    return headers;
}

function scopeProtocolIdempotency(headers: Headers, protocol: TextPlanningProtocol, variant: ProtocolRequest["variant"], stream = false) {
    for (const name of ["idempotency-key", "x-client-request-id"]) {
        const value = headers.get(name)?.trim();
        if (value) headers.set(name, `${value}:${protocol}-${variant}${stream ? "-stream" : ""}`);
    }
}

async function readStructuredResponse(input: StructuredTextRequest, request: ProtocolRequest, response: Response, startedAt: number): Promise<TextPlanningCall> {
    if (!response.ok) {
        const raw = await response.text();
        throw new TextPlanningRequestError(safeUpstreamError(raw, response.status), response.status, retryableStatus(response.status));
    }
    const streamed = request.stream ? createStreamAccumulator(request.protocol, input.tool.name, request.resultField, input.allowNaturalLanguage, { onReasoningDelta: input.onReasoningDelta, onArgumentsDelta: input.onArgumentsDelta }) : undefined;
    const body = request.stream ? await readResponseBody(response, streamed) : await response.text();
    const raw = typeof body === "string" ? body : body.raw;
    let payload: Record<string, unknown> | null = null;
    try {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/u, "").trim());
        payload = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
        if (request.stream) {
            const streamedArguments = (typeof body === "string" ? undefined : body.arguments) || extractStreamedArguments(raw, request.protocol, input.tool.name, request.resultField, input.allowNaturalLanguage);
            if (streamedArguments) return { ...(await finalizeStructuredArguments(input, request, response, startedAt, streamedArguments)), ...withUsage(readTokenUsageFromRaw(raw)) };
        }
        await input.onInvalidResponse?.(response.headers);
        console.error("[text-planning] structured response is not JSON", JSON.stringify({ protocol: request.protocol, status: response.status, responseBytes: Buffer.byteLength(raw, "utf8") }));
        throw new TextPlanningRequestError(`文本模型返回了无效 JSON（协议：${request.protocol}）`, 502, false, "invalid-structure", "invalid-response-json");
    }
    if (!payload) {
        await input.onInvalidResponse?.(response.headers);
        console.error("[text-planning] structured response has invalid top-level value", JSON.stringify({ protocol: request.protocol, status: response.status, responseBytes: Buffer.byteLength(raw, "utf8") }));
        throw new TextPlanningRequestError(`文本模型返回的顶层数据无效（协议：${request.protocol}）`, 502, false, "invalid-structure", "invalid-response-json");
    }
    if (request.protocol === "custom" && isProviderBusinessError(payload)) {
        await input.onInvalidResponse?.(response.headers);
        throw new TextPlanningRequestError(readProviderError(payload) || "自定义文本协议返回失败");
    }
    const argumentsText = readProtocolArguments(payload, input.tool.name, request, input.allowNaturalLanguage);
    if (!request.stream) {
        // 完整响应（未流式或流式被拒后的回退）：推理与参数一次性交给回调，只转发模型真实返回的内容。
        const reasoning = readProtocolReasoning(payload, request.protocol);
        if (reasoning) input.onReasoningDelta?.(reasoning);
        if (argumentsText) input.onArgumentsDelta?.(argumentsText);
    }
    return { ...(await finalizeStructuredArguments(input, request, response, startedAt, argumentsText, payload)), ...withUsage(readTokenUsage(payload)) };
}

function withUsage(usage: TokenUsage | undefined) {
    return usage ? { usage } : {};
}

async function finalizeStructuredArguments(input: StructuredTextRequest, request: ProtocolRequest, response: Response, startedAt: number, argumentsText: string, payload: Record<string, unknown> = {}) {
    if (!argumentsText) {
        await input.onInvalidResponse?.(response.headers);
        console.error("[text-planning] structured response has no readable result", JSON.stringify({ protocol: request.protocol, tool: input.tool.name, ...describeStructuredPayload(payload) }));
        throw new TextPlanningRequestError(`文本模型没有返回可识别的结构化结果（协议：${request.protocol}）`, 502, false, "invalid-structure", "missing-structured-result");
    }
    if (!validArguments(input, argumentsText)) {
        await input.onInvalidResponse?.(response.headers);
        console.error("[text-planning] structured response failed argument validation", JSON.stringify({ protocol: request.protocol, tool: input.tool.name, ...describeStructuredPayload(payload) }));
        throw new TextPlanningRequestError(`文本模型返回了 JSON，但字段不符合 ${input.tool.name} 要求`, 502, false, "invalid-structure", "invalid-structured-result");
    }
    const elapsedMs = Date.now() - startedAt;
    recordTextSuccess(input.candidate, request.protocol, elapsedMs);
    return { arguments: argumentsText, headers: response.headers, protocol: request.protocol, elapsedMs, transport: request.stream ? ("stream" as const) : ("complete" as const) };
}

async function readResponseBody(response: Response, accumulator?: StreamAccumulator): Promise<string | { raw: string; arguments: string }> {
    if (!response.body) return response.text();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let output = "";
    const consume = (value: string, flush = false) => {
        pending += value;
        const lines = pending.split(/\r?\n/);
        pending = flush ? "" : lines.pop() || "";
        for (const line of lines) {
            output += `${line}\n`;
            accumulator?.append(line);
        }
        if (flush && pending) {
            output += pending;
            accumulator?.append(pending);
            pending = "";
        }
    };
    while (true) {
        const next = await reader.read();
        if (next.done) {
            consume(decoder.decode(), true);
            return accumulator ? { raw: output, arguments: accumulator.result() } : output;
        }
        consume(decoder.decode(next.value, { stream: true }));
    }
}

function extractStreamedArguments(raw: string, protocol: TextPlanningProtocol, toolName: string, resultField?: string, allowNaturalLanguage = false) {
    const accumulator = createStreamAccumulator(protocol, toolName, resultField, allowNaturalLanguage);
    raw.split(/\r?\n/).forEach((line) => accumulator.append(line));
    return accumulator.result();
}

type StreamAccumulator = { append: (line: string) => void; result: () => string };
type StreamHooks = { onReasoningDelta?: (delta: string) => void; onArgumentsDelta?: (delta: string) => void };

function createStreamAccumulator(protocol: TextPlanningProtocol, toolName: string, resultField?: string, allowNaturalLanguage = false, hooks: StreamHooks = {}): StreamAccumulator {
    let content = "";
    let argumentsText = "";
    const reasoning = (delta: string) => {
        if (delta) hooks.onReasoningDelta?.(delta);
    };
    const argumentDelta = (delta: string, source: "arguments" | "content") => {
        // 工具参数优先：已经出现工具参数后，正文增量不再喂给计划草稿解析。
        if (!delta || (source === "content" && argumentsText)) return;
        hooks.onArgumentsDelta?.(delta);
    };
    return {
        append(line) {
            const value = line.trim().startsWith("data:") ? line.trim().slice(5).trim() : line.trim();
            if (!value || value === "[DONE]") return;
            let payload: Record<string, unknown>;
            try {
                const parsed = JSON.parse(value) as unknown;
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
                payload = parsed as Record<string, unknown>;
            } catch {
                return;
            }
            if (protocol === "chat") {
                const delta = record(firstRecord(payload.choices)?.delta) || record(firstRecord(payload.choices)?.message);
                reasoning(chatReasoningText(delta));
                const call = records(delta?.tool_calls).find((item) => !toolName || record(item.function)?.name === toolName || !record(item.function)?.name);
                const callArguments = typeof record(call?.function)?.arguments === "string" ? String(record(call?.function)?.arguments) : "";
                argumentDelta(callArguments, "arguments");
                argumentsText += callArguments;
                argumentDelta(typeof delta?.content === "string" ? delta.content : textContent(delta?.content), "content");
                content += textContent(delta?.content);
            } else if (protocol === "responses") {
                const eventType = typeof payload.type === "string" ? payload.type : "";
                if (eventType.endsWith(".delta") && typeof payload.delta === "string") {
                    if (isResponsesReasoningEvent(eventType)) reasoning(payload.delta);
                    else if (eventType.includes("function_call") && eventType.includes("arguments")) {
                        argumentDelta(payload.delta, "arguments");
                        argumentsText += payload.delta;
                    } else {
                        argumentDelta(payload.delta, "content");
                        content += payload.delta;
                    }
                }
                const output = records(payload.output);
                const call = output.find((item) => item.type === "function_call" && (!item.name || item.name === toolName));
                argumentsText += typeof call?.arguments === "string" ? call.arguments : "";
                content += textContent(payload.output_text);
            } else if (protocol === "gemini") {
                const parts = records(record(firstRecord(payload.candidates)?.content)?.parts);
                reasoning(parts.map((part) => (part.thought === true && typeof part.text === "string" ? part.text : "")).join(""));
                const call = parts.map((part) => record(part.functionCall)).find((item) => item?.name === toolName);
                if (call?.args) {
                    argumentDelta(JSON.stringify(call.args), "arguments");
                    argumentsText += JSON.stringify(call.args);
                }
                const text = parts.map((part) => (part.thought !== true && typeof part.text === "string" ? part.text : "")).join("");
                argumentDelta(text, "content");
                content += text;
            } else {
                const configured = readProviderValue(payload, resultField);
                argumentsText += jsonObjectArguments(configured) || "";
                content += readProviderString(payload, resultField, TEXT_RESULT_KEYS);
            }
        },
        result() {
            return extractJsonObjectText(argumentsText) || extractJsonObjectText(content) || (allowNaturalLanguage ? content.trim() : "");
        },
    };
}

function readProtocolArguments(payload: Record<string, unknown>, toolName: string, request: ProtocolRequest, allowNaturalLanguage = false) {
    if (request.protocol === "responses") return responsesArguments(payload, toolName, allowNaturalLanguage);
    if (request.protocol === "gemini") return geminiArguments(payload, toolName, allowNaturalLanguage);
    if (request.protocol === "custom") {
        const configured = readProviderValue(payload, request.resultField);
        const content = jsonObjectArguments(configured) || readProviderString(payload, request.resultField, TEXT_RESULT_KEYS);
        return extractJsonObjectText(content) || (allowNaturalLanguage ? content : "");
    }
    return chatArguments(payload, toolName, allowNaturalLanguage);
}

function planningMessages(input: StructuredTextRequest, recovery = false) {
    const instruction = `${recovery ? "上一轮响应没有通过结构校验。请重新执行，不要解释失败原因，也不要复述输入。" : "请先在模型内部完成需求理解、约束分析、模型选择、任务拆分与依赖规划，再"}只返回一个严格 JSON 对象，作为 ${input.tool.name} 的最终参数。任务用途：${input.tool.description}。不要使用 Markdown、代码围栏、解释或额外文字。JSON 必须符合以下 Schema：${JSON.stringify(input.tool.parameters)}`;
    if (input.messages[0]?.role === "system") return [{ ...input.messages[0], content: `${instruction}\n\n${input.messages[0].content}` }, ...input.messages.slice(1)];
    return [{ role: "system", content: instruction }, ...input.messages];
}

function chatArguments(payload: Record<string, unknown>, toolName: string, allowNaturalLanguage: boolean) {
    const message = firstRecord(payload.choices)?.message as Record<string, unknown> | undefined;
    const toolCalls = records(message?.tool_calls);
    const call = toolCalls.find((item) => record(item.function)?.name === toolName) || (toolCalls.length === 1 ? toolCalls[0] : undefined);
    const argumentsText = jsonObjectArguments(record(call?.function)?.arguments);
    if (argumentsText) return argumentsText;
    const content = textContent(message?.content);
    if (content) return extractJsonObjectText(content) || (allowNaturalLanguage ? content : "");
    // Some compatible gateways wrap a Chat result as a Responses payload.
    return responsesArguments(payload, toolName, allowNaturalLanguage) || directStructuredObject(payload);
}

function responsesArguments(payload: Record<string, unknown>, toolName: string, allowNaturalLanguage: boolean) {
    const output = records(payload.output);
    const call = output.find((item) => item.type === "function_call" && item.name === toolName);
    const argumentsText = jsonObjectArguments(call?.arguments);
    if (argumentsText) return argumentsText;
    const direct = typeof payload.output_text === "string" ? payload.output_text.trim() : "";
    const content =
        direct ||
        output
            .filter((item) => item.type !== "reasoning")
            .flatMap((item) => [typeof item.text === "string" ? item.text : "", ...records(item.content).map((content) => (typeof content.text === "string" ? content.text : ""))])
            .join("")
            .trim();
    return extractJsonObjectText(content) || (allowNaturalLanguage ? content : "") || directStructuredObject(payload);
}

function geminiArguments(payload: Record<string, unknown>, toolName: string, allowNaturalLanguage: boolean) {
    const parts = records(record(firstRecord(payload.candidates)?.content)?.parts);
    const call = parts.map((part) => record(part.functionCall)).find((item) => item?.name === toolName);
    const callArguments = jsonObjectArguments(call?.args);
    if (callArguments) return callArguments;
    const content = parts
        .map((part) => (part.thought !== true && typeof part.text === "string" ? part.text : ""))
        .join("")
        .trim();
    return extractJsonObjectText(content) || (allowNaturalLanguage ? content : "") || directStructuredObject(payload);
}

/** chat 流/完整消息里的推理文本：reasoning_content（DeepSeek 等）、reasoning（OpenRouter 等，字符串或 { text }）、reasoning_details[].text。 */
function chatReasoningText(message: Record<string, unknown> | undefined) {
    if (!message) return "";
    const direct = [message.reasoning_content, message.reasoning].find((value): value is string => typeof value === "string" && Boolean(value));
    if (direct) return direct;
    const nested = record(message.reasoning);
    if (typeof nested?.text === "string") return nested.text;
    return records(message.reasoning_details)
        .map((item) => (typeof item.text === "string" ? item.text : typeof item.summary === "string" ? item.summary : ""))
        .join("");
}

/** Responses 推理事件：response.reasoning_summary_text.delta / response.reasoning_text.delta（以及兼容网关的 reasoning.delta）。 */
function isResponsesReasoningEvent(eventType: string) {
    return /(^|\.)reasoning(_summary)?(_text)?\.delta$|reasoning_summary_text|reasoning_text/u.test(eventType);
}

/** 完整响应里的推理文本（各协议）。 */
function readProtocolReasoning(payload: Record<string, unknown>, protocol: TextPlanningProtocol) {
    if (protocol === "chat") return chatReasoningText(record(firstRecord(payload.choices)?.message));
    if (protocol === "responses") {
        return records(payload.output)
            .filter((item) => item.type === "reasoning")
            .flatMap((item) => [...records(item.summary), ...records(item.content)].map((part) => (typeof part.text === "string" ? part.text : "")))
            .join("\n")
            .trim();
    }
    if (protocol === "gemini") {
        return records(record(firstRecord(payload.candidates)?.content)?.parts)
            .map((part) => (part.thought === true && typeof part.text === "string" ? part.text : ""))
            .join("");
    }
    return "";
}

function directStructuredObject(payload: Record<string, unknown>) {
    const hasProtocolEnvelope = Array.isArray(payload.choices) || Array.isArray(payload.output) || Array.isArray(payload.candidates);
    const values = hasProtocolEnvelope ? [payload.data, payload.result, payload.response] : [payload, payload.data, payload.result, payload.response];
    for (const value of values) {
        const argumentsText = jsonObjectArguments(value);
        if (argumentsText) return argumentsText;
    }
    return "";
}

function describeStructuredPayload(payload: Record<string, unknown>) {
    const choices = records(payload.choices);
    const message = record(choices[0]?.message);
    const output = records(payload.output);
    return {
        topLevelKeys: Object.keys(payload).slice(0, 16),
        choices: choices.length,
        messageKeys: message ? Object.keys(message).slice(0, 12) : [],
        toolCalls: records(message?.tool_calls).length,
        output: output.length,
        candidates: records(payload.candidates).length,
        resultTypes: ["data", "result", "response", "output_text"].map((key) => `${key}:${valueType(payload[key])}`),
    };
}

function valueType(value: unknown) {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    return typeof value;
}

function candidateScore(state: RuntimeState | undefined, now: number) {
    if (!state) return 10_000;
    if ((state.cooldownUntil || 0) > now) return 1_000_000 + (state.cooldownUntil || 0) - now;
    const total = state.successCount + state.failureCount;
    return (total ? state.failureCount / total : 0) * 100_000 + (state.averageLatencyMs || 10_000);
}

function recordTextSuccess(candidate: TextPlanningCandidate, protocol: TextPlanningProtocol, elapsedMs: number) {
    const key = runtimeKey(candidate);
    const current = states.get(key) || emptyState();
    states.set(key, {
        ...current,
        preferred: protocol,
        consecutiveFailures: 0,
        cooldownUntil: undefined,
        successCount: current.successCount + 1,
        averageLatencyMs: current.averageLatencyMs === undefined ? elapsedMs : Math.round(current.averageLatencyMs * 0.7 + elapsedMs * 0.3),
        lastSuccessAt: Date.now(),
    });
    recordChannelRuntimeSuccess(candidate.channelId, "text");
}

function recordTextFailure(candidate: TextPlanningCandidate, error: unknown) {
    const key = runtimeKey(candidate);
    const current = states.get(key) || emptyState();
    const consecutiveFailures = current.consecutiveFailures + 1;
    states.set(key, { ...current, consecutiveFailures, failureCount: current.failureCount + 1, cooldownUntil: Date.now() + FAILURE_COOLDOWN_MS * Math.min(4, consecutiveFailures), lastFailureAt: Date.now() });
    recordChannelRuntimeFailure(candidate.channelId, "text", error instanceof Error ? error.message : String(error || "文本规划失败"));
}

function emptyState(): RuntimeState {
    return { consecutiveFailures: 0, successCount: 0, failureCount: 0 };
}

function runtimeKey(candidate: TextPlanningCandidate) {
    return `${candidate.channelId}:${candidate.upstreamModel.toLowerCase()}`;
}

function safeUpstreamError(value: string, status: number) {
    const fallback =
        status === 401 || status === 403
            ? "文本模型渠道鉴权失败，请管理员检查密钥"
            : status === 413
              ? "提交给文本模型的内容过大，请减少单次分析内容后重试"
              : status === 429
                ? "文本模型渠道请求过于频繁，请稍后重试"
                : status >= 500
                  ? `文本模型渠道暂不可用（HTTP ${status}）`
                  : "文本模型调用失败";
    if (status === 413) return fallback;
    if (!value.trim() || /<!doctype\s+html|<html\b|<title>|<body\b|\bnginx\b|\bcloudflare\b/i.test(value)) return fallback;
    try {
        const payload = JSON.parse(value) as { msg?: unknown; error?: unknown };
        const error = payload.error && typeof payload.error === "object" ? (payload.error as { message?: unknown }) : undefined;
        return (
            [payload.msg, typeof payload.error === "string" ? payload.error : undefined, error?.message]
                .find((item): item is string => typeof item === "string" && Boolean(item.trim()))
                ?.trim()
                .slice(0, 300) || fallback
        );
    } catch {
        return value.trim().slice(0, 300) || fallback;
    }
}

function normalizePath(value: string) {
    return `/${value.trim().replace(/^\/+/, "")}`;
}

function records(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];
}

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function firstRecord(value: unknown) {
    return records(value)[0];
}

function jsonObjectArguments(value: unknown) {
    if (typeof value === "string") return extractJsonObjectText(value);
    const object = record(value);
    if (!object) return "";
    try {
        return extractJsonObjectText(JSON.stringify(object));
    } catch {
        return "";
    }
}

function textContent(value: unknown) {
    if (typeof value === "string") return value.trim();
    return records(value)
        .map((item) => (typeof item.text === "string" ? item.text : ""))
        .join("")
        .trim();
}

function validArguments(input: StructuredTextRequest, argumentsText: string) {
    if (!input.validateArguments) return true;
    try {
        return input.validateArguments(argumentsText);
    } catch {
        return false;
    }
}

function retryableStatus(status: number) {
    return status === 408 || status === 425 || status === 429 || status >= 500;
}

function shouldFallbackFromNativeTool(error: unknown, request: ProtocolRequest) {
    return request.variant === "tool" && error instanceof TextPlanningRequestError && (error.reason === "invalid-structure" || error.status === 400 || error.status === 422);
}

function shouldRepairStructuredResponse(error: unknown, request: ProtocolRequest) {
    return request.variant === "json" && error instanceof TextPlanningRequestError && error.reason === "invalid-structure";
}

function shouldFallbackFromStream(error: unknown) {
    return error instanceof TextPlanningRequestError && [400, 404, 405, 415, 422, 501].includes(error.status);
}

function isTimeoutError(error: unknown) {
    return error instanceof Error && (error.name === "TimeoutError" || /timeout|timed out/i.test(error.message));
}

function geminiFunctionDeclaration(tool: TextPlanningTool) {
    const { strict: _strict, ...declaration } = tool;
    return declaration;
}

function chatMessage({ images, ...message }: PlanningMessage) {
    if (!images?.length) return message;
    return { ...message, content: [{ type: "text", text: message.content }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] };
}

function responsesMessage({ images, ...message }: PlanningMessage) {
    if (!images?.length) return message;
    return { ...message, content: [{ type: "input_text", text: message.content }, ...images.map((url) => ({ type: "input_image", image_url: url }))] };
}

/** Gemini 只接受内联数据：data: 地址转 inlineData，其他地址跳过。 */
function geminiImageParts(images?: string[]) {
    return (images || []).flatMap((url) => {
        const match = /^data:([^;,]+);base64,(.+)$/u.exec(url);
        return match ? [{ inlineData: { mimeType: match[1], data: match[2] } }] : [];
    });
}

/* ------------------------------------------------------------------------------------------------
 * 多轮规划（ReAct）单步请求：一次请求可下发多个函数工具，模型返回若干工具调用；上一轮的工具调用与工具结果
 * 按各协议的原生多轮消息格式回灌（chat: assistant.tool_calls + role=tool；responses: function_call +
 * function_call_output；gemini: functionCall + functionResponse）。custom 协议没有工具消息，调用方降级为单轮。
 * ---------------------------------------------------------------------------------------------- */

/** signature：Gemini 思考模式下 functionCall part 附带的 thoughtSignature，下一轮必须原样带回，否则上游会拒绝。 */
export type PlanningToolCall = { id: string; name: string; arguments: string; signature?: string };
/** 多轮规划消息：assistant 可带 toolCalls；role=tool 的消息用 toolCallId / toolName 关联到对应调用。 */
export type PlanningStepMessage = PlanningMessage & { toolCalls?: PlanningToolCall[]; toolCallId?: string; toolName?: string };
export type PlanningStepRequest = Pick<StructuredTextRequest, "origin" | "cookie" | "candidate" | "headers" | "signal" | "stream" | "onStreamStart" | "onReasoningDelta" | "onInvalidResponse"> & {
    messages: PlanningStepMessage[];
    tools: TextPlanningTool[];
    /** 只允许调用这个工具（超出观察轮数时强制给出最终计划）；不填则「必须调用任一工具」。 */
    forceTool?: string;
    /** 结束工具名（create_agent_plan）：网关忽略工具、直接在正文返回 JSON 对象时视为对它的调用。 */
    finalTool: string;
    /** 某个工具调用参数的原始增量（按 callKey 区分并行调用）。 */
    onToolArgumentsDelta?: (callKey: string, name: string, delta: string) => void;
    /** 模型这一步在工具调用之外输出的正文增量（「我先看看画布」这类对用户说的话）；不含推理。 */
    onContentDelta?: (delta: string) => void;
};
export type PlanningStepResult = { calls: PlanningToolCall[]; content: string; headers: Headers; protocol: TextPlanningProtocol; elapsedMs: number; transport: "stream" | "complete"; fallbackReason?: string; usage?: TokenUsage };

/** 该候选能否做多轮工具消息；custom 协议不能（返回原因），其余返回 undefined。 */
export function planningStepUnsupportedReason(candidate: TextPlanningCandidate) {
    try {
        const resolved = resolveTextProtocol({ model: candidate.upstreamModel, apiFormat: candidate.channel.apiFormat, advancedConfig: candidate.channel.advancedConfig, throughSystemProxy: true });
        if (resolved.kind === "custom") return "custom 协议没有原生工具消息，规划降级为单轮";
        // 系统代理把 chat 适配成 Gemini / Claude 原生协议时不转发 tool_calls / role=tool 消息。
        if (resolved.providerKind !== resolved.kind) return `${resolved.providerKind} 原生协议经代理适配，不支持多轮工具消息，规划降级为单轮`;
        return undefined;
    } catch (error) {
        return error instanceof Error ? error.message : "文本协议配置无效";
    }
}

/** 上游明确拒绝工具参数（400/404/405/415/422/501）或返回无法识别的结构：调用方可降级为单轮 JSON 规划。 */
export function isPlanningStepUnsupportedError(error: unknown) {
    return error instanceof TextPlanningRequestError && (error.reason === "invalid-structure" || [400, 404, 405, 415, 422, 501].includes(error.status));
}

export async function requestPlanningStep(rawInput: PlanningStepRequest): Promise<PlanningStepResult> {
    const input = withThinkingVisibility(rawInput);
    const startedAt = Date.now();
    try {
        const request = planningStepProtocolRequest(input, input.stream === true);
        try {
            return await performPlanningStep(input, request, startedAt);
        } catch (error) {
            if (!request.stream || !shouldFallbackFromStream(error)) throw error;
            const fallback = await performPlanningStep(input, planningStepProtocolRequest(input, false), startedAt);
            return { ...fallback, fallbackReason: error instanceof Error ? error.message : "上游不支持流式规划" };
        }
    } catch (error) {
        if (!input.signal?.aborted) recordTextFailure(input.candidate, error);
        throw error;
    }
}

async function performPlanningStep(input: PlanningStepRequest, request: ProtocolRequest, startedAt: number): Promise<PlanningStepResult> {
    const response = await requestTextProtocol(input, request);
    if (!response.ok) {
        const raw = await response.text();
        throw new TextPlanningRequestError(safeUpstreamError(raw, response.status), response.status, retryableStatus(response.status));
    }
    if (request.stream) await input.onStreamStart?.(response.headers);
    const accumulator = createStepAccumulator(request.protocol, input);
    const usageScanner = createTokenUsageScanner();
    if (request.stream && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let pending = "";
        const consume = (flush: boolean) => {
            const lines = pending.split(/\r?\n/);
            pending = flush ? "" : lines.pop() || "";
            lines.forEach((line) => {
                accumulator.line(line);
                usageScanner.line(line);
            });
        };
        while (true) {
            const next = await reader.read();
            if (next.done) {
                pending += decoder.decode();
                consume(true);
                break;
            }
            pending += decoder.decode(next.value, { stream: true });
            consume(false);
        }
    } else {
        const raw = (await response.text()).replace(/^\uFEFF/u, "").trim();
        let payload: Record<string, unknown> | undefined;
        try {
            payload = record(JSON.parse(raw));
        } catch {
            // 流式被网关改成整段 SSE 文本返回：按行解析。
            raw.split(/\r?\n/).forEach((line) => {
                accumulator.line(line);
                usageScanner.line(line);
            });
        }
        if (payload) {
            accumulator.payload(payload);
            usageScanner.payload(payload);
        }
    }
    const { calls, content } = accumulator.result();
    if (!calls.length) {
        // 网关忽略了工具定义、直接在正文返回计划 JSON：视为对结束工具的调用。
        const json = extractJsonObjectText(content);
        if (json) {
            input.onToolArgumentsDelta?.("content", input.finalTool, json);
            calls.push({ id: "content", name: input.finalTool, arguments: json });
        }
    }
    if (!calls.length) {
        await input.onInvalidResponse?.(response.headers);
        throw new TextPlanningRequestError(`文本模型没有返回工具调用（协议：${request.protocol}）`, 502, false, "invalid-structure", "missing-structured-result");
    }
    const elapsedMs = Date.now() - startedAt;
    recordTextSuccess(input.candidate, request.protocol, elapsedMs);
    const usage = usageScanner.result();
    return { calls, content, headers: response.headers, protocol: request.protocol, elapsedMs, transport: request.stream ? "stream" : "complete", ...(usage ? { usage } : {}) };
}

function planningStepProtocolRequest(input: PlanningStepRequest, requestedStream: boolean): ProtocolRequest {
    const resolved = resolveTextProtocol({ model: input.candidate.upstreamModel, apiFormat: input.candidate.channel.apiFormat, advancedConfig: input.candidate.channel.advancedConfig, throughSystemProxy: true });
    if (resolved.kind === "custom") throw new TextPlanningRequestError("custom 协议不支持多轮工具消息", 501, false);
    const modelStreaming = resolveChannelModelConfig(input.candidate.channel.advancedConfig, input.candidate.upstreamModel)?.streaming;
    const streaming = modelStreaming || input.candidate.channel.advancedConfig?.streaming;
    const hasExplicitStreamPath = Boolean(streaming?.path?.trim());
    const streamEnabled = streaming?.enabled === true || (streaming?.enabled !== false && resolved.kind !== "gemini");
    const stream = requestedStream && streamEnabled && (resolved.kind === "chat" || resolved.kind === "responses" || hasExplicitStreamPath);
    const model = input.candidate.upstreamModel;
    const thinking = resolvePlanningThinking(input.candidate);
    const geminiThinking = geminiThinkingConfig(thinking);
    const allowed = input.forceTool ? input.tools.filter((tool) => tool.name === input.forceTool) : input.tools;
    if (resolved.kind === "responses") {
        return {
            protocol: "responses",
            variant: "steps",
            path: stream ? streaming?.path || resolved.path : resolved.path,
            body: {
                model,
                input: input.messages.flatMap(responsesStepItems),
                tools: input.tools.map((tool) => ({ type: "function", ...tool })),
                tool_choice: input.forceTool ? { type: "function", name: input.forceTool } : "required",
                ...responsesReasoningFields(thinking),
                ...(stream ? { stream: true } : {}),
            },
            ...(stream ? { stream: true, streamFormat: "sse" as const } : {}),
        };
    }
    if (resolved.kind === "gemini") {
        const path = interpolateModelPath(stream ? streaming?.path || resolved.path : resolved.path, model) || `/models/${encodeURIComponent(model.replace(/^models\//, ""))}:generateContent`;
        const systemText = input.messages
            .filter((message) => message.role === "system")
            .map((message) => message.content)
            .join("\n\n");
        return {
            protocol: "gemini",
            variant: "steps",
            path,
            body: {
                contents: geminiStepContents(input.messages),
                ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
                tools: [{ functionDeclarations: input.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: geminiSchema(tool.parameters) })) }],
                toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: allowed.map((tool) => tool.name) } },
                ...(geminiThinking ? { generationConfig: geminiThinking } : {}),
                ...(stream ? { stream: true } : {}),
            },
            ...(stream ? { stream: true, streamFormat: streaming?.format || ("ndjson" as const) } : {}),
        };
    }
    return {
        protocol: "chat",
        variant: "steps",
        path: stream ? streaming?.path || resolved.path : resolved.path,
        body: {
            model,
            messages: input.messages.map(chatStepMessage),
            tools: input.tools.map((tool) => ({ type: "function", function: tool })),
            tool_choice: input.forceTool ? { type: "function", function: { name: input.forceTool } } : "required",
            ...chatReasoningFields(thinking),
            ...(stream ? { stream: true } : {}),
        },
        ...(stream ? { stream: true, streamFormat: streaming?.format || ("sse" as const) } : {}),
    };
}

function chatStepMessage(message: PlanningStepMessage) {
    if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId || "", content: message.content };
    if (message.role === "assistant" && message.toolCalls?.length) {
        return { role: "assistant", content: message.content || null, tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })) };
    }
    const { toolCalls: _toolCalls, toolCallId: _toolCallId, toolName: _toolName, ...plain } = message;
    return chatMessage(plain);
}

function responsesStepItems(message: PlanningStepMessage): Array<Record<string, unknown>> {
    if (message.role === "tool") return [{ type: "function_call_output", call_id: message.toolCallId || "", output: message.content }];
    if (message.role === "assistant" && message.toolCalls?.length) {
        return [...(message.content ? [{ role: "assistant", content: message.content }] : []), ...message.toolCalls.map((call) => ({ type: "function_call", call_id: call.id, name: call.name, arguments: call.arguments }))];
    }
    const { toolCalls: _toolCalls, toolCallId: _toolCallId, toolName: _toolName, ...plain } = message;
    return [responsesMessage(plain)];
}

/** Gemini：assistant 工具调用 → model.functionCall；连续的工具结果合并为一个 user 轮的多个 functionResponse。 */
function geminiStepContents(messages: PlanningStepMessage[]) {
    const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
    for (const message of messages) {
        if (message.role === "system") continue;
        if (message.role === "assistant" && message.toolCalls?.length) {
            contents.push({ role: "model", parts: [...(message.content ? [{ text: message.content }] : []), ...message.toolCalls.map((call) => ({ functionCall: { name: call.name, args: parseObject(call.arguments) }, ...(call.signature ? { thoughtSignature: call.signature } : {}) }))] });
            continue;
        }
        if (message.role === "tool") {
            const part = { functionResponse: { name: message.toolName || "", response: { content: message.content } } };
            const last = contents[contents.length - 1];
            if (last?.role === "user" && last.parts.every((item) => "functionResponse" in item)) last.parts.push(part);
            else contents.push({ role: "user", parts: [part] });
            continue;
        }
        contents.push({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }, ...geminiImageParts(message.images)] });
    }
    return contents;
}

/** Gemini 只支持 OpenAPI 子集：type 数组 → type + nullable，去掉 additionalProperties 与 enum 里的 null。 */
export function geminiSchema(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(geminiSchema);
    const source = record(schema);
    if (!source) return schema;
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
        if (key === "additionalProperties" || key === "strict") continue;
        if (key === "type" && Array.isArray(value)) {
            const types = value.filter((item) => item !== "null");
            output.type = types[0] || "string";
            if (types.length !== value.length) output.nullable = true;
            continue;
        }
        if (key === "enum" && Array.isArray(value)) {
            output.enum = value.filter((item) => item !== null);
            continue;
        }
        output[key] = key === "properties" ? Object.fromEntries(Object.entries(record(value) || {}).map(([name, child]) => [name, geminiSchema(child)])) : typeof value === "object" && value !== null ? geminiSchema(value) : value;
    }
    return output;
}

type StepCallDraft = { key: string; id: string; name: string; arguments: string; complete?: boolean; signature?: string };

/** 各协议的多轮工具调用解析：流式行与完整响应共用；推理增量与工具参数增量通过回调转发。 */
function createStepAccumulator(protocol: TextPlanningProtocol, input: PlanningStepRequest) {
    const calls = new Map<string, StepCallDraft>();
    let content = "";
    let geminiCount = 0;
    const reasoning = (delta: string) => {
        if (delta) input.onReasoningDelta?.(delta);
    };
    const appendContent = (delta: string) => {
        if (!delta) return;
        content += delta;
        input.onContentDelta?.(delta);
    };
    const call = (key: string, patch: { id?: string; name?: string }) => {
        const current = calls.get(key) || { key, id: "", name: "", arguments: "" };
        if (patch.id && !current.id) current.id = patch.id;
        if (patch.name && !current.name) current.name = patch.name;
        calls.set(key, current);
        return current;
    };
    const appendArguments = (draft: StepCallDraft, delta: string) => {
        if (!delta || draft.complete) return;
        draft.arguments += delta;
        if (draft.name) input.onToolArgumentsDelta?.(draft.key, draft.name, delta);
    };
    const replaceArguments = (draft: StepCallDraft, full: string) => {
        if (!full) return;
        if (full.startsWith(draft.arguments)) appendArguments(draft, full.slice(draft.arguments.length));
        else draft.arguments = full;
        draft.complete = true;
    };
    const chat = (message: Record<string, unknown> | undefined, streamed: boolean) => {
        if (!message) return;
        reasoning(chatReasoningText(message));
        records(message.tool_calls).forEach((item, position) => {
            const fn = record(item.function);
            const key = `chat-${Number.isInteger(item.index) ? item.index : position}`;
            const draft = call(key, { id: typeof item.id === "string" ? item.id : undefined, name: typeof fn?.name === "string" ? fn.name : undefined });
            const args = typeof fn?.arguments === "string" ? fn.arguments : fn?.arguments && typeof fn.arguments === "object" ? JSON.stringify(fn.arguments) : "";
            if (streamed) appendArguments(draft, args);
            else replaceArguments(draft, args);
        });
        appendContent(typeof message.content === "string" ? message.content : textContent(message.content));
    };
    const responsesItem = (item: Record<string, unknown> | undefined, outputIndex?: unknown) => {
        if (!item) return;
        if (item.type === "function_call") {
            const key = `resp-${typeof item.id === "string" ? item.id : String(outputIndex ?? item.call_id ?? calls.size)}`;
            const draft = call(key, { id: typeof item.call_id === "string" ? item.call_id : typeof item.id === "string" ? item.id : undefined, name: typeof item.name === "string" ? item.name : undefined });
            if (typeof item.arguments === "string" && item.arguments) replaceArguments(draft, item.arguments);
        }
    };
    const gemini = (payload: Record<string, unknown>) => {
        const parts = records(record(firstRecord(payload.candidates)?.content)?.parts);
        for (const part of parts) {
            if (part.thought === true && typeof part.text === "string") reasoning(part.text);
            else if (typeof part.text === "string") appendContent(part.text);
            const fn = record(part.functionCall);
            if (fn && typeof fn.name === "string") {
                geminiCount += 1;
                const draft = call(`gemini-${geminiCount}`, { id: typeof fn.id === "string" ? fn.id : undefined, name: fn.name });
                if (typeof part.thoughtSignature === "string" && part.thoughtSignature) draft.signature = part.thoughtSignature;
                replaceArguments(draft, JSON.stringify(record(fn.args) || {}));
            }
        }
    };
    const payload = (value: Record<string, unknown>) => {
        if (protocol === "chat") {
            const choice = firstRecord(value.choices);
            if (choice) chat(record(choice.delta) || record(choice.message), Boolean(record(choice.delta)));
            else if (Array.isArray(value.output)) records(value.output).forEach((item) => responsesItem(item));
            return;
        }
        if (protocol === "responses") {
            const type = typeof value.type === "string" ? value.type : "";
            if (type.endsWith(".delta") && typeof value.delta === "string") {
                if (isResponsesReasoningEvent(type)) reasoning(value.delta);
                else if (type.includes("function_call_arguments")) {
                    const key = `resp-${typeof value.item_id === "string" ? value.item_id : String(value.output_index ?? 0)}`;
                    appendArguments(call(key, {}), value.delta);
                } else if (type.includes("output_text")) appendContent(value.delta);
                return;
            }
            if (type === "response.function_call_arguments.done" && typeof value.arguments === "string") {
                replaceArguments(call(`resp-${typeof value.item_id === "string" ? value.item_id : String(value.output_index ?? 0)}`, {}), value.arguments);
                return;
            }
            if (type === "response.output_item.added" || type === "response.output_item.done") {
                responsesItem(record(value.item), value.output_index);
                return;
            }
            const response = record(value.response) || (Array.isArray(value.output) ? value : undefined);
            if (response) {
                const output = records(response.output);
                output.forEach((item) => responsesItem(item));
                if (!type) {
                    reasoning(readProtocolReasoning(response, "responses"));
                    const messageText = output.flatMap((item) => (item.type === "message" ? records(item.content).map((part) => (typeof part.text === "string" ? part.text : "")) : [])).join("");
                    appendContent(messageText || (typeof response.output_text === "string" ? response.output_text : ""));
                }
            }
            return;
        }
        if (protocol === "gemini") gemini(value);
    };
    return {
        line(line: string) {
            const trimmed = line.trim();
            const value = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
            if (!value || value === "[DONE]" || value.startsWith("event:") || value.startsWith(":")) return;
            try {
                const parsed = record(JSON.parse(value));
                if (parsed) payload(parsed);
            } catch {
                // 非 JSON 行（心跳 / 注释）跳过。
            }
        },
        payload,
        result() {
            const ordered = Array.from(calls.values()).filter((item) => item.name);
            return {
                calls: ordered.map((item, index) => ({ id: item.id || `call-${index + 1}`, name: item.name, arguments: item.arguments.trim() || "{}", ...(item.signature ? { signature: item.signature } : {}) })),
                content: content.trim(),
            };
        },
    };
}

function parseObject(value: string) {
    try {
        return record(JSON.parse(value)) || {};
    } catch {
        return {};
    }
}
