import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_UPSTREAM_LOG_MAX_CHARS, agentUpstreamExcerpt, buildAgentUpstreamLogLine, logAgentUpstreamRaw } from "./agent-run-upstream-log";

describe("agent upstream raw log", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("keeps short raw text and truncates long text with its total length", () => {
        expect(agentUpstreamExcerpt("  {\n \"a\": 1 }  ")).toBe('{ "a": 1 }');
        const long = "x".repeat(800);
        expect(agentUpstreamExcerpt(long)).toMatch(/^x{500}…（共 800 字，已截断）$/);
    });

    it("writes run, stage, channel, model and the raw excerpt as one JSON line", () => {
        const line = JSON.parse(buildAgentUpstreamLogLine({ runId: "run-1", stage: "plan_invalid", channelId: "ch", upstreamModel: "m", protocol: "chat", elapsedMs: 12, raw: "y".repeat(AGENT_UPSTREAM_LOG_MAX_CHARS + 10), error: "bad" }));
        expect(line).toMatchObject({ runId: "run-1", stage: "plan_invalid", channelId: "ch", upstreamModel: "m", protocol: "chat", elapsedMs: 12, error: "bad" });
        expect(line.raw.startsWith("y".repeat(AGENT_UPSTREAM_LOG_MAX_CHARS))).toBe(true);
        expect(line.raw).toContain("已截断");
    });

    it("skips empty entries and can be switched off", () => {
        const sink = vi.fn();
        logAgentUpstreamRaw({ runId: "r", stage: "candidate_failed", channelId: "c", upstreamModel: "m" }, sink);
        expect(sink).not.toHaveBeenCalled();
        vi.stubEnv("VOZEB_PRO_AGENT_UPSTREAM_LOG", "0");
        logAgentUpstreamRaw({ runId: "r", stage: "candidate_failed", channelId: "c", upstreamModel: "m", error: "boom" }, sink);
        expect(sink).not.toHaveBeenCalled();
        vi.unstubAllEnvs();
        logAgentUpstreamRaw({ runId: "r", stage: "candidate_failed", channelId: "c", upstreamModel: "m", error: "boom" }, sink);
        expect(sink).toHaveBeenCalledOnce();
    });
});
