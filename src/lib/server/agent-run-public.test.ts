import { describe, expect, it } from "vitest";

import { publicAgentRun, publicAgentRunEvent } from "./agent-run-public";
import { AGENT_PLAN_SCHEMA_VERSION } from "./agent-run-audit";

describe("publicAgentRun", () => {
    it("exposes only user-facing Run and task fields", () => {
        const publicRun = publicAgentRun({
            id: "run",
            userId: "user-secret",
            conversationId: "conversation",
            clientRequestId: "request-secret",
            surface: "chat",
            inputMessageId: "input",
            assistantMessageId: "assistant",
            prompt: "@图片1 用户原始需求",
            publicPrompt: "图片1 用户原始需求",
            snapshot: { private: true },
            referencedAssetIds: ["asset-one"],
            selectedSkillIds: ["skill-one"],
            requestedModelIds: ["video-pro"],
            assetIds: ["result-one"],
            status: "failed",
            executionId: "execution-secret",
            tasks: [
                {
                    id: "video",
                    title: "视频",
                    type: "video",
                    model: "video-pro",
                    prompt: "电影感海边日落运镜，人物动作自然流畅\n\n以下为内部执行上下文，只用于理解连续创作关系和指代；当前用户需求优先：\n内部执行提示词-secret",
                    count: 1,
                    ratio: "16:9",
                    quality: "2160",
                    seconds: 60,
                    generateAudio: false,
                    watermark: true,
                    dependencies: [],
                    status: "failed",
                    attempts: 1,
                    taskId: "child-secret",
                    childTasks: [{ id: "child-secret", status: "failed", attempt: 1, result: { raw: "secret" } }],
                    result: { raw: "secret" },
                    error: "生成失败",
                },
            ],
            foundation: { complexity: "simple", brief: { objective: "secret" }, direction: { summary: "secret" } },
            plannerAudit: {
                schemaVersion: AGENT_PLAN_SCHEMA_VERSION,
                mode: "model",
                logicalModelId: "planner-secret",
                channelId: "channel-secret",
                upstreamModel: "upstream-secret",
                protocol: "chat",
                pointsCost: 2,
                skills: [
                    {
                        id: "skill-one",
                        name: "Skill",
                        description: "secret-skill-description",
                        plannerSummary: "secret-skill-summary",
                        instructions: "secret-skill-instructions",
                        enabled: true,
                        keywords: ["secret-keyword"],
                        workspaces: ["image"],
                        action: "generate",
                        requiresReference: false,
                        defaultConfig: { quality: "secret-quality" },
                        sourceCommit: "commit-secret",
                    },
                ],
            },
            review: { mode: "visual", status: "needs_revision", summary: "secret", issues: [], retryTaskIds: [] },
            reviewed: true,
            cancellation: { requestedAt: 1, pendingChildTaskIds: ["child-secret"], lastError: "secret" },
            failure: "internal-failure-secret",
            failureStage: "planning",
            candidateFailures: [{ channelId: "channel-failure-secret", upstreamModel: "model-failure-secret", error: "candidate-failure-secret" }],
            createdAt: 1,
            updatedAt: 2,
        });
        const serialized = JSON.stringify(publicRun);

        expect(publicRun).toMatchObject({
            prompt: "图片1 用户原始需求",
            cancellation: { pendingCount: 1 },
            tasks: [{ id: "video", model: "video-pro", optimizedPrompt: "电影感海边日落运镜，人物动作自然流畅", seconds: 60, generateAudio: false, watermark: true, status: "failed" }],
        });
        expect(serialized).not.toContain("内部执行提示词-secret");
        expect(serialized).not.toContain("@图片1");
        expect(serialized).not.toContain("execution-secret");
        expect(serialized).not.toContain("child-secret");
        expect(serialized).not.toContain("user-secret");
        expect(serialized).not.toContain("request-secret");
        expect(serialized).not.toContain('"foundation"');
        expect(serialized).not.toContain("planner-secret");
        expect(serialized).not.toContain("commit-secret");
        expect(serialized).not.toContain("secret-skill-instructions");
        expect(serialized).not.toContain('"review"');
        expect(serialized).not.toContain('"result"');
        expect(serialized).not.toContain("internal-failure-secret");
        expect(serialized).not.toContain("channel-failure-secret");
        expect(serialized).not.toContain("candidate-failure-secret");
    });

    it("exposes only the review suggestion (summary + up to 3 issue messages) and never internal correction fields", () => {
        const review = {
            mode: "visual",
            status: "needs_revision",
            score: 62,
            summary: "整体风格统一，但".repeat(40),
            issues: [
                { taskId: "task-secret", category: "brand", severity: "high", message: "第二张主色偏冷", correction: "correction-secret-1" },
                { category: "text", severity: "medium", message: "标题字号偏小", correction: "correction-secret-2" },
                { category: "layout", severity: "low", message: "留白不足" },
                { category: "extra", severity: "low", message: "第四条不应下发" },
            ],
            retryTaskIds: ["task-secret"],
        };
        const event = publicAgentRunEvent({ id: "1", runId: "run", type: "run.review.needs_revision", data: { review }, createdAt: 1 });
        const data = event.data as { summary: string; issues: Array<{ message: string }> };
        const serialized = JSON.stringify(event.data);

        expect(data.summary.length).toBeLessThanOrEqual(200);
        expect(data.issues).toEqual([{ message: "第二张主色偏冷" }, { message: "标题字号偏小" }, { message: "留白不足" }]);
        expect(serialized).not.toContain("correction");
        expect(serialized).not.toContain("task-secret");
        expect(serialized).not.toContain("score");
        expect(publicAgentRunEvent({ id: "2", runId: "run", type: "run.review.passed", data: { review: { summary: "secret" } }, createdAt: 1 }).data).toBeUndefined();
    });

    it("passes plan decisions (at most 6, reason clipped to 80 chars) with canvas.ops", () => {
        const decisions = Array.from({ length: 8 }, (_, index) => ({ label: `决策${index}`, value: `选择${index}`, reason: "理由".repeat(60), internal: "secret" }));
        const event = publicAgentRunEvent({ id: "3", runId: "run", type: "canvas.ops", data: { reply: "开始", ops: [], decisions }, createdAt: 1 });
        const data = event.data as { decisions: Array<{ label: string; value: string; reason?: string }> };

        expect(data.decisions).toHaveLength(6);
        expect(data.decisions[0]).toEqual({ label: "决策0", value: "选择0", reason: expect.any(String) });
        expect(data.decisions.every((item) => (item.reason || "").length <= 80)).toBe(true);
        expect(JSON.stringify(data)).not.toContain("secret");
        expect(publicAgentRun({ ...baseRun(), decisions: decisions.slice(0, 2) } as never).decisions).toHaveLength(2);
    });

    it("removes internal Canvas planning nodes from SSE events", () => {
        const event = publicAgentRunEvent({
            id: "2",
            runId: "run",
            type: "canvas.ops",
            data: {
                reply: "开始生成",
                ops: [
                    { type: "add_node", id: "brief-run", nodeType: "brief", metadata: { agentBrief: { objective: "secret" } } },
                    { type: "connect_nodes", fromNodeId: "brief-run", toNodeId: "task-run-0" },
                    { type: "add_node", id: "task-run-0", nodeType: "task", metadata: { prompt: "internal-secret", model: "image-pro" } },
                ],
            },
            createdAt: 1,
        });

        expect(event.data).toEqual({ reply: "开始生成", ops: [{ type: "add_node", id: "task-run-0", nodeType: "task", metadata: { model: "image-pro" } }] });
    });

    it("removes internal planning payloads from public SSE events", () => {
        expect(publicAgentRunEvent({ id: "event-one", runId: "run-one", type: "run.planning.context_ready", data: { promptJson: "secret" }, createdAt: 1 })).toMatchObject({ type: "run.planning.context_ready", data: undefined });
    });
});

function baseRun() {
    return {
        id: "run",
        userId: "user",
        conversationId: "c",
        clientRequestId: "r",
        surface: "canvas",
        inputMessageId: "i",
        assistantMessageId: "a",
        prompt: "p",
        referencedAssetIds: [],
        assetIds: [],
        status: "running",
        tasks: [],
        reviewed: false,
        createdAt: 1,
        updatedAt: 1,
    };
}

describe("规划过程事件公开层", () => {
    const event = (type: string, data: unknown) => ({ id: "7", runId: "run", type, data, createdAt: 1 });

    it("放行思考增量、工具步骤摘要与计划草稿，字段受白名单与长度限制", () => {
        expect(publicAgentRunEvent(event("run.planning.thinking", { text: "先看画布".repeat(800), round: 1, prompt: "系统提示词" })).data).toEqual({ text: "先看画布".repeat(800).slice(0, 2000), round: 1 });
        expect(publicAgentRunEvent(event("run.planning.tool_call", { id: "c1", name: "read_nodes", summary: "读取画布 3 个节点", arguments: '{"nodeIds":["n1"]}', round: 0 })).data).toEqual({
            id: "c1",
            name: "read_nodes",
            summary: "读取画布 3 个节点",
            round: 0,
        });
        expect(publicAgentRunEvent(event("run.planning.tool_result", { id: "c1", name: "read_nodes", summary: "已读取 3 个节点", ok: true, content: "节点原文……", round: 0 })).data).toEqual({
            id: "c1",
            name: "read_nodes",
            summary: "已读取 3 个节点",
            ok: true,
            round: 0,
        });
        expect(publicAgentRunEvent(event("run.planning.tool_call", { id: "c2", name: "internal_secret_tool", summary: "x" })).data).toMatchObject({ name: "tool" });
        expect(publicAgentRunEvent(event("run.planning.plan_item", { kind: "deliverable", index: 0, type: "image", title: "主".repeat(120), prompt: "完整提示词", model: "secret-model" })).data).toEqual({
            kind: "deliverable",
            index: 0,
            type: "image",
            title: `${"主".repeat(79)}…`,
        });
        expect(publicAgentRunEvent(event("run.planning.plan_item", { kind: "pointsCost", index: 0, title: "x" })).data).toBeUndefined();
        expect(publicAgentRunEvent(event("run.planning.plan_draft_reset", { reason: "final", items: [{ kind: "canvasAction", index: 0, type: "update_node", title: "改文案", content: "原文" }, { kind: "bad" }] })).data).toEqual({
            reason: "final",
            items: [{ kind: "canvasAction", index: 0, type: "update_node", title: "改文案" }],
        });
    });

    it("其余规划事件仍不下发 data（校验细节、计费、Skill 正文都不外泄）", () => {
        expect(publicAgentRunEvent(event("run.planning.repairing", { issues: [{ path: "$.x", message: "内部校验" }] })).data).toBeUndefined();
        expect(publicAgentRunEvent(event("run.planning.model_connected", { pointsCost: 1 })).data).toBeUndefined();
        expect(publicAgentRunEvent(event("run.planning.thinking", { text: "" })).data).toBeUndefined();
        const serialized = JSON.stringify(publicAgentRunEvent(event("run.planning.tool_result", { id: "c", name: "read_canvas", summary: "已浏览", ok: true, pointsCost: 3, pointsRecordId: "p", skillInstructions: "Skill 正文" })));
        expect(serialized).not.toContain("pointsCost");
        expect(serialized).not.toContain("Skill 正文");
    });
});

describe("插话 / 反问的公开形态", async () => {
    const { publicPendingQuestion, publicPlanningEventData } = await import("./agent-run-public");
    it("只下发白名单字段", () => {
        expect(publicPlanningEventData("run.planning.steer", { id: "s1", text: "改成竖版", status: "queued", internal: 1 })).toEqual({ status: "queued", id: "s1", text: "改成竖版" });
        expect(publicPlanningEventData("run.planning.steer", { ids: ["s1"], status: "applied", text: "不应出现" })).toEqual({ status: "applied", ids: ["s1"] });
        expect(publicPlanningEventData("run.planning.question", { id: "ask-1", status: "pending", questions: [{ id: "q1", question: "要几张？", options: ["1", "4"], secret: 1 }], expiresAt: 5 })).toEqual({ id: "ask-1", status: "pending", questions: [{ id: "q1", question: "要几张？", options: ["1", "4"] }], expiresAt: 5 });
        expect(publicPlanningEventData("run.planning.question", { id: "ask-1", status: "answered", answers: [{ id: "q1", answer: "4" }] })).toEqual({ id: "ask-1", status: "answered", answers: [{ id: "q1", answer: "4" }] });
    });
    it("publicPendingQuestion 取最近一个未回答且未超时的问题", () => {
        expect(publicPendingQuestion({ questions: [{ id: "a", questions: [{ id: "q1", question: "?" }], askedAt: 1, expiresAt: 2, answeredAt: 2 }] })).toBeUndefined();
        expect(publicPendingQuestion({ questions: [{ id: "b", questions: [{ id: "q1", question: "要几张？" }], askedAt: 1, expiresAt: 9 }] })).toEqual({ id: "b", questions: [{ id: "q1", question: "要几张？" }], expiresAt: 9 });
    });
});

describe("结构化提问与视频工作流的公开形态", () => {
    it("问题带候选说明 / 推荐 / 阶段 / 分镜；回答带 mode 与分镜镜数", async () => {
        const { publicPlanningEventData } = await import("./agent-run-public");
        const pending = publicPlanningEventData("run.planning.question", {
            id: "ask-1",
            status: "pending",
            questions: [{ id: "q1", question: "类型？", options: ["a", "b"], choices: [{ label: "a", description: "说明", recommended: true, secret: "x" }, { label: "b" }], multiSelect: true, stage: "direction", shots: [{ title: "开场", content: "街角", seconds: 4, internal: 1 }] }],
        });
        expect(pending).toMatchObject({ questions: [{ id: "q1", choices: [{ label: "a", description: "说明", recommended: true }, { label: "b" }], multiSelect: true, stage: "direction", stageLabel: "定方向", shots: [{ title: "开场", content: "街角", seconds: 4 }] }] });
        expect(JSON.stringify(pending)).not.toContain("secret");
        const answered = publicPlanningEventData("run.planning.question", { id: "ask-1", status: "answered", answers: [{ id: "q1", answer: "你来定", mode: "delegate" }, { id: "q2", answer: "确认分镜", shots: [{}, {}] }] });
        expect(answered).toMatchObject({ answers: [{ id: "q1", answer: "你来定", mode: "delegate" }, { id: "q2", answer: "确认分镜", shotCount: 2 }] });
    });
});
