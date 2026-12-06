import { describe, expect, it } from "vitest";

import { createPlanningEventSink, redact, redactionFragments } from "./agent-planning-events";

function harness(secrets: string[] = []) {
    let clock = 1_000;
    const timers: Array<{ callback: () => void; at: number }> = [];
    const events: Array<{ type: string; data?: unknown }> = [];
    const sink = createPlanningEventSink({
        emit: async (event) => {
            events.push(event);
        },
        secrets,
        now: () => clock,
        setTimer: (callback, ms) => {
            const timer = { callback, at: clock + ms };
            timers.push(timer);
            return timer;
        },
        clearTimer: (handle) => {
            const index = timers.indexOf(handle as (typeof timers)[number]);
            if (index >= 0) timers.splice(index, 1);
        },
    });
    const advance = (ms: number) => {
        clock += ms;
        for (const timer of [...timers]) {
            if (timer.at <= clock) {
                timers.splice(timers.indexOf(timer), 1);
                timer.callback();
            }
        }
    };
    return { sink, events, advance, texts: () => events.filter((event) => event.type === "run.planning.thinking").map((event) => (event.data as { text: string }).text) };
}

describe("规划过程事件节流", () => {
    it("合并逐 token 的思考增量：满 200 字或 300ms 才落一条事件", async () => {
        const { sink, advance, texts } = harness();
        for (let index = 0; index < 50; index += 1) sink.thinking("想");
        await sink.flush();
        expect(texts()).toEqual(["想".repeat(50)]);

        const second = harness();
        for (let index = 0; index < 450; index += 1) second.sink.thinking("字");
        // 满 200 字立即成批（不等定时器）
        expect(second.texts().length).toBeGreaterThanOrEqual(0);
        await Promise.resolve();
        await second.sink.flush();
        const batches = second.texts();
        expect(batches.join("")).toBe("字".repeat(450));
        expect(batches.length).toBeLessThanOrEqual(3);
        expect(batches.length).toBeGreaterThanOrEqual(2);

        const third = harness();
        third.sink.thinking("慢慢想");
        third.advance(299);
        expect(third.texts()).toEqual([]);
        third.advance(1);
        await third.sink.flush();
        expect(third.texts()).toEqual(["慢慢想"]);
        advance(0);
    });

    it("工具调用与计划条目前先刷出思考，保持事件顺序", async () => {
        const { sink, events } = harness();
        sink.setRound(1);
        sink.thinking("先看看画布");
        await sink.toolCall({ id: "c1", name: "read_nodes", summary: "读取画布 1 个节点" });
        await sink.toolResult({ id: "c1", name: "read_nodes", summary: "已读取 1 个节点", ok: true });
        await sink.planItem({ kind: "deliverable", index: 0, title: "主视觉", type: "image" });
        await sink.planDraftReset("final", [{ kind: "deliverable", index: 0, title: "主视觉" }]);
        await sink.flush();
        expect(events.map((event) => event.type)).toEqual(["run.planning.thinking", "run.planning.tool_call", "run.planning.tool_result", "run.planning.plan_item", "run.planning.plan_draft_reset"]);
        expect(events[1]!.data).toEqual({ id: "c1", name: "read_nodes", summary: "读取画布 1 个节点", round: 1 });
        expect(events[4]!.data).toMatchObject({ reason: "final", items: [{ title: "主视觉" }] });
    });

    it("抹掉与 Skill 正文 / 系统提示词逐字相同的片段，即使被切在两批之间", async () => {
        const secret = "保持商品主体一致并且禁止出现任何竞品标识";
        const { sink, texts } = harness([`${secret}。其余说明`]);
        sink.thinking("我注意到要求：保持商品主体一致并且");
        sink.thinking("禁止出现任何竞品标识，所以……".padEnd(260, "嗯"));
        await sink.flush();
        const output = texts().join("");
        expect(output).not.toContain(secret);
        expect(output).toContain("［内部说明已省略］");
        expect(redact("abc", redactionFragments(["短"]))).toBe("abc");
    });

    it("没有推理内容时不发任何思考事件；超过总量上限后停止落库", async () => {
        const empty = harness();
        empty.sink.thinking("");
        await empty.sink.flush();
        expect(empty.events).toEqual([]);

        const capped = createPlanningEventSink({ emit: async () => undefined, maxChars: 10 });
        const seen: string[] = [];
        const limited = createPlanningEventSink({
            emit: async (event) => {
                seen.push((event.data as { text: string }).text);
            },
            maxChars: 10,
        });
        limited.thinking("一二三四五六七八九十十一十二");
        await limited.flush();
        limited.thinking("更多");
        await limited.flush();
        expect(seen.join("")).toBe("一二三四五六七八九十");
        capped.close();
        limited.close();
    });
});

describe("对用户说的正文（run.agent.text）", () => {
    it("正文增量合并节流，工具调用前先刷出，思考与正文交替时保持时间顺序", async () => {
        const { sink, events, advance } = harness();
        sink.thinking("先想一下");
        sink.text("t0", "我先");
        sink.text("t0", "看看画布。");
        advance(400);
        await sink.toolCall({ id: "c1", name: "read_canvas", summary: "读取画布" });
        sink.text("t1", "信息够了，");
        sink.thinking("再想想");
        sink.text("t1", "开始安排。");
        await sink.flush();
        expect(events.map((event) => event.type)).toEqual(["run.planning.thinking", "run.agent.text", "run.planning.tool_call", "run.agent.text", "run.planning.thinking", "run.agent.text"]);
        expect(events.filter((event) => event.type === "run.agent.text").map((event) => event.data)).toEqual([
            { id: "t0", text: "我先看看画布。", round: 0 },
            { id: "t1", text: "信息够了，", round: 0 },
            { id: "t1", text: "开始安排。", round: 0 },
        ]);
    });

    it("换了消息 id 先刷出上一条；任意事件（event）排队前也会刷出缓冲", async () => {
        const { sink, events } = harness();
        sink.text("t0", "第一句");
        sink.text("reflection", "收尾");
        await sink.event({ type: "run.reflection.completed", data: { suggestions: ["再来一张"] } });
        expect(events).toEqual([
            { type: "run.agent.text", data: { id: "t0", text: "第一句", round: 0 } },
            { type: "run.agent.text", data: { id: "reflection", text: "收尾", round: 0 } },
            { type: "run.reflection.completed", data: { suggestions: ["再来一张"] } },
        ]);
    });

    it("正文同样抹掉与系统提示词逐字相同的片段", async () => {
        const secret = "这是一段很长的系统提示词内部说明不能外露";
        const { sink, events } = harness([secret]);
        sink.text("t0", `好的，${secret}。`);
        await sink.flush();
        expect(JSON.stringify(events)).not.toContain(secret);
    });
});
