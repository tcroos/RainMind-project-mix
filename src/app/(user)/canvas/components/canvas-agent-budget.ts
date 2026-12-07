/**
 * 画布 Agent「本次预算」：每个对话可以单独设一个积分上限，没设时用默认（按用户记在本机）。
 * 规划后预计花费超出预算，服务端会先停下请用户确认（run.budget_confirmation_required）。
 *
 * 对话上的取值：number = 本对话预算；null = 本对话明确不限；undefined = 跟随默认。
 */
const DEFAULT_KEY_PREFIX = "canvas-agent-budget-default:";
export const CANVAS_AGENT_BUDGET_PRESETS = [20, 50, 100, 200, 500] as const;
export const CANVAS_AGENT_BUDGET_MAX = 1_000_000;

export function normalizeCanvasAgentBudget(value: unknown): number | undefined {
    const number = Number(value);
    if (value === null || value === undefined || value === "" || !Number.isFinite(number) || number <= 0) return undefined;
    return Math.min(CANVAS_AGENT_BUDGET_MAX, Math.round(number * 100) / 100);
}

export function readCanvasAgentDefaultBudget(userId?: string): number | undefined {
    try {
        return normalizeCanvasAgentBudget(globalThis.localStorage?.getItem(`${DEFAULT_KEY_PREFIX}${userId || "anonymous"}`));
    } catch {
        return undefined;
    }
}

export function writeCanvasAgentDefaultBudget(value: number | undefined, userId?: string) {
    try {
        const key = `${DEFAULT_KEY_PREFIX}${userId || "anonymous"}`;
        const budget = normalizeCanvasAgentBudget(value);
        if (budget) globalThis.localStorage?.setItem(key, String(budget));
        else globalThis.localStorage?.removeItem(key);
    } catch {
        // 存储不可用：本次会话内仍按传入值生效
    }
}

/** 这一轮发给服务端的预算：对话设置优先，其次默认；不限时不传。 */
export function resolveCanvasAgentRunBudget(conversationBudget: number | null | undefined, defaultBudget: number | undefined): { budgetPoints?: number; budgetSource?: "conversation" | "default" } {
    if (conversationBudget === null) return {};
    const own = normalizeCanvasAgentBudget(conversationBudget);
    if (own) return { budgetPoints: own, budgetSource: "conversation" };
    const fallback = normalizeCanvasAgentBudget(defaultBudget);
    return fallback ? { budgetPoints: fallback, budgetSource: "default" } : {};
}

/** 输入框工具行上的简短标签。 */
export function canvasAgentBudgetLabel(conversationBudget: number | null | undefined, defaultBudget: number | undefined) {
    const resolved = resolveCanvasAgentRunBudget(conversationBudget, defaultBudget);
    return resolved.budgetPoints ? `预算 ${resolved.budgetPoints}` : "预算不限";
}
