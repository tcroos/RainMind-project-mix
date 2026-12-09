import { describe, expect, it } from "vitest";

import { canRetryLane, joinLaneResults, laneFanout, laneParallelWidth, laneRetryTask, laneState, LANE_CONSISTENCY_MARKER, refineLanePrompt, runLanePool } from "./agent-run-lanes";
import type { AgentRun, AgentRunTask } from "./agent-run-store";

function task(id: string, type: AgentRunTask["type"] = "image", extra: Partial<AgentRunTask> = {}): AgentRunTask {
    return { id, title: `镜头 ${id}`, type, status: "ready", prompt: `提示 ${id}`, dependencies: [], attempts: 0, count: 1, ...extra } as AgentRunTask;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("并行分路池", () => {
    it("同时最多 concurrency 路；一路空出来立刻领下一个（不等整批）", async () => {
        let active = 0;
        let peak = 0;
        const items = ["a", "b", "c", "d", "e"];
        const started: string[] = [];
        const durations: Record<string, number> = { a: 40, b: 5, c: 5, d: 5, e: 5 };
        const results = await runLanePool({
            concurrency: 2,
            next: async () => items.shift(),
            work: async (item: string) => {
                active += 1;
                peak = Math.max(peak, active);
                started.push(item);
                await sleep(durations[item]!);
                active -= 1;
                return item.toUpperCase();
            },
        });
        expect(peak).toBe(2);
        // a 很慢：b 做完后 c、d、e 依次在 a 完成前开工。
        expect(started).toEqual(["a", "b", "c", "d", "e"]);
        expect(results.map((item) => item.item)).toEqual(["b", "c", "d", "e", "a"]);
    });

    it("stop 后不再领新任务，已在跑的照常跑完；next 串行调用不会重复派发", async () => {
        const items = [1, 2, 3, 4, 5, 6];
        const taken: number[] = [];
        const results = await runLanePool({
            concurrency: 3,
            next: async () => {
                await sleep(1);
                const item = items.shift();
                if (item !== undefined) taken.push(item);
                return item;
            },
            work: async (item: number) => {
                await sleep(item === 2 ? 2 : 10);
                return item === 2 ? "needs_review" : "completed";
            },
            stop: (result) => result === "needs_review",
        });
        expect(new Set(taken).size).toBe(taken.length);
        expect(results.map((item) => item.item).sort()).toEqual(taken.sort());
        expect(taken).not.toContain(6);
    });

    it("合流按计划顺序，与完成先后无关", () => {
        const tasks = [task("s1"), task("s2"), task("s3")];
        const joined = joinLaneResults(tasks, [
            { item: tasks[2]!, result: "c" },
            { item: tasks[0]!, result: "a" },
            { item: tasks[1]!, result: "b" },
        ]);
        expect(joined.map((item) => item.result)).toEqual(["a", "b", "c"]);
    });
});

describe("分路状态与重试", () => {
    it("≥2 个视觉任务才分路；分路编号按计划顺序只数视觉任务", () => {
        const run = { tasks: [task("txt", "text"), task("s1", "video"), task("s2", "video")] } as AgentRun;
        expect(laneFanout(run)).toBe(true);
        expect(laneFanout({ tasks: [task("s1", "video"), task("t", "text")] } as AgentRun)).toBe(false);
        // 两路互不依赖：同时最多 2 路（并发上限 3 也只能跑 2 路）。
        expect(laneState(run, run.tasks[2]!, 3, "generate")).toEqual({ index: 1, total: 2, concurrency: 2, phase: "generate", retries: 0 });
    });

    it("依赖链不是并行：先出主视觉再加字是 2 步（同时 1 路）；一拖二按最宽一层算", () => {
        const chain = { tasks: [task("base"), task("text-on-top", "image", { dependencies: ["base"] })] } as AgentRun;
        expect(laneParallelWidth(chain.tasks)).toBe(1);
        expect(laneState(chain, chain.tasks[1]!, 2, "generate").concurrency).toBe(1);
        const fan = [task("ref"), task("a", "image", { dependencies: ["ref"] }), task("b", "image", { dependencies: ["ref"] }), task("c", "video", { dependencies: ["a"] })];
        expect(laneParallelWidth(fan)).toBe(2);
        // 依赖经过文本任务也计层；坏数据（环 / 不存在的依赖）不抛错
        expect(laneParallelWidth([task("t", "text"), task("x", "image", { dependencies: ["t"] }), task("y", "image", { dependencies: ["t"] })])).toBe(2);
        expect(laneParallelWidth([task("p", "image", { dependencies: ["q"] }), task("q", "image", { dependencies: ["p"] }), task("r", "image", { dependencies: ["missing"] })])).toBeGreaterThanOrEqual(1);
    });

    it("批量图片追加一致性要求（带简报，插在复盘修正之前），只追加一次；视频不改提示词", () => {
        const run = { tasks: [task("a"), task("b")], videoWorkflow: { brief: "红衣女孩在雨夜奔跑" } } as unknown as AgentRun;
        const refined = refineLanePrompt(run, run.tasks[1]!)!;
        expect(refined).toContain(LANE_CONSISTENCY_MARKER);
        expect(refined).toContain("同一组 2 张中的第 2 张");
        expect(refined).toContain("红衣女孩在雨夜奔跑");
        expect(refineLanePrompt(run, { ...run.tasks[1]!, prompt: refined })).toBeUndefined();
        const corrected = refineLanePrompt(run, { ...run.tasks[0]!, prompt: "提示 a\n\n复盘修正要求：更亮" })!;
        expect(corrected.indexOf(LANE_CONSISTENCY_MARKER)).toBeLessThan(corrected.indexOf("复盘修正要求"));
        expect(refineLanePrompt({ tasks: [task("v1", "video"), task("v2", "video")] } as AgentRun, task("v1", "video"))).toBeUndefined();
    });

    it("本路失败：图片可重试一次，视频（要重新报价）与余额 / 审核类失败不自动重试", () => {
        expect(canRetryLane(task("a", "image", { status: "failed", error: "上游超时" }))).toBe(true);
        expect(canRetryLane(task("a", "image", { status: "failed", error: "上游超时", lane: { index: 0, total: 2, concurrency: 2, phase: "retry", retries: 1 } }))).toBe(false);
        expect(canRetryLane(task("a", "video", { status: "failed", error: "上游超时" }))).toBe(false);
        expect(canRetryLane(task("a", "image", { status: "failed", error: "积分不足" }))).toBe(false);
        expect(canRetryLane(task("a", "image", { status: "completed" }))).toBe(false);
    });

    it("重试回到 ready，保留已完成的子任务、清掉失败结果", () => {
        const failed = task("a", "image", { status: "failed", error: "x", attempts: 1, childTasks: [{ id: "c1", status: "completed" }, { id: "c2", status: "failed" }] as never, result: { url: "x" } });
        const retried = laneRetryTask(failed);
        expect(retried).toMatchObject({ status: "ready", error: undefined, result: undefined, taskId: "c1", taskIds: ["c1"] });
        expect(retried.childTasks).toHaveLength(1);
    });
});
