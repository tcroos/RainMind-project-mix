import { describe, expect, it, vi } from "vitest";

import { createCanvasLiveReporter, planningCanvasRunIds } from "./canvas-agent-live-canvas";

describe("中途读画布：规划期间同步未保存画布", () => {
    it("只挑规划阶段（含规划中断线重连）的 run", () => {
        const stage = (key: string, resumeKey?: string) => ({ key, text: "", ...(resumeKey ? { resumeKey } : {}) });
        expect(
            planningCanvasRunIds({
                a: { runId: "r1", assistantMessageId: "m", paused: false, stage: stage("planning") },
                b: { runId: "r2", assistantMessageId: "m", paused: false, stage: stage("executing") },
                c: { runId: "r3", assistantMessageId: "m", paused: false, stage: stage("reconnecting", "planning") },
                d: { assistantMessageId: "m", paused: false, stage: stage("planning") },
            } as never),
        ).toEqual(["r1", "r3"]);
    });

    it("防抖合并，内容与提交时相同或上次已推过时不重复推", async () => {
        vi.useFakeTimers();
        const post = vi.fn(async () => undefined);
        const reporter = createCanvasLiveReporter({ post, delayMs: 500 });
        reporter.markSubmitted("r1", { nodes: [1] });
        reporter.update(["r1"], () => ({ nodes: [1] }));
        await vi.advanceTimersByTimeAsync(600);
        expect(post).not.toHaveBeenCalled();
        reporter.update(["r1"], () => ({ nodes: [1, 2] }));
        reporter.update(["r1"], () => ({ nodes: [1, 2, 3] }));
        await vi.advanceTimersByTimeAsync(600);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith("r1", { nodes: [1, 2, 3] });
        reporter.update(["r1"], () => ({ nodes: [1, 2, 3] }));
        await vi.advanceTimersByTimeAsync(600);
        expect(post).toHaveBeenCalledTimes(1);
        reporter.update([], () => ({ nodes: [4] }));
        await vi.advanceTimersByTimeAsync(600);
        expect(post).toHaveBeenCalledTimes(1);
        reporter.dispose();
        vi.useRealTimers();
    });
});
