/**
 * Agent 规划上游原文日志：规划模型返回了不合规 / 无法解析的内容、或渠道调用失败时，把上游原文（截断）连同
 * runId、渠道、上游模型、阶段写进服务端日志，便于排查「模型到底回了什么」。
 *
 * - 只在失败 / 修复路径记录，成功路径不落原文（原文可能含用户创作内容）。
 * - 原文截到 AGENT_UPSTREAM_LOG_MAX_CHARS；`VOZEB_PRO_AGENT_UPSTREAM_LOG=0` 可整体关闭。
 */
export const AGENT_UPSTREAM_LOG_MAX_CHARS = 2000;
export const AGENT_UPSTREAM_EXCERPT_MAX_CHARS = 500;

export type AgentUpstreamLogStage = "plan_invalid" | "plan_repair_invalid" | "candidate_failed" | "observation_failed";

export type AgentUpstreamLogEntry = {
    runId: string;
    stage: AgentUpstreamLogStage;
    channelId: string;
    upstreamModel: string;
    protocol?: string;
    elapsedMs?: number;
    raw?: string;
    error?: string;
};

export function agentUpstreamExcerpt(value: unknown, max = AGENT_UPSTREAM_EXCERPT_MAX_CHARS) {
    const text = typeof value === "string" ? value : value === undefined || value === null ? "" : safeStringify(value);
    const compact = text.replace(/\s+/g, " ").trim();
    if (compact.length <= max) return compact;
    return `${compact.slice(0, max)}…（共 ${compact.length} 字，已截断）`;
}

export function agentUpstreamLogEnabled(env: Record<string, string | undefined> = process.env) {
    return env.VOZEB_PRO_AGENT_UPSTREAM_LOG !== "0";
}

export function buildAgentUpstreamLogLine(entry: AgentUpstreamLogEntry) {
    return JSON.stringify({
        runId: entry.runId,
        stage: entry.stage,
        channelId: entry.channelId,
        upstreamModel: entry.upstreamModel,
        ...(entry.protocol ? { protocol: entry.protocol } : {}),
        ...(Number.isFinite(entry.elapsedMs) ? { elapsedMs: entry.elapsedMs } : {}),
        ...(entry.error ? { error: agentUpstreamExcerpt(entry.error, AGENT_UPSTREAM_EXCERPT_MAX_CHARS) } : {}),
        ...(entry.raw ? { raw: agentUpstreamExcerpt(entry.raw, AGENT_UPSTREAM_LOG_MAX_CHARS) } : {}),
    });
}

export function logAgentUpstreamRaw(entry: AgentUpstreamLogEntry, log: (line: string) => void = (line) => console.warn(`[agent-upstream] ${line}`)) {
    if (!agentUpstreamLogEnabled()) return;
    if (!entry.raw && !entry.error) return;
    try {
        log(buildAgentUpstreamLogLine(entry));
    } catch {
        // 日志失败不能影响规划主流程。
    }
}

function safeStringify(value: unknown) {
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}
