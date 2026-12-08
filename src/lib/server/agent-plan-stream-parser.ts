/**
 * create_agent_plan 参数的容错增量解析：模型流式吐出计划 JSON 时，每当 decisions / deliverables / canvasActions
 * 数组里的一个元素完整闭合，就把它交给 onItem（只用于「计划逐条显示」的草稿，不应用任何画布操作）。
 *
 * - 只跟踪字符串 / 转义 / 括号层级，不做完整 JSON 解析；元素闭合后对该片段单独 JSON.parse，失败即跳过。
 * - 输入可以是任意切分的增量（甚至半个转义序列），也可以带前缀噪声（如 ```json）：从第一个 `{` 开始。
 * - 截断（流中断）时未闭合的元素不会产出；根对象闭合后忽略后续内容。
 */

export type AgentPlanDraftKind = "decision" | "deliverable" | "canvasAction";
export type AgentPlanDraftItem = { kind: AgentPlanDraftKind; index: number; type?: string; title: string };

const TARGET_KEYS: Record<string, AgentPlanDraftKind> = { decisions: "decision", deliverables: "deliverable", canvasActions: "canvasAction" };
const TITLE_LIMIT = 80;

type Frame = { kind: "object" | "array"; expectKey: boolean; key?: string; count: number };

export function createIncrementalPlanParser(onItem: (item: AgentPlanDraftItem) => void) {
    let buffer = "";
    let cursor = 0;
    let started = false;
    let finished = false;
    let inString = false;
    let escape = false;
    let stringStart = -1;
    let lastString = "";
    const stack: Frame[] = [];
    let elementStart = -1;
    let elementKind: AgentPlanDraftKind | undefined;
    let elementIndex = 0;

    const emit = (text: string) => {
        if (!elementKind) return;
        try {
            const value = JSON.parse(text) as unknown;
            const item = agentPlanDraftItem(elementKind, elementIndex, value);
            if (item) onItem(item);
        } catch {
            // 片段不是合法 JSON（模型输出有误）：草稿跳过该条，最终计划仍以服务端校验为准。
        }
    };

    const step = (char: string, position: number) => {
        if (inString) {
            if (escape) escape = false;
            else if (char === "\\") escape = true;
            else if (char === '"') {
                inString = false;
                lastString = stringStart >= 0 ? safeString(buffer.slice(stringStart, position + 1)) : "";
            }
            return;
        }
        const top = stack[stack.length - 1];
        if (char === '"') {
            inString = true;
            stringStart = position;
            return;
        }
        if (char === ":") {
            if (top?.kind === "object" && top.expectKey) {
                top.expectKey = false;
                top.key = lastString;
            }
            return;
        }
        if (char === ",") {
            if (top?.kind === "object") top.expectKey = true;
            return;
        }
        if (char === "{" || char === "[") {
            // 根对象的直接子数组：decisions / deliverables / canvasActions 的元素从深度 2 开始。
            if (char === "{" && stack.length === 2 && stack[0]!.kind === "object" && top?.kind === "array" && top.key && TARGET_KEYS[top.key]) {
                elementStart = position;
                elementKind = TARGET_KEYS[top.key];
                elementIndex = top.count;
            }
            const key = top?.kind === "object" ? top.key : undefined;
            stack.push({ kind: char === "{" ? "object" : "array", expectKey: char === "{", key, count: 0 });
            return;
        }
        if (char === "}" || char === "]") {
            stack.pop();
            const parent = stack[stack.length - 1];
            if (parent?.kind === "array") parent.count += 1;
            if (char === "}" && stack.length === 2 && elementStart >= 0) {
                emit(buffer.slice(elementStart, position + 1));
                elementStart = -1;
                elementKind = undefined;
            }
            if (!stack.length) finished = true;
            return;
        }
    };

    return {
        /** 追加一段增量文本。 */
        push(delta: string) {
            if (finished || !delta) return;
            buffer += delta;
            for (; cursor < buffer.length && !finished; cursor += 1) {
                const char = buffer[cursor]!;
                if (!started) {
                    if (char !== "{") continue;
                    started = true;
                    stack.push({ kind: "object", expectKey: true, count: 0 });
                    continue;
                }
                step(char, cursor);
            }
        },
        get finished() {
            return finished;
        },
    };
}

/** 把一个完整的计划元素转成草稿展示条目（类型 + 标题/提示词前 80 字 + 序号）；结构不对时返回 undefined。 */
export function agentPlanDraftItem(kind: AgentPlanDraftKind, index: number, value: unknown, nodeTitle?: (id: string) => string | undefined): AgentPlanDraftItem | undefined {
    const item = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    if (!item) return undefined;
    if (kind === "decision") {
        const label = text(item.label);
        const choice = text(item.value);
        if (!label && !choice) return undefined;
        return { kind, index, title: clip(label && choice ? `${label}：${choice}` : label || choice) };
    }
    if (kind === "deliverable") {
        const title = text(item.title) || text(item.prompt);
        const type = text(item.type);
        if (!title && !type) return undefined;
        return { kind, index, ...(type ? { type } : {}), title: clip(title || type) };
    }
    const action = text(item.action);
    if (!action) return undefined;
    const nodeIds = Array.isArray(item.nodeIds) ? item.nodeIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())).slice(0, 6) : [];
    // 节点用画布上显示的名称（删除确认要求模型逐个写出 confirmNodeTitles），没有时按快照解析，最后才退回短 ID（n2）。
    const confirmTitles = Array.isArray(item.confirmNodeTitles) ? item.confirmNodeTitles.filter((title): title is string => typeof title === "string" && Boolean(title.trim())).slice(0, 6) : [];
    const nodeNames = confirmTitles.length ? confirmTitles.map((title) => `「${title.trim()}」`) : nodeIds.map((id) => (nodeTitle?.(id) ? `「${nodeTitle(id)}」` : id));
    const named = action === "delete_nodes" || action === "move_nodes" || action === "group_nodes" || action === "arrange_nodes" || action === "read_nodes";
    const title = (named ? nodeNames.join("、") : "") || text(item.title) || text(item.content) || text(item.instruction) || nodeNames.join("、") || [text(item.fromNodeId), text(item.toNodeId)].filter(Boolean).join(" → ") || (action === "arrange_nodes" ? "整理全部节点" : "");
    return { kind, index, type: action, title: clip(title) };
}

function safeString(literal: string) {
    try {
        const value = JSON.parse(literal) as unknown;
        return typeof value === "string" ? value : "";
    } catch {
        return "";
    }
}

function text(value: unknown) {
    return typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
}

function clip(value: string) {
    const chars = Array.from(value);
    return chars.length > TITLE_LIMIT ? `${chars.slice(0, TITLE_LIMIT - 1).join("")}…` : value;
}

/**
 * 从流式到达的计划 JSON 里逐字取出顶层某个字符串字段（默认 reply），边到边交给 onDelta：
 * 用户在计划 JSON 还没写完时就能看到回复（不必等整个计划校验完再在前端打字）。
 *
 * - 只认根对象的直接字段（嵌套对象里同名的 reply 不算）；字段值不是字符串时什么都不输出。
 * - 转义按 JSON 规则解码，半个转义序列 / 半个 \uXXXX / 代理对跨增量都能正确拼接。
 * - 字段值结束（遇到未转义的引号）后不再输出；push 返回本次输出的文本，便于测试。
 */
export function createJsonStringFieldStreamer(field: string, onDelta: (delta: string) => void) {
    let started = false;
    let done = false;
    let depth = 0;
    let inString = false;
    let escape = false;
    let unicode = "";
    let highSurrogate = "";
    let expectKey = false;
    let capturingKey = false;
    let key = "";
    let lastKey = "";
    let streaming = false;
    let full = "";

    const push = (chunk: string) => {
        if (done || !chunk) return "";
        let out = "";
        const emit = (text: string) => {
            if (!text) return;
            if (highSurrogate) {
                text = highSurrogate + text;
                highSurrogate = "";
            }
            const last = text.charCodeAt(text.length - 1);
            if (last >= 0xd800 && last <= 0xdbff) {
                highSurrogate = text.slice(-1);
                text = text.slice(0, -1);
            }
            out += text;
        };
        for (const char of chunk) {
            if (done) break;
            if (!started) {
                if (char === "{") {
                    started = true;
                    depth = 1;
                    expectKey = true;
                }
                continue;
            }
            if (inString) {
                if (unicode) {
                    unicode += char;
                    if (unicode.length === 5) {
                        const code = Number.parseInt(unicode.slice(1), 16);
                        const decoded = Number.isFinite(code) ? String.fromCharCode(code) : "";
                        if (streaming) emit(decoded);
                        else if (capturingKey) key += decoded;
                        unicode = "";
                    }
                    continue;
                }
                if (escape) {
                    escape = false;
                    if (char === "u") {
                        unicode = "u";
                        continue;
                    }
                    const decoded = char === "n" ? "\n" : char === "t" ? "\t" : char === "r" ? "\r" : char === "b" ? "\b" : char === "f" ? "\f" : char;
                    if (streaming) emit(decoded);
                    else if (capturingKey) key += decoded;
                    continue;
                }
                if (char === "\\") {
                    escape = true;
                    continue;
                }
                if (char === '"') {
                    inString = false;
                    if (streaming) {
                        streaming = false;
                        done = true;
                        break;
                    }
                    if (capturingKey) {
                        capturingKey = false;
                        lastKey = key;
                    }
                    continue;
                }
                if (streaming) emit(char);
                else if (capturingKey) key += char;
                continue;
            }
            if (char === '"') {
                inString = true;
                if (depth === 1 && expectKey) {
                    capturingKey = true;
                    key = "";
                } else if (depth === 1 && !expectKey && lastKey === field) {
                    streaming = true;
                }
                continue;
            }
            if (char === "{" || char === "[") {
                depth += 1;
                continue;
            }
            if (char === "}" || char === "]") {
                depth -= 1;
                if (depth <= 0) done = true;
                continue;
            }
            if (depth !== 1) continue;
            if (char === ":") expectKey = false;
            else if (char === ",") {
                expectKey = true;
                lastKey = "";
            }
        }
        if (out) {
            full += out;
            onDelta(out);
        }
        return out;
    };
    return {
        push,
        /** 到目前为止输出的全部文本。 */
        text: () => full,
        /** 字段值已经完整结束。 */
        finished: () => done && !streaming,
    };
}
