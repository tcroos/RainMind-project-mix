import { describe, expect, it } from "vitest";

import { canvasAgentPlanItemLabel, canvasAgentPlanItemStatus, canvasAgentThinkingSeconds, compactCanvasAgentProcess, emptyCanvasAgentProcess, hasCanvasAgentProcessContent, reduceCanvasAgentProcess, type CanvasAgentProcessEvent } from "./canvas-agent-process";

const events: CanvasAgentProcessEvent[] = [
    { id: "1", type: "run.planning", createdAt: 1_000 },
    { id: "2", type: "run.planning.model_connected", createdAt: 2_000 },
    { id: "3", type: "run.planning.thinking", data: { text: "先看看画布，", round: 0 }, createdAt: 2_400 },
    { id: "4", type: "run.planning.tool_call", data: { id: "c1", name: "read_nodes", summary: "读取画布 3 个节点", round: 0 }, createdAt: 2_500 },
    { id: "5", type: "run.planning.tool_result", data: { id: "c1", name: "read_nodes", summary: "已读取 3 个节点", ok: true, round: 0 }, createdAt: 2_600 },
    { id: "6", type: "run.planning.thinking", data: { text: "再决定改写方式。", round: 1 }, createdAt: 6_900 },
    { id: "7", type: "run.planning.plan_item", data: { kind: "decision", index: 0, title: "语气：口语化", round: 1 }, createdAt: 7_000 },
    { id: "8", type: "run.planning.plan_item", data: { kind: "canvasAction", index: 0, type: "update_node", title: "新品八折啦", round: 1 }, createdAt: 7_100 },
    {
        id: "9",
        type: "run.planning.plan_draft_reset",
        data: {
            reason: "final",
            items: [
                { kind: "decision", index: 0, title: "语气：口语化" },
                { kind: "canvasAction", index: 0, type: "update_node", title: "新品八折啦，快来逛逛" },
            ],
        },
        createdAt: 7_200,
    },
    { id: "10", type: "canvas.ops", data: { ops: [] }, createdAt: 7_300 },
];

const reduceAll = (list: CanvasAgentProcessEvent[], initial = emptyCanvasAgentProcess()) => list.reduce(reduceCanvasAgentProcess, initial);

describe("Agent 过程区事件归约", () => {
    it("按事件累积思考、步骤与计划，正式计划替换草稿，规划结束后不再是进行中", () => {
        const state = reduceAll(events);
        expect(state.thinking).toBe("先看看画布，再决定改写方式。");
        expect(state.steps).toEqual([{ key: "0:c1", name: "read_nodes", summary: "读取画布 3 个节点", status: "done", result: "已读取 3 个节点" }]);
        expect(state.planFinal).toBe(true);
        expect(state.planItems.map(canvasAgentPlanItemLabel)).toEqual(["语气：口语化", "修改节点 · 新品八折啦，快来逛逛"]);
        expect(state.active).toBe(false);
        expect(canvasAgentThinkingSeconds(state)).toBe(5);
        expect(hasCanvasAgentProcessContent(state)).toBe(true);
    });

    it("断线续传（Last-Event-ID）与刷新后从头重放得到同一份状态，重复事件不会重复追加思考", () => {
        const once = reduceAll(events);
        const resumed = reduceAll(events.slice(5), reduceAll(events.slice(0, 5)));
        const duplicated = reduceAll([...events.slice(0, 6), ...events.slice(2, 6), ...events.slice(6)]);
        const replayed = reduceAll(events, reduceAll(events.slice(0, 4)));
        expect(resumed).toEqual(once);
        expect(duplicated).toEqual(once);
        // 新的 watch 从空状态开始；即便误用旧状态继续重放，run.planning（id 1）也被去重，不会重复
        expect(replayed.thinking).toBe(once.thinking);
    });

    it("草稿在观察 / 修复时清空，正式计划后不再接受草稿条目；run.planning（重新规划）清空过程", () => {
        let state = reduceAll(events.slice(0, 8));
        expect(state.planItems).toHaveLength(2);
        state = reduceCanvasAgentProcess(state, { id: "20", type: "run.planning.plan_draft_reset", data: { reason: "repair" } });
        expect(state.planItems).toEqual([]);
        state = reduceCanvasAgentProcess(state, { id: "21", type: "run.planning.plan_draft_reset", data: { reason: "final", items: [{ kind: "deliverable", index: 0, title: "主视觉", type: "image" }] } });
        state = reduceCanvasAgentProcess(state, { id: "22", type: "run.planning.plan_item", data: { kind: "deliverable", index: 1, title: "迟到的草稿" } });
        expect(state.planItems).toEqual([{ kind: "deliverable", index: 0, title: "主视觉", type: "image" }]);
        state = reduceCanvasAgentProcess(state, { id: "23", type: "run.planning" });
        expect(state).toMatchObject({ thinking: "", steps: [], planItems: [], active: true, lastEventId: 23 });
    });

    it("没有思考内容时不算思考、也不计时；未收到结果的步骤在规划结束时按完成处理", () => {
        let state = reduceAll([events[1]!, events[3]!]);
        expect(state.thinking).toBe("");
        expect(canvasAgentThinkingSeconds(state)).toBeUndefined();
        expect(state.steps[0]!.status).toBe("running");
        state = reduceCanvasAgentProcess(state, { id: "30", type: "run.failed" });
        expect(state.steps[0]!.status).toBe("done");
        expect(hasCanvasAgentProcessContent(emptyCanvasAgentProcess())).toBe(false);
    });

    it("存储形态只保留思考尾部", () => {
        const long = reduceCanvasAgentProcess(emptyCanvasAgentProcess(), { id: "1", type: "run.planning.thinking", data: { text: "长".repeat(9000) } });
        expect(compactCanvasAgentProcess(long).thinking.length).toBeLessThanOrEqual(8001);
        expect(compactCanvasAgentProcess(long).thinking.startsWith("…")).toBe(true);
    });
});

describe("过程区：插话与反问", async () => {
    const { canSteerCanvasAgentProcess, emptyCanvasAgentProcess: empty, pendingCanvasAgentQuestion, reduceCanvasAgentProcess: reduce } = await import("./canvas-agent-process");
    it("插话先显示为等待读取，applied 后标记已读；规划结束仍未读的标为未赶上", () => {
        let state = reduce(empty(), { id: 1, type: "run.planning.steer", data: { id: "steer-1", text: "改成竖版", status: "queued" } });
        expect(state.steps[0]).toMatchObject({ key: "steer:steer-1", status: "running", summary: "你补充：改成竖版" });
        state = reduce(state, { id: 2, type: "run.planning.steer", data: { ids: ["steer-1"], status: "applied" } });
        expect(state.steps[0]).toMatchObject({ status: "done", result: "已读到" });
        state = reduce(state, { id: 3, type: "run.planning.steer", data: { id: "steer-2", text: "再加标题", status: "queued" } });
        state = reduce(state, { id: 4, type: "canvas.ops", data: {} });
        expect(state.steps[1]).toMatchObject({ status: "done", result: "未赶上本次规划" });
        expect(canSteerCanvasAgentProcess(state)).toBe(false);
    });

    it("反问 pending → answered；重复事件按 id 去重；规划结束后未答问题失效", () => {
        let state = reduce(empty(), { id: 1, type: "run.planning.question", data: { id: "ask-1", status: "pending", questions: [{ id: "q1", question: "要几张？", options: ["1 张", "4 张"] }], expiresAt: 99 } });
        expect(pendingCanvasAgentQuestion(state)).toMatchObject({ id: "ask-1", expiresAt: 99, questions: [{ id: "q1", options: ["1 张", "4 张"] }] });
        expect(canSteerCanvasAgentProcess(state)).toBe(true);
        expect(reduce(state, { id: 1, type: "run.planning.question", data: { id: "ask-1", status: "answered" } })).toBe(state);
        state = reduce(state, { id: 2, type: "run.planning.question", data: { id: "ask-1", status: "answered", answers: [{ id: "q1", answer: "4 张" }] } });
        expect(pendingCanvasAgentQuestion(state)).toBeUndefined();
        expect(state.steps[0]).toMatchObject({ key: "ask:ask-1", status: "done", result: "你回答：4 张" });

        let other = reduce(empty(), { id: 1, type: "run.planning.question", data: { id: "ask-2", status: "pending", questions: [{ id: "q1", question: "?" }] } });
        other = reduce(other, { id: 2, type: "run.failed", data: {} });
        expect(other.question?.status).toBe("expired");
    });
});

describe("Agent 对话时间线", () => {
    const run = (events: CanvasAgentProcessEvent[]) => events.reduce(reduceCanvasAgentProcess, emptyCanvasAgentProcess());
    const flow: CanvasAgentProcessEvent[] = [
        { id: 1, type: "run.planning" },
        { id: 2, type: "run.planning.thinking", data: { text: "想一下" }, createdAt: 1_000 },
        { id: 3, type: "run.agent.text", data: { id: "t0", text: "我先看看" }, createdAt: 2_000 },
        { id: 4, type: "run.agent.text", data: { id: "t0", text: "画布。" } },
        { id: 5, type: "run.planning.tool_call", data: { id: "c1", name: "read_canvas", summary: "读取画布概览" } },
        { id: 6, type: "run.planning.tool_result", data: { id: "c1", name: "read_canvas", summary: "共 2 个节点", ok: true } },
        { id: 7, type: "run.planning.thinking", data: { text: "可以了" }, createdAt: 3_000 },
        { id: 8, type: "run.agent.text", data: { id: "t1", text: "安排两项。" }, createdAt: 4_000 },
        { id: 9, type: "run.planning.plan_item", data: { kind: "deliverable", index: 0, type: "image", title: "赛博朋克猫" } },
        { id: 10, type: "run.planning.plan_draft_reset", data: { reason: "final", items: [{ kind: "deliverable", index: 0, type: "image", title: "赛博朋克猫" }, { kind: "deliverable", index: 1, type: "text", title: "配文" }] } },
        { id: 11, type: "canvas.ops", data: { ops: [], reply: "我会画一只猫并配一段文字。" } },
        { id: 12, type: "task.running", data: { taskId: "a", title: "赛博朋克猫", type: "image", outputNodeIds: ["n-a"] } },
        { id: 13, type: "task.running", data: { taskId: "b", title: "配文", type: "text", outputNodeIds: ["n-b"] } },
        { id: 14, type: "task.completed", data: { taskId: "a", title: "赛博朋克猫", type: "image", outputNodeIds: ["n-a"] } },
        { id: 15, type: "task.failed", data: { taskId: "b", title: "配文", type: "text", error: "上游超时" } },
    ];

    it("按事件顺序排出 思考 → 正文 → 工具卡 → 思考 → 正文 → 计划卡 → 回复 → 任务卡，任务状态原地更新", () => {
        const state = run(flow);
        expect(state.timeline?.map((item) => item.kind)).toEqual(["thinking", "text", "step", "thinking", "text", "plan", "text", "task", "task"]);
        const [thinking, text, , , , , reply, taskA, taskB] = state.timeline!;
        expect(thinking).toMatchObject({ text: "想一下", startedAt: 1_000, endedAt: 2_000 });
        expect(text).toMatchObject({ key: "text:t0", text: "我先看看画布。", source: "model", done: true });
        expect(reply).toMatchObject({ key: "text:reply", source: "reply" });
        expect(taskA).toMatchObject({ kind: "task", status: "done", nodeIds: ["n-a"] });
        expect(taskB).toMatchObject({ kind: "task", status: "failed", error: "上游超时", nodeIds: ["n-b"] });
        expect(state.planItems.map((item) => canvasAgentPlanItemStatus(item, state.timeline))).toEqual(["done", "failed"]);
    });

    it("镜头任务卡按计划顺序排列，不按开始先后（taskIndex；旧事件从 taskNodeId 取序号）", () => {
        const shot = (id: number, index: number, legacy = false): CanvasAgentProcessEvent => ({ id, type: "task.running", data: { taskId: `t${index}`, title: `镜头${index + 1}`, type: "video", ...(legacy ? { taskNodeId: `task-run-1-${index}` } : { taskIndex: index }) } });
        const state = run([{ id: 1, type: "canvas.ops", data: { ops: [], reply: "按镜头生成" } }, shot(2, 0), shot(3, 1), shot(4, 3), shot(5, 2, true), shot(6, 4)]);
        expect(state.timeline?.filter((item) => item.kind === "task").map((item) => (item.kind === "task" ? item.title : ""))).toEqual(["镜头1", "镜头2", "镜头3", "镜头4", "镜头5"]);
        // 中间插进了备注：后面的任务卡另起一组，照常追加
        const split = run([shot(2, 1), { id: 3, type: "run.quote.confirmed" }, shot(4, 0)]);
        expect(split.timeline?.map((item) => item.kind)).toEqual(["task", "note", "task"]);
    });

    it("重放与逐条去重得到同一条时间线；run.planning 重新开始时清空", () => {
        const once = run(flow);
        const duplicated = run([...flow.slice(0, 8), ...flow.slice(2, 8), ...flow.slice(8)]);
        expect(duplicated.timeline).toEqual(once.timeline);
        expect(reduceCanvasAgentProcess(once, { id: 99, type: "run.planning" }).timeline).toEqual([]);
    });

    it("观察后作废草稿：计划卡撤下，新草稿出现时追加到当时的位置", () => {
        const state = run([
            { id: 1, type: "run.planning.plan_item", data: { kind: "deliverable", index: 0, title: "草稿" } },
            { id: 2, type: "run.planning.plan_draft_reset", data: { reason: "observation" } },
            { id: 3, type: "run.planning.tool_call", data: { id: "c", name: "read_nodes", summary: "读取" } },
            { id: 4, type: "run.planning.plan_item", data: { kind: "deliverable", index: 0, title: "正式" } },
        ]);
        expect(state.timeline?.map((item) => item.kind)).toEqual(["step", "plan"]);
    });

    it("收尾发言：流式正文 + 建议；失败时撤掉半截发言并显示完成回复；有发言时不重复完成文案", () => {
        const base = run(flow.slice(0, 14));
        const reflected = run([
            ...flow.slice(0, 14),
            { id: 20, type: "run.reflection.started" },
            { id: 21, type: "run.agent.text", data: { id: "reflection", text: "猫画好了，" } },
            { id: 22, type: "run.agent.text", data: { id: "reflection", text: "构图偏满。" } },
            { id: 23, type: "run.reflection.completed", data: { suggestions: ["改成侧脸", "加一行英文"] } },
            { id: 24, type: "run.completed", data: { reply: "猫画好了，构图偏满。", reflection: { suggestions: ["改成侧脸"] } } },
        ]);
        expect(reflected.timeline?.at(-1)).toMatchObject({ kind: "text", source: "reflection", text: "猫画好了，构图偏满。", suggestions: ["改成侧脸", "加一行英文"], done: true });
        expect(reflected.timeline?.filter((item) => item.kind === "text" && item.source === "final")).toHaveLength(0);

        const failed = [
            { id: 20, type: "run.agent.text", data: { id: "reflection", text: "半截" } },
            { id: 21, type: "run.reflection.failed" },
            { id: 22, type: "run.completed", data: { reply: "已完成 1 个创作任务。" } },
        ].reduce(reduceCanvasAgentProcess, base);
        expect(failed.timeline?.some((item) => item.kind === "text" && item.source === "reflection")).toBe(false);
        // 完成模板由任务卡表达，不再追加
        expect(failed.timeline?.at(-1)?.kind).toBe("task");
    });

    it("视频报价确认：计划回复先出现，确认后记一条备注；压缩只保留尾部", () => {
        const state = run([
            { id: 1, type: "run.quote_confirmation_required", data: { quoteDigest: "d", reply: "我会生成一段 5 秒视频。" } },
            { id: 2, type: "canvas.ops", data: { ops: [], reply: "我会生成一段 5 秒视频。", quoteConfirmed: true } },
        ]);
        expect(state.timeline?.map((item) => item.key)).toEqual(["text:reply", "note:quote-confirmed"]);
        const long = { ...state, timeline: [{ kind: "text" as const, key: "x", text: "字".repeat(9000), source: "model" as const }] };
        expect((compactCanvasAgentProcess(long).timeline![0] as { text: string }).text.length).toBeLessThan(6100);
    });
});

describe("视频引导创作进度", async () => {
    const { emptyCanvasAgentProcess, reduceCanvasAgentProcess } = await import("./canvas-agent-process");
    const workflow = {
        current: "characters",
        currentLabel: "角色设计",
        autopilot: false,
        stages: [
            { id: "direction", label: "定方向", status: "done" },
            { id: "story", label: "故事梗概", status: "done" },
            { id: "characters", label: "角色设计", status: "current" },
            { id: "scenes", label: "场景", status: "weird" },
        ],
    };
    it("run.video_workflow 写入进度并立即放出计划卡（还没有计划条目时也显示阶段条）", () => {
        let state = reduceCanvasAgentProcess(emptyCanvasAgentProcess(), { id: 1, type: "run.planning" });
        state = reduceCanvasAgentProcess(state, { id: 2, type: "run.video_workflow", data: workflow });
        expect(state.videoWorkflow?.stages.map((stage) => stage.status)).toEqual(["done", "done", "current", "pending"]);
        expect(state.timeline?.map((item) => item.kind)).toEqual(["plan"]);
        // 草稿被作废时有阶段条的计划卡保留
        state = reduceCanvasAgentProcess(state, { id: 3, type: "run.planning.plan_draft_reset", data: { reason: "observation" } });
        expect(state.timeline?.map((item) => item.kind)).toEqual(["plan"]);
    });
    it("结构化问题：候选说明 / 推荐 / 阶段 / 分镜；回答带 mode", () => {
        let state = reduceCanvasAgentProcess(emptyCanvasAgentProcess(), {
            id: 1,
            type: "run.planning.question",
            data: { id: "ask-1", status: "pending", questions: [{ id: "q1", question: "类型？", options: ["a", "b"], choices: [{ label: "a", description: "说明", recommended: true }, { label: "b" }], stage: "direction", stageLabel: "定方向", shots: [{ title: "开场", content: "街角", seconds: 4 }] }] },
        });
        expect(state.question?.questions[0]).toEqual({ id: "q1", question: "类型？", options: ["a", "b"], choices: [{ label: "a", description: "说明", recommended: true }, { label: "b" }], stage: "direction", stageLabel: "定方向", shots: [{ title: "开场", content: "街角", seconds: 4 }] });
        state = reduceCanvasAgentProcess(state, { id: 2, type: "run.planning.question", data: { id: "ask-1", status: "answered", answers: [{ id: "q1", answer: "你来定", mode: "delegate" }] } });
        expect(state.question?.answers).toEqual([{ id: "q1", answer: "你来定", mode: "delegate" }]);
    });
    it("run.completed 带回下一阶段进度与续跑提示", () => {
        const state = reduceCanvasAgentProcess(emptyCanvasAgentProcess(), { id: 5, type: "run.completed", data: { reply: "「角色设计」已完成", videoWorkflow: { ...workflow, current: "scenes", continuePrompt: "继续视频创作：进入「场景」" } } });
        expect(state.videoWorkflow?.continuePrompt).toBe("继续视频创作：进入「场景」");
        expect(state.active).toBe(false);
    });
});
