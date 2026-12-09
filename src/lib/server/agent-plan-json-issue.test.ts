import { describe, expect, it } from "vitest";

import { agentPlanJsonIssue } from "./agent-plan-semantics";

describe("agentPlanJsonIssue", () => {
    it("被截断的计划 JSON 返回一条可修复的问题，完整 JSON 与非 JSON 文本不算", () => {
        expect(agentPlanJsonIssue('{"intent":"generation","deliverables":[{"id":"a"}')).toMatchObject({ path: "$", code: "invalid" });
        expect(agentPlanJsonIssue('{"intent":"generation"}')).toBeUndefined();
        expect(agentPlanJsonIssue("你好")).toBeUndefined();
    });
});
