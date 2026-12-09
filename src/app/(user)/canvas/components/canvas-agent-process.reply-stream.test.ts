import { describe, expect, it } from "vitest";

import { CANVAS_AGENT_PROCESS_EVENT_TYPES, CANVAS_AGENT_RESUMED_NOTE, emptyCanvasAgentProcess, reduceCanvasAgentProcess, type CanvasAgentProcessEvent, type CanvasAgentTimelineItem } from "./canvas-agent-process";

const run = (list: CanvasAgentProcessEvent[], initial = emptyCanvasAgentProcess()) => list.reduce(reduceCanvasAgentProcess, initial);
const texts = (timeline: CanvasAgentTimelineItem[] | undefined) => (timeline || []).filter((item): item is Extract<CanvasAgentTimelineItem, { kind: "text" }> => item.kind === "text");

describe("计划 reply 的流式展示（run.agent.text id=reply-<轮次>）", () => {
    const streamed: CanvasAgentProcessEvent[] = [
        { id: 1, type: "run.planning", createdAt: 1_000 },
        { id: 2, type: "run.agent.text", data: { id: "t0", text: "我先看看画布。" } },
        { id: 3, type: "run.agent.text", data: { id: "reply-0", text: "好的，我会" } },
        { id: 4, type: "run.agent.text", data: { id: "reply-0", text: "画一只猫。" } },
    ];

    it("作为 source=reply 的正文流式追加，未结束前 done=false", () => {
        const state = run(streamed);
        const reply = texts(state.timeline).find((item) => item.key === "text:reply-0");
        expect(reply).toMatchObject({ source: "reply", text: "好的，我会画一只猫。" });
        expect(reply?.done).toBeFalsy();
        expect(texts(state.timeline).find((item) => item.key === "text:t0")).toMatchObject({ source: "model" });
    });

    it.each(["observation", "repair", "failover", "steer"])("草稿作废（%s）时撤掉流式回复", (reason) => {
        const state = run([...streamed, { id: 5, type: "run.planning.plan_draft_reset", data: { reason } }]);
        expect(texts(state.timeline).map((item) => item.key)).toEqual(["text:t0"]);
    });

    it("定稿（final）时保留流式回复；canvas.ops 的正式回复原地替换，不重复", () => {
        const state = run([
            ...streamed,
            { id: 5, type: "run.planning.plan_draft_reset", data: { reason: "final", items: [{ kind: "deliverable", index: 0, type: "image", title: "猫" }] } },
            { id: 6, type: "canvas.ops", data: { ops: [], reply: "好的，我会画一只猫（正式）。" } },
            { id: 7, type: "task.running", data: { taskId: "a", title: "猫", type: "image" } },
            { id: 8, type: "run.completed", data: { reply: "已完成 1 个创作任务。" } },
        ]);
        const replies = texts(state.timeline).filter((item) => item.source === "reply");
        expect(replies).toHaveLength(1);
        // 沿用流式那条的 key（界面不重新打字），内容换成正式回复
        expect(replies[0]).toMatchObject({ key: "text:reply-0", text: "好的，我会画一只猫（正式）。", done: true, settled: true });
        expect(state.timeline?.map((item) => item.kind)).toEqual(["text", "text", "plan", "task"]);
    });

    it("重规划后只保留最新一轮的回复，canvas.ops 放在它的位置", () => {
        const state = run([
            ...streamed,
            { id: 5, type: "run.planning.plan_draft_reset", data: { reason: "observation" } },
            { id: 6, type: "run.planning.tool_call", data: { id: "c1", name: "read_nodes", summary: "读取节点", round: 1 } },
            { id: 7, type: "run.agent.text", data: { id: "reply-1", text: "按原文改写。" } },
            { id: 8, type: "canvas.ops", data: { ops: [], reply: "按原文改写。" } },
        ]);
        const replies = texts(state.timeline).filter((item) => item.source === "reply");
        expect(replies.map((item) => item.key)).toEqual(["text:reply-1"]);
        expect(state.timeline?.map((item) => item.kind)).toEqual(["text", "step", "text"]);
    });

    it("没有任务的纯回答：run.completed 的回复替换流式回复，而不是再追加一条", () => {
        const state = run([
            { id: 1, type: "run.planning" },
            { id: 2, type: "run.agent.text", data: { id: "reply-0", text: "你好！我可以帮你" } },
            { id: 3, type: "run.completed", data: { reply: "你好！我可以帮你做图和视频。" } },
        ]);
        const all = texts(state.timeline);
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject({ key: "text:reply-0", source: "reply", text: "你好！我可以帮你做图和视频。", done: true });
    });

    it("没有流式回复时仍按原样追加 text:reply（兼容旧事件）", () => {
        const state = run([
            { id: 1, type: "run.planning" },
            { id: 2, type: "canvas.ops", data: { ops: [], reply: "好的。" } },
        ]);
        expect(texts(state.timeline)).toEqual([expect.objectContaining({ key: "text:reply", source: "reply", text: "好的。" })]);
    });

    it("重放同一组事件得到同一条时间线", () => {
        const list: CanvasAgentProcessEvent[] = [...streamed, { id: 5, type: "run.planning.plan_draft_reset", data: { reason: "final", items: [] } }, { id: 6, type: "canvas.ops", data: { ops: [], reply: "好的，我会画一只猫。" } }];
        const once = run(list);
        expect(run(list)).toEqual(once);
        // 断线续收：已处理过的事件被忽略
        expect(list.reduce(reduceCanvasAgentProcess, once)).toBe(once);
    });
});

describe("服务重启后续跑（run.planning.resumed）", () => {
    it("在订阅的事件类型里", () => {
        expect(CANVAS_AGENT_PROCESS_EVENT_TYPES).toContain("run.planning.resumed");
    });

    it("不清空已有过程，追加一条备注，等待中的提问保持 pending", () => {
        const before = run([
            { id: 1, type: "run.planning" },
            { id: 2, type: "run.planning.tool_call", data: { id: "c1", name: "read_canvas", summary: "读取画布", round: 0 } },
            { id: 3, type: "run.planning.tool_result", data: { id: "c1", name: "read_canvas", summary: "已读取", ok: true, round: 0 } },
            { id: 4, type: "run.planning.question", data: { id: "ask-1", status: "pending", questions: [{ id: "q1", question: "要几张？", options: ["1 张", "4 张"] }] } },
        ]);
        const after = reduceCanvasAgentProcess(before, { id: 5, type: "run.planning.resumed", createdAt: 9_000 });
        expect(after.steps).toEqual(before.steps);
        expect(after.question?.status).toBe("pending");
        expect(after.active).toBe(true);
        expect(after.timeline?.at(-1)).toEqual({ kind: "note", key: "note:resumed:5", text: CANVAS_AGENT_RESUMED_NOTE });
        expect(CANVAS_AGENT_RESUMED_NOTE).toBe("服务重启，已从中断处继续");
        // 之后照常收到回答与计划
        const done = run(
            [
                { id: 6, type: "run.planning.question", data: { id: "ask-1", status: "answered", answers: [{ id: "q1", answer: "4 张" }] } },
                { id: 7, type: "canvas.ops", data: { ops: [], reply: "好的，做 4 张。" } },
            ],
            after,
        );
        expect(done.question?.status).toBe("answered");
        expect(done.timeline?.map((item) => item.kind)).toEqual(["step", "step", "note", "text"]);
    });
});
