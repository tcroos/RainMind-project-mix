import { describe, expect, it } from "vitest";

import {
    isRedrawAnswer,
    isStageConfirmationQuestion,
    isVideoWorkflowActive,
    splitStageConfirmationQuestions,
    videoWorkflowCarriedAnswers,
    latestVideoWorkflow,
    mergeVideoWorkflow,
    normalizeVideoWorkflowShots,
    publicVideoWorkflow,
    shouldOfferVideoWorkflow,
    shouldReflectVideoWorkflow,
    videoWorkflowCompletionData,
    videoWorkflowContextMessage,
    videoWorkflowContinuePrompt,
    videoWorkflowInstructions,
    videoWorkflowPlanNodeIds,
    videoWorkflowStageReply,
    withVideoWorkflowArtifacts,
    type VideoWorkflowState,
} from "./agent-video-workflow";

const snapshot = {
    nodes: [
        { id: "node-a", ref: "n1", type: "text", title: "创意简报", metadata: { content: "简报" } },
        { id: "node-b", ref: "n2", type: "image", title: "角色设定·小林", metadata: { remoteUrl: "https://cdn.example/a.png" } },
    ],
    connections: [],
};

describe("视频引导创作工作流状态", () => {
    it("提到视频、或工作流进行中时才带上工作流说明", () => {
        expect(shouldOfferVideoWorkflow("我想做个视频", undefined)).toBe(true);
        expect(shouldOfferVideoWorkflow("画一张猫", undefined)).toBe(false);
        expect(shouldOfferVideoWorkflow("满意", { nextStage: "scenes" } as VideoWorkflowState)).toBe(true);
        expect(shouldOfferVideoWorkflow("继续视频创作：进入「场景」", undefined)).toBe(true);
    });

    it("第一轮：定方向 + 梗概合并在一个 run，进入角色设计；越过的阶段算完成", () => {
        const state = mergeVideoWorkflow({ stage: "story", nextStage: "characters", completedStages: ["direction"], skippedStages: [], autopilot: false, brief: "温馨短片，30 秒，9:16", shots: null }, undefined, "run-1", 100)!;
        expect(state).toMatchObject({ stage: "story", nextStage: "characters", completedStages: ["direction", "story"], autopilot: false, brief: "温馨短片，30 秒，9:16", startedRunId: "run-1", updatedAt: 100 });
        expect(isVideoWorkflowActive(state)).toBe(true);
    });

    it("与上一轮合并：autopilot 一旦打开保持打开，简报 / 分镜 / 产物沿用，startedRunId 不变", () => {
        const previous: VideoWorkflowState = { stage: "characters", nextStage: "scenes", completedStages: ["direction", "story", "characters"], skippedStages: [], autopilot: true, brief: "简报", artifacts: { characters: ["node-b"] }, startedRunId: "run-1", updatedAt: 1 };
        const state = mergeVideoWorkflow({ stage: "scenes", nextStage: "storyboard", completedStages: [], skippedStages: ["direction"], autopilot: false, brief: null, shots: null }, previous, "run-3", 2)!;
        expect(state.autopilot).toBe(true);
        expect(state.brief).toBe("简报");
        expect(state.artifacts).toEqual({ characters: ["node-b"] });
        expect(state.startedRunId).toBe("run-1");
        expect(state.skippedStages).toEqual(["direction"]);
        expect(state.completedStages).toEqual(["story", "characters", "scenes"]);
    });

    it("非法阶段返回 undefined；下一阶段等于本阶段视为没有下一阶段", () => {
        expect(mergeVideoWorkflow({ stage: "unknown" }, undefined, "r", 1)).toBeUndefined();
        expect(mergeVideoWorkflow(null, undefined, "r", 1)).toBeUndefined();
        const state = mergeVideoWorkflow({ stage: "video", nextStage: "video", completedStages: [] }, undefined, "r", 1)!;
        expect(state.nextStage).toBeUndefined();
        expect(isVideoWorkflowActive(state)).toBe(false);
    });

    it("分镜规整：时长取整夹在 1–60 秒，最多 12 镜，空镜头丢弃", () => {
        const shots = normalizeVideoWorkflowShots([{ title: "开场", content: "清晨街角", seconds: 3.6, shotSize: "全景", camera: null, dialogue: "" }, { title: "", content: "" }, { content: "猫跳上窗台", seconds: 0 }, ...Array.from({ length: 20 }, () => ({ title: "x", content: "y", seconds: 99 }))]);
        expect(shots[0]).toEqual({ title: "开场", content: "清晨街角", shotSize: "全景", seconds: 4 });
        expect(shots[1]).toMatchObject({ title: "猫跳上窗台", seconds: 5 });
        expect(shots).toHaveLength(12);
        expect(shots[2]!.seconds).toBe(60);
    });

    it("计划落库时记下本阶段产物：任务输出与新建文本节点，忽略简报 / 方向 / 任务节点", () => {
        const ids = videoWorkflowPlanNodeIds(
            [
                { type: "add_node", id: "brief-r", nodeType: "brief" },
                { type: "add_node", id: "brand-r", nodeType: "brand-kit" },
                { type: "add_node", id: "task-r-0", nodeType: "task" },
                { type: "add_node", id: "output-r-0-0", nodeType: "image" },
                { type: "add_node", id: "new-text", nodeType: "text" },
                { type: "connect_nodes", fromNodeId: "a", toNodeId: "b" },
            ],
            [{ targetNodeId: "node-b" }, {}],
        );
        expect(ids).toEqual(["output-r-0-0", "new-text", "node-b"]);
        const base = mergeVideoWorkflow({ stage: "characters", nextStage: "scenes", completedStages: [] }, undefined, "r", 1)!;
        expect(withVideoWorkflowArtifacts(base, ids).artifacts.characters).toEqual(ids);
        expect(withVideoWorkflowArtifacts(base, [])).toBe(base);
    });

    it("阶段条：focus 之前完成、focus 为当前、之后等待、跳过单独标记；流程结束没有当前", () => {
        const state: VideoWorkflowState = { stage: "characters", nextStage: "scenes", completedStages: ["direction", "story", "characters"], skippedStages: ["direction"], autopilot: false, artifacts: {}, startedRunId: "r", updatedAt: 1 };
        const running = publicVideoWorkflow(state, "characters")!;
        expect(running.stages.map((stage) => stage.status)).toEqual(["skipped", "done", "current", "pending", "pending", "pending", "pending", "pending"]);
        expect(running.currentLabel).toBe("角色设计");
        const completed = publicVideoWorkflow({ ...state, stage: "video", nextStage: undefined, completedStages: ["story", "characters", "scenes", "storyboard", "frames", "video"] }, null)!;
        expect(completed.current).toBeUndefined();
        expect(completed.stages.filter((stage) => stage.status === "done")).toHaveLength(7);
        expect(publicVideoWorkflow({ ...state, abandoned: true })).toBeUndefined();
    });

    it("完成数据：还有下一阶段时带续跑提示，不做复盘；流程结束才复盘", () => {
        const state: VideoWorkflowState = { stage: "characters", nextStage: "scenes", completedStages: ["direction", "story", "characters"], skippedStages: [], autopilot: false, artifacts: {}, startedRunId: "r", updatedAt: 1 };
        const data = videoWorkflowCompletionData({ videoWorkflow: state });
        expect(data.videoWorkflow?.continuePrompt).toBe(videoWorkflowContinuePrompt("scenes"));
        expect(data.videoWorkflow?.current).toBe("scenes");
        expect(shouldReflectVideoWorkflow({ videoWorkflow: state })).toBe(false);
        expect(shouldReflectVideoWorkflow({ videoWorkflow: { ...state, nextStage: undefined } })).toBe(true);
        expect(shouldReflectVideoWorkflow({})).toBe(true);
        expect(videoWorkflowCompletionData({})).toEqual({});
        expect(videoWorkflowStageReply({ videoWorkflow: state }, "已完成")).toBe("「角色设计」已完成，接下来进入「场景」。");
        expect(videoWorkflowStageReply({ videoWorkflow: { ...state, nextStage: undefined } }, "已完成")).toBe("已完成");
    });

    it("同会话最近一次带状态的 run 为准", () => {
        const older = { id: "a", createdAt: 1, videoWorkflow: { stage: "story" } as VideoWorkflowState };
        const newer = { id: "b", createdAt: 2, videoWorkflow: { stage: "characters" } as VideoWorkflowState };
        expect(latestVideoWorkflow([older, newer, { id: "c", createdAt: 3 }])?.stage).toBe("characters");
        expect(latestVideoWorkflow([older, newer], "b")?.stage).toBe("story");
    });

    it("规划上下文：列出阶段、需要确认的产物（短 ID + 标题）、分镜；autopilot 时不要求确认", () => {
        const state: VideoWorkflowState = { stage: "characters", nextStage: "scenes", completedStages: ["direction", "story", "characters"], skippedStages: [], autopilot: false, brief: "简报", shots: [{ title: "开场", content: "街角", seconds: 4 }], artifacts: { story: ["node-a"], characters: ["node-b", "missing"] }, startedRunId: "r", updatedAt: 1 };
        const text = videoWorkflowContextMessage(state, snapshot)!;
        expect(text).toContain("本轮要推进的阶段：场景(scenes)");
        expect(text).toContain("awaitingConfirmation：角色设计");
        expect(text).toContain("n2「角色设定·小林」");
        expect(text).not.toContain("missing");
        expect(text).toContain("共 1 镜，4 秒");
        expect(videoWorkflowContextMessage({ ...state, autopilot: true }, snapshot)).toContain("awaitingConfirmation：无");
        expect(videoWorkflowContextMessage(undefined, snapshot)).toBeUndefined();
    });

    it("工作流说明要求候选现场生成、不写固定清单与「你来定」", () => {
        const text = videoWorkflowInstructions();
        expect(text).toContain("现场生成");
        expect(text).toContain("不要套用固定清单");
        expect(text).toContain("referenceNodeIds");
    });
});

describe("只推进阶段的计划", async () => {
    const { normalizeVideoWorkflowStagePlan } = await import("./agent-video-workflow");
    it("generation 但没有任何产物、带合法工作流状态：改为对话收尾并补一句回复", () => {
        const out = JSON.parse(normalizeVideoWorkflowStagePlan(JSON.stringify({ intent: "generation", reply: "", decisions: [{ label: "a" }], deliverables: [], canvasActions: [], videoWorkflow: { stage: "direction", nextStage: "story" } })));
        expect(out).toMatchObject({ intent: "conversation", reply: "好的，这一步定下来了，接下来进入「故事梗概」。", decisions: [], videoWorkflow: { stage: "direction", nextStage: "story" } });
    });
    it("有产物、没有工作流、或不是 JSON：原样返回", () => {
        const withTask = JSON.stringify({ intent: "generation", deliverables: [{ title: "x" }], canvasActions: [], videoWorkflow: { stage: "characters" } });
        expect(normalizeVideoWorkflowStagePlan(withTask)).toBe(withTask);
        const plain = JSON.stringify({ intent: "generation", deliverables: [], canvasActions: [], videoWorkflow: null });
        expect(normalizeVideoWorkflowStagePlan(plain)).toBe(plain);
        expect(normalizeVideoWorkflowStagePlan("{oops")).toBe("{oops");
    });
});

describe("确认问题单独提问 / 重画时保留其他回答", () => {
    const characters: VideoWorkflowState = { stage: "characters", nextStage: "scenes", completedStages: ["direction", "story", "characters"], skippedStages: [], autopilot: false, artifacts: { characters: ["node-b"] }, startedRunId: "run-1", updatedAt: 1 };
    const confirm = { id: "q1", question: "角色设定满意吗？", options: ["满意，继续场景", "重画角色·小林"], stage: "characters" as const };
    const scenes = { id: "q2", question: "主要场景是哪里？", options: ["海边", "屋顶"], stage: "scenes" as const };

    it("识别确认问题：阶段等于待确认阶段，或候选同时有推进与重画；分镜编辑题不算", () => {
        expect(isStageConfirmationQuestion(confirm, "characters")).toBe(true);
        expect(isStageConfirmationQuestion({ ...confirm, stage: undefined })).toBe(true);
        expect(isStageConfirmationQuestion(scenes, "characters")).toBe(false);
        expect(isStageConfirmationQuestion({ id: "q", question: "分镜", stage: "characters", shots: [{ title: "a", content: "b", seconds: 3 }] }, "characters")).toBe(false);
        expect(isRedrawAnswer({ answer: "重画角色·小林" })).toBe(true);
        expect(isRedrawAnswer({ answer: "满意，继续场景" })).toBe(false);
        expect(isRedrawAnswer({ answer: "重画", mode: "delegate" })).toBe(false);
    });

    it("合并的问题拆开：只留确认问题（重新编号为 q1），其余退回", () => {
        expect(splitStageConfirmationQuestions([scenes, { ...confirm, id: "q2" }], "characters")).toEqual({ questions: [{ ...confirm, id: "q1" }], deferred: [scenes] });
        expect(splitStageConfirmationQuestions([confirm], "characters")).toEqual({ questions: [confirm], deferred: [] });
        expect(splitStageConfirmationQuestions([scenes, { ...scenes, id: "q3" }], "characters").deferred).toEqual([]);
    });

    it("选了重画：其他问题的回答保存进工作流状态，并出现在下一轮的上下文里；推进到下一阶段后清空", () => {
        const questions = [{ id: "ask-1", askedAt: 1, expiresAt: 2, answeredAt: 2, questions: [confirm, scenes], answers: [{ id: "q1", answer: "重画角色·小林" }, { id: "q2", answer: "海边" }] }];
        expect(videoWorkflowCarriedAnswers(characters, "characters", questions)).toEqual([{ question: "主要场景是哪里？", answer: "海边", stage: "scenes" }]);
        const redraw = mergeVideoWorkflow({ stage: "characters", nextStage: "scenes" }, characters, "run-2", 3, questions)!;
        expect(redraw.carriedAnswers).toEqual([{ question: "主要场景是哪里？", answer: "海边", stage: "scenes" }]);
        const withArtifacts = withVideoWorkflowArtifacts(redraw, ["node-b"]);
        expect(videoWorkflowContextMessage(withArtifacts, snapshot)).toContain("主要场景是哪里？ → 海边");
        // 重画后再确认满意、进入场景：保留的回答已用过，清空
        const advanced = mergeVideoWorkflow({ stage: "scenes", nextStage: "storyboard" }, withArtifacts, "run-3", 4, [{ id: "ask-2", askedAt: 1, expiresAt: 2, answeredAt: 2, questions: [{ ...confirm }], answers: [{ id: "q1", answer: "满意，继续场景" }] }])!;
        expect(advanced.carriedAnswers).toBeUndefined();
        // 连续重画：保留的回答继续带着
        const again = mergeVideoWorkflow({ stage: "characters", nextStage: "scenes" }, withArtifacts, "run-3", 4, [])!;
        expect(again.carriedAnswers).toEqual(redraw.carriedAnswers);
    });

    it("提示词要求确认问题单独提问", () => {
        expect(videoWorkflowInstructions()).toContain("确认问题必须单独");
    });
});

