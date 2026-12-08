/**
 * 上游文本调用的 token 用量解析（无依赖，供 text-planning-runtime 与 Agent 用量汇总共用）。
 * chat: usage.prompt_tokens/completion_tokens；responses: usage.input_tokens/output_tokens（流式在 response.completed 的 response.usage）；
 * gemini: usageMetadata.promptTokenCount/candidatesTokenCount(+thoughtsTokenCount)。
 */
export type TokenUsage = { inputTokens: number; outputTokens: number; estimated?: boolean };

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function count(...values: unknown[]) {
    for (const value of values) {
        const number = Number(value);
        if (Number.isFinite(number) && number >= 0) return Math.round(number);
    }
    return undefined;
}

/** 从一个上游响应（或流式事件）对象里读 usage；没有时返回 undefined。 */
export function readTokenUsage(payload: unknown): TokenUsage | undefined {
    const root = record(payload);
    if (!root) return undefined;
    const usage = record(root.usage) || record(record(root.response)?.usage);
    if (usage) {
        const input = count(usage.prompt_tokens, usage.input_tokens);
        const output = count(usage.completion_tokens, usage.output_tokens);
        if (input !== undefined || output !== undefined) return { inputTokens: input || 0, outputTokens: output || 0 };
    }
    const gemini = record(root.usageMetadata);
    if (gemini) {
        const input = count(gemini.promptTokenCount);
        const output = (count(gemini.candidatesTokenCount) || 0) + (count(gemini.thoughtsTokenCount) || 0);
        if (input !== undefined || output) return { inputTokens: input || 0, outputTokens: output };
    }
    return undefined;
}

/** 流式响应逐行扫描：保留最后一次出现的 usage（chat 在最后一个 chunk、responses 在 response.completed）。 */
export function createTokenUsageScanner() {
    let latest: TokenUsage | undefined;
    return {
        line(line: string) {
            const trimmed = line.trim();
            const value = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
            if (!value || value === "[DONE]" || !value.includes("sage")) return;
            try {
                latest = readTokenUsage(JSON.parse(value)) || latest;
            } catch {
                // 非 JSON 行（event: 行等）忽略
            }
        },
        payload(payload: unknown) {
            latest = readTokenUsage(payload) || latest;
        },
        result: () => latest,
    };
}

export function readTokenUsageFromRaw(raw: string) {
    const scanner = createTokenUsageScanner();
    raw.split(/\r?\n/u).forEach((line) => scanner.line(line));
    return scanner.result();
}

/** 按字符数估算 token：中日韩字符约 1 token/字，其余约 4 字符/token。 */
export function estimateTokenCount(text: string) {
    if (!text) return 0;
    const cjk = (text.match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/gu) || []).length;
    return Math.max(1, Math.round(cjk + (text.length - cjk) / 4));
}

