import { describe, expect, it } from "vitest";

import { agentPlanRawIssues } from "./agent-plan-semantics";

describe("agentPlanRawIssues", () => {
    it("flags the empty fields that made a real deepseek flash plan fail", () => {
        const raw = JSON.stringify({
            intent: "generation",
            objective: "",
            reply: "",
            foundation: { brief: { objective: "" } },
            deliverables: [
                { id: "task-0", title: "创意简报", type: "text", promptStrategy: "keep", prompt: "", model: "deepseek-v4.1-flash-1017" },
                { id: "task-1", title: "门头海报", type: "image", promptStrategy: "optimize", prompt: "", model: ">>" },
            ],
        });
        const paths = agentPlanRawIssues(raw).map((issue) => issue.path);
        expect(paths).toContain("$.objective");
        expect(paths).toContain("$.deliverables[1].prompt");
        // model 为 ">>" 是非空字符串：仍交给既有兜底（回退默认模型），预检只拒绝空 model。
        expect(paths).not.toContain("$.deliverables[1].model");
    });

    it("accepts a complete plan", () => {
        const raw = JSON.stringify({
            intent: "generation",
            objective: "制作开业物料",
            reply: "我先做简报",
            deliverables: [{ id: "task-0", title: "门头海报", type: "image", promptStrategy: "optimize", prompt: "暖木色门头", model: "image-default" }],
        });
        expect(agentPlanRawIssues(raw)).toEqual([]);
    });

    it("allows an empty prompt when promptStrategy is keep", () => {
        const raw = JSON.stringify({
            intent: "generation",
            objective: "直接用原话",
            reply: "好",
            deliverables: [{ id: "task-0", title: "海报", type: "image", promptStrategy: "keep", prompt: "", model: "image-default" }],
        });
        expect(agentPlanRawIssues(raw)).toEqual([]);
    });

    it("does not require objective for a conversation plan", () => {
        const raw = JSON.stringify({ intent: "conversation", reply: "在的，你想聊什么？", deliverables: [] });
        expect(agentPlanRawIssues(raw)).toEqual([]);
    });

    it("keeps a non-empty but unknown model id so the existing fallback still applies", () => {
        const raw = JSON.stringify({
            intent: "generation",
            objective: "出图",
            reply: "好",
            deliverables: [{ id: "task-0", title: "海报", type: "image", promptStrategy: "optimize", prompt: "暖木色", model: "forged-upstream-model" }],
        });
        expect(agentPlanRawIssues(raw)).toEqual([]);
    });

    it("reports a truncated JSON argument as a repairable issue", () => {
        const issues = agentPlanRawIssues('{"intent":"generation","objective":"出图"');
        expect(issues).toHaveLength(1);
        expect(issues[0]?.code).toBe("invalid");
    });

    it("rejects an unknown deliverable type and an empty title", () => {
        const raw = JSON.stringify({
            intent: "generation",
            objective: "出图",
            reply: "好",
            deliverables: [{ id: "task-0", title: "", type: "hologram", promptStrategy: "optimize", prompt: "x", model: "image-default" }],
        });
        const paths = agentPlanRawIssues(raw).map((issue) => issue.path);
        expect(paths).toContain("$.deliverables[0].title");
        expect(paths).toContain("$.deliverables[0].type");
    });
});
