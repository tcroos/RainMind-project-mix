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
export function agentPlanDraftItem(kind: AgentPlanDraftKind, index: number, value: unknown): AgentPlanDraftItem | undefined {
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
    const title = text(item.title) || text(item.content) || text(item.instruction) || nodeIds.join("、") || [text(item.fromNodeId), text(item.toNodeId)].filter(Boolean).join(" → ") || (action === "arrange_nodes" ? "整理全部节点" : "");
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
