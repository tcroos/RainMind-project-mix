import { describe, expect, it } from "vitest";

import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import type { CreativeAgentRun } from "@/services/api/creative";

import {
    buildCreativeStackSlots,
    creativeExpandedGrid,
    creativeExpandedGridWidth,
    creativeGenerationStage,
    creativeRoundExpectedCount,
    creativeSinglePendingSize,
    creativeStackAreaWidth,
    creativeStackBoxSize,
    creativeStackCardSize,
    estimateCreativeProgress,
    expectedCreativeGenerationSeconds,
} from "./creative-result-stack-model";

describe("buildCreativeStackSlots", () => {
    it("orders ready → pending → failed so a finished slot is replaced in place", () => {
        const run = runOf({ status: "running", tasks: [task("t1", 4, "running")] });
        const slots = buildCreativeStackSlots({ assets: [image("a", 1920, 1080, "t1")], run, fallbackRatio: "16:9", running: true, expectedCount: 4 });
        expect(slots.map((slot) => slot.kind)).toEqual(["ready", "pending", "pending", "pending"]);
        expect(slots[1]!.ratio).toBeCloseTo(16 / 9);
    });

    it("fills the missing copies of a failed task with failed slots (3 ready + 1 failed)", () => {
        const run = runOf({ status: "failed", tasks: [task("t1", 4, "failed", "上游超时")] });
        const assets = ["a", "b", "c"].map((id) => image(id, 1672, 941, "t1"));
        const slots = buildCreativeStackSlots({ assets, run, fallbackRatio: "16:9", running: false });
        expect(slots.map((slot) => slot.kind)).toEqual(["ready", "ready", "ready", "failed"]);
        expect(slots[3]).toMatchObject({ kind: "failed", error: "上游超时" });
    });

    it("counts failures per task when several models share a round", () => {
        const run = runOf({ status: "failed", tasks: [task("t1", 2, "completed"), task("t2", 2, "failed")] });
        const assets = [image("a", 1024, 1024, "t1"), image("b", 1024, 1024, "t1"), image("c", 1024, 1024, "t2")];
        const slots = buildCreativeStackSlots({ assets, run, running: false });
        expect(slots.filter((slot) => slot.kind === "failed")).toHaveLength(1);
        expect(slots).toHaveLength(4);
    });

    it("never invents pending slots once the round has stopped", () => {
        const run = runOf({ status: "cancelled", tasks: [task("t1", 4, "cancelled")] });
        expect(buildCreativeStackSlots({ assets: [image("a", 1024, 1024, "t1")], run, running: false, expectedCount: 4 })).toHaveLength(1);
    });

    it("falls back to the first ready image ratio when the size is auto", () => {
        const slots = buildCreativeStackSlots({ assets: [image("a", 768, 1024, "t1")], run: runOf({ status: "running", tasks: [task("t1", 2, "running")] }), fallbackRatio: "auto", running: true, expectedCount: 2 });
        expect(slots[1]!.ratio).toBeCloseTo(0.75);
    });
});

describe("stack and grid geometry", () => {
    it("keeps the folded front card ~400 (landscape) / 340 (square) wide and at most 440px tall", () => {
        expect(creativeStackCardSize(16 / 9)).toEqual({ width: 400, height: 225 });
        expect(creativeStackCardSize(1)).toEqual({ width: 340, height: 340 });
        expect(creativeStackCardSize(3 / 4)).toEqual({ width: 330, height: 440 });
        expect(creativeStackCardSize(9 / 16)).toEqual({ width: 248, height: 440 });
    });

    it("centres the folded stack inside the width the expanded grid will take", () => {
        expect(creativeStackAreaWidth(16 / 9, 4)).toBe(728);
        expect(creativeStackAreaWidth(3 / 4, 4)).toBe(864);
        expect(creativeStackAreaWidth(1, 2)).toBe(528);
        /* 2 张竖图网格 428 宽，图堆首图 330 也装得下 */
        expect(creativeStackAreaWidth(3 / 4, 2)).toBe(428);
        expect(creativeStackBoxSize(16 / 9)).toEqual({ card: { width: 400, height: 225 }, width: 460, height: 257 });
    });

    it("uses 2 columns for landscape, 2×2 / 3 for square and up to 4 for portrait", () => {
        expect(creativeExpandedGrid(16 / 9, 4)).toMatchObject({ orientation: "landscape", columns: 2 });
        expect(creativeExpandedGrid(1, 3)).toMatchObject({ orientation: "square", columns: 3 });
        expect(creativeExpandedGrid(1, 4)).toMatchObject({ orientation: "square", columns: 2 });
        expect(creativeExpandedGrid(1, 6)).toMatchObject({ orientation: "square", columns: 3 });
        expect(creativeExpandedGrid(3 / 4, 4)).toMatchObject({ orientation: "portrait", columns: 4 });
        expect(creativeExpandedGrid(9 / 16, 2)).toMatchObject({ orientation: "portrait", columns: 2 });
        /* 4 张横图不再铺满整行：网格最宽 2×360 + 间距 */
        expect(creativeExpandedGridWidth(16 / 9, 4)).toBe(728);
    });

    it("sizes a single pending card like a single result", () => {
        expect(creativeSinglePendingSize(16 / 9)).toEqual({ width: 440, height: 248 });
        expect(creativeSinglePendingSize(9 / 16).height).toBe(480);
    });
});

describe("estimated progress and stage", () => {
    it("rises monotonically, reaches ~90% at the expected time and stops at 95%", () => {
        const values = [0, 5, 10, 20, 30, 45, 60, 120, 600].map((seconds) => estimateCreativeProgress(seconds, 45));
        values.slice(1).forEach((value, index) => expect(value).toBeGreaterThanOrEqual(values[index]!));
        expect(values[0]).toBe(0);
        expect(estimateCreativeProgress(45, 45)).toBeCloseTo(0.9, 5);
        expect(values.at(-1)).toBeLessThanOrEqual(0.95);
        expect(estimateCreativeProgress(10_000, 45)).toBeCloseTo(0.95, 3);
    });

    it("maps run status and progress copy to 排队中 / 生成中 / 即将完成 / 已暂停", () => {
        expect(creativeGenerationStage({ runStatus: "planning", progressText: "正在理解你的想法", estimate: 0.5 })).toBe("queued");
        expect(creativeGenerationStage({ runStatus: undefined, progressText: "", estimate: 0 })).toBe("queued");
        expect(creativeGenerationStage({ runStatus: "running", progressText: "正在处理「生成」", estimate: 0.4 })).toBe("generating");
        expect(creativeGenerationStage({ runStatus: "running", progressText: "正在处理「生成」", estimate: 0.88 })).toBe("finishing");
        expect(creativeGenerationStage({ runStatus: "running", progressText: "检查完成，正在整理结果", estimate: 0.2 })).toBe("finishing");
        expect(creativeGenerationStage({ runStatus: "paused", progressText: "", estimate: 0.2 })).toBe("paused");
    });

    it("expects the median duration of the same model's finished runs, else remembered, else default", () => {
        const current = runOf({ id: "now", status: "running", tasks: [task("t1", 4, "running", undefined, "model-a")] });
        const history = [30, 50, 70].map((seconds, index) => runOf({ id: `h${index}`, status: "completed", createdAt: 1_000, updatedAt: 1_000 + seconds * 1000, tasks: [task("t", 4, "completed", undefined, "model-a")] }));
        const otherModel = runOf({ id: "x", status: "completed", createdAt: 1_000, updatedAt: 500_000, tasks: [task("t", 1, "completed", undefined, "model-b")] });
        expect(expectedCreativeGenerationSeconds({ run: current, mode: "image", history: [...history, otherModel] })).toEqual({ seconds: 50, source: "history" });
        expect(expectedCreativeGenerationSeconds({ run: current, mode: "image", history: [], remembered: { "model-a": [20, 40] } })).toEqual({ seconds: 30, source: "history" });
        expect(expectedCreativeGenerationSeconds({ run: current, mode: "image", history: [] })).toEqual({ seconds: 45, source: "default" });
        expect(expectedCreativeGenerationSeconds({ run: undefined, mode: "video", history: [] }).seconds).toBe(150);
    });

    it("prefers server timings when present", () => {
        const current = runOf({ id: "now", status: "running", tasks: [task("t1", 1, "running", undefined, "m")] });
        const finished = runOf({ id: "h", status: "completed", createdAt: 0, updatedAt: 999_000, timings: { requestAcceptedAt: 1_000, allResultsReadyAt: 21_000 }, tasks: [task("t", 1, "completed", undefined, "m")] });
        expect(expectedCreativeGenerationSeconds({ run: current, mode: "image", history: [finished] }).seconds).toBe(20);
    });

    it("counts planned outputs across tasks, falling back to preferences", () => {
        expect(creativeRoundExpectedCount(runOf({ status: "running", tasks: [task("a", 2, "running"), task("b", 2, "running")] }), "image")).toBe(4);
        expect(creativeRoundExpectedCount(undefined, "image", 3)).toBe(3);
    });
});

function task(id: string, count: number, status: CreativeAgentRun["tasks"][number]["status"], error?: string, model = "gpt-image"): CreativeAgentRun["tasks"][number] {
    return { id, title: "生成", type: "image", model, ratio: "16:9", count, status, error };
}

function runOf(partial: Partial<CreativeAgentRun>): CreativeAgentRun {
    return { id: "run", conversationId: "c", inputMessageId: "u", assistantMessageId: "a", status: "running", assetIds: [], tasks: [], ...partial };
}

function image(id: string, width: number, height: number, taskId: string): CreativeAsset {
    return { id, userId: "u", conversationId: "c", messageId: "a", sourceRunId: "run", ordinal: 0, type: "image", status: "ready", title: id, serverUrl: `/${id}.png`, width, height, metadata: { agentTaskId: taskId }, createdAt: 1, updatedAt: 1 };
}
