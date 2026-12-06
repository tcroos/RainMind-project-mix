import { describe, expect, it } from "vitest";
import type { CreativeReview } from "@/lib/creative-agent-contract";
import type { AgentRun, AgentRunTask } from "./agent-run-store";
import { MAX_REVIEW_CORRECTION_ROUNDS, REVIEW_CORRECTION_MARKER, planReviewCorrection, previousReviewForPlanner, stripReviewCorrection } from "./agent-run-review-correction";
import { publicAgentRunEvent } from "./agent-run-public";

function task(id: string, type: AgentRunTask["type"] = "image", patch: Partial<AgentRunTask> = {}): AgentRunTask {
    return { id, title: id, type, prompt: `生成${id}`, count: 1, dependencies: [], status: "completed", attempts: 1, taskId: `child-${id}`, taskIds: [`child-${id}`], childTasks: [{ id: `child-${id}`, status: "completed", attempt: 1 }], assetIds: [`asset-${id}`], result: { url: `https://cdn.test/${id}.png` }, ...patch };
}

const review: CreativeReview = {
    mode: "visual",
    status: "needs_revision",
    summary: "第一张主体偏移",
    issues: [{ taskId: "a", category: "构图", severity: "high", message: "主体偏移", correction: "主体居中" }],
    retryTaskIds: ["a"],
};

describe("planReviewCorrection", () => {
    it("resets only the flagged task with the correction appended and a fresh child identity", () => {
        const plan = planReviewCorrection({ surface: "chat", tasks: [task("a"), task("b")] }, review);
        expect(plan).toMatchObject({ taskIds: ["a"], round: 1 });
        const [a, b] = plan!.tasks;
        expect(a).toMatchObject({ id: "a", status: "ready", attempts: 1, prompt: `生成a${REVIEW_CORRECTION_MARKER}构图：主体居中` });
        expect(a?.taskId).toBeUndefined();
        expect(a?.childTasks).toBeUndefined();
        expect(a?.result).toBeUndefined();
        expect(b).toEqual(task("b"));
    });

    it("stops after the round limit and ignores passed reviews", () => {
        expect(planReviewCorrection({ surface: "chat", tasks: [task("a")], correctionRound: MAX_REVIEW_CORRECTION_ROUNDS }, review)).toBeUndefined();
        expect(planReviewCorrection({ surface: "chat", tasks: [task("a")] }, { ...review, status: "passed" })).toBeUndefined();
    });

    it("never redoes video or audio, and only images on the canvas", () => {
        const flagged = { ...review, retryTaskIds: ["v", "t", "s"] };
        expect(planReviewCorrection({ surface: "chat", tasks: [task("v", "video"), task("s", "audio")] }, flagged)).toBeUndefined();
        expect(planReviewCorrection({ surface: "canvas", tasks: [task("t", "text")] }, flagged)).toBeUndefined();
        expect(planReviewCorrection({ surface: "chat", tasks: [task("t", "text")] }, flagged)?.taskIds).toEqual(["t"]);
    });

    it("does not stack corrections on an already corrected prompt", () => {
        expect(stripReviewCorrection(`生成a${REVIEW_CORRECTION_MARKER}旧修正`)).toBe("生成a");
        const plan = planReviewCorrection({ surface: "chat", tasks: [task("a", "image", { prompt: `生成a${REVIEW_CORRECTION_MARKER}旧修正` })] }, review);
        expect(plan?.tasks[0]?.prompt).toBe(`生成a${REVIEW_CORRECTION_MARKER}构图：主体居中`);
    });
});

describe("previousReviewForPlanner", () => {
    const run = (id: string, createdAt: number, patch: Partial<AgentRun> = {}) => ({ id, status: "completed" as const, createdAt, tasks: [task("a")], review, ...patch });

    it("weaves the latest unresolved review of the conversation into the next planning round", () => {
        const value = previousReviewForPlanner([run("old", 1, { review: { ...review, summary: "旧" } }), run("latest", 2), run("current", 3)], "current");
        expect(value).toMatchObject({ runId: "latest", summary: "第一张主体偏移", issues: [{ category: "构图", message: "主体偏移", correction: "主体居中", taskTitle: "a" }] });
        expect(value?.rule).toContain("吸收这些修正要求");
    });

    it("stays silent when the latest run passed review", () => {
        expect(previousReviewForPlanner([run("older", 1), run("latest", 2, { review: { ...review, status: "passed", issues: [], retryTaskIds: [] } })], "current")).toBeUndefined();
        expect(previousReviewForPlanner([], "current")).toBeUndefined();
    });
});

describe("public correcting / image tool events", () => {
    it("exposes only the review conclusion and the redo count while correcting", () => {
        const event = publicAgentRunEvent({ id: "9", runId: "run", type: "run.review.correcting", data: { review, taskIds: ["a"], round: 1 }, createdAt: 1 } as never);
        expect(event.data).toEqual({ summary: "第一张主体偏移", issues: [{ message: "主体偏移" }], taskCount: 1, round: 1 });
        expect(JSON.stringify(event.data)).not.toContain("主体居中");
    });

    it("passes image tool reports through with a sanitized error", () => {
        const event = publicAgentRunEvent({ id: "10", runId: "run", type: "run.image_tool.reported", data: { nodeId: "n1", tool: "remove_background", status: "failed", error: "抠图失败" }, createdAt: 1 } as never);
        expect(event.data).toMatchObject({ nodeId: "n1", tool: "remove_background", status: "failed", error: expect.any(String) });
    });
});
