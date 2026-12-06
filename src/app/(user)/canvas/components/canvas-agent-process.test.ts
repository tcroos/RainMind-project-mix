import { describe, expect, it } from "vitest";

import { canvasAgentPlanItemLabel, canvasAgentThinkingSeconds, compactCanvasAgentProcess, emptyCanvasAgentProcess, hasCanvasAgentProcessContent, reduceCanvasAgentProcess, type CanvasAgentProcessEvent } from "./canvas-agent-process";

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
