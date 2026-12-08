import { describe, expect, it } from "vitest";

import type { AgentRunTask } from "./agent-run-store";
import { planToOps, taskCanvasEventOps, taskResultOps } from "./agent-run-canvas-ops";

describe("Agent Canvas result operations", () => {
    it("connects every visible source directly to planned output nodes", () => {
        const task = imageTask({
            targetNodeId: "source-one",
            references: [
                { nodeId: "source-one", type: "image", url: "/one.webp" },
                { nodeId: "source-two", type: "image", url: "/two.webp" },
            ],
        });
        const snapshot = {
            nodes: [
                { id: "source-one", type: "image" },
                { id: "source-two", type: "image" },
            ],
        };
        const plan = { foundation: { brief: {}, direction: {} }, deliverables: [] };

        const ops = planToOps(plan as never, [task], "run", snapshot);

        expect(ops).toContainEqual({ type: "connect_nodes", fromNodeId: "source-one", toNodeId: "output-run-0-0" });
        expect(ops).toContainEqual({ type: "connect_nodes", fromNodeId: "source-two", toNodeId: "output-run-0-0" });
    });

    it("creates additional nodes when one upstream task returns multiple images", () => {
        const task = imageTask({
            targetNodeId: "source-image",
            references: [{ nodeId: "source-image", type: "image", url: "/source.webp" }],
            status: "completed",
            attempts: 1,
            taskId: "child-one",
            taskIds: ["child-one"],
            result: {
                results: [
                    { serverUrl: "/api/generation-log-assets/one.webp", width: 1600, height: 900 },
                    { serverUrl: "/api/generation-log-assets/two.webp", width: 900, height: 1600 },
                ],
            },
        });

        const output = taskResultOps("run", 0, task);

        expect(output.nodeIds).toEqual(["output-run-0-0", "output-run-0-1"]);
        expect(output.ops).toContainEqual(expect.objectContaining({ type: "update_node", id: "output-run-0-0", metadata: expect.objectContaining({ serverUrl: "/api/generation-log-assets/one.webp" }) }));
        expect(output.ops).toContainEqual(expect.objectContaining({ type: "add_node", id: "output-run-0-1", metadata: expect.objectContaining({ serverUrl: "/api/generation-log-assets/two.webp" }) }));
        expect(output.ops).toContainEqual({ type: "connect_nodes", fromNodeId: "source-image", toNodeId: "output-run-0-1" });
    });

    it("preserves every successful result when another child in the batch fails", () => {
        const task = imageTask({
            count: 2,
            status: "failed",
            attempts: 1,
            error: "部分图片生成失败",
            childTasks: [
                {
                    id: "child-success",
                    status: "completed",
                    attempt: 1,
                    result: { results: [{ serverUrl: "/one.webp" }, { serverUrl: "/two.webp" }] },
                },
                { id: "child-failed", status: "failed", attempt: 1, error: "第二个上游任务失败" },
            ],
        });

        const output = taskCanvasEventOps("run", 0, task, "task.failed");

        expect(output?.nodeIds).toEqual(["output-run-0-0", "output-run-0-1", "output-run-0-2"]);
        expect(output?.ops).toContainEqual(expect.objectContaining({ id: "output-run-0-0", metadata: expect.objectContaining({ status: "success", serverUrl: "/one.webp" }) }));
        expect(output?.ops).toContainEqual(expect.objectContaining({ id: "output-run-0-1", metadata: expect.objectContaining({ status: "success", serverUrl: "/two.webp" }) }));
        expect(output?.ops).toContainEqual(expect.objectContaining({ type: "add_node", id: "output-run-0-2", metadata: expect.objectContaining({ status: "error", errorDetails: "第二个上游任务失败" }) }));
    });
});

describe("Agent Canvas redraw in place", () => {
    const snapshot = { nodes: [{ id: "hero", type: "image", metadata: { generated: true, content: "/old.webp", prompt: "旧提示词" } }] };

    it("marks the existing node as redrawing instead of adding a new output node", () => {
        const task = imageTask({ targetNodeId: "hero", replaceNodeId: "hero", references: [{ nodeId: "hero", type: "image", url: "/old.webp" }] });
        const ops = planToOps({ foundation: { brief: {}, direction: {} }, deliverables: [] } as never, [task], "run", snapshot);
        expect(ops.some((op) => op.type === "add_node" && op.id === "hero")).toBe(false);
        expect(ops).toContainEqual(expect.objectContaining({ type: "update_node", id: "hero", archiveVersion: "seed", metadata: expect.objectContaining({ status: "loading", agentRedrawRunId: "run" }) }));
        expect(ops.some((op) => op.type === "connect_nodes" && op.fromNodeId === "hero" && op.toNodeId === "hero")).toBe(false);
    });

    it("redraw node prompt drops internal context blocks", () => {
        const task = imageTask({ targetNodeId: "hero", replaceNodeId: "hero", prompt: "把选中的这张图重画一版：改成夜景\n\n基于画布已有节点进行局部修改：「海报」（原图已作为参考输入）\n\n使用本轮画布引用：@图片1" });
        const ops = planToOps({ foundation: { brief: {}, direction: {} }, deliverables: [] } as never, [task], "run", snapshot);
        expect(ops).toContainEqual(expect.objectContaining({ type: "update_node", id: "hero", metadata: expect.objectContaining({ prompt: "把选中的这张图重画一版：改成夜景" }) }));
    });

    it("writes the result back onto the same node as a new version and keeps the user's title", () => {
        const task = imageTask({ targetNodeId: "hero", replaceNodeId: "hero", status: "completed", attempts: 1, taskId: "child", result: { url: "https://cdn.example.com/new.png", width: 512, height: 512 } });
        const output = taskResultOps("run", 0, task);
        const update = output.ops.find((op) => op.type === "update_node" && op.id === "hero") as Record<string, unknown> | undefined;
        expect(update).toMatchObject({ archiveVersion: true, metadata: { agentRedrawRunId: "" } });
        expect(update?.patch).toBeUndefined();
        expect(output.ops.some((op) => op.type === "add_node")).toBe(false);
    });
});

function imageTask(patch: Partial<AgentRunTask>): AgentRunTask {
    return {
        id: "image-task",
        title: "角色图",
        type: "image",
        prompt: "生成角色图",
        count: 1,
        dependencies: [],
        status: "ready",
        attempts: 0,
        ...patch,
    };
}

describe("产物版式", () => {
    it("互不依赖的产物横排一行、依赖的放下一行，竖版按实际高度留行距；已有内容时整块放到下方", async () => {
        const { agentRunOutputLayout, estimateAgentOutputSize } = await import("./agent-run-canvas-ops");
        expect(estimateAgentOutputSize({ type: "image", ratio: "9:16" })).toEqual({ width: 330, height: 587 });
        expect(estimateAgentOutputSize({ type: "image", ratio: "16:9" })).toEqual({ width: 587, height: 330 });
        expect(estimateAgentOutputSize({ type: "audio", ratio: undefined })).toEqual({ width: 340, height: 120 });
        const tasks = [
            { id: "a", type: "image" as const, ratio: "9:16", count: 2, dependencies: [] },
            { id: "b", type: "image" as const, ratio: "9:16", count: 1, dependencies: [] },
            { id: "c", type: "text" as const, ratio: undefined, count: 1, dependencies: ["a"] },
        ];
        const empty = agentRunOutputLayout(tasks, [2, 1, 0], { nodes: [] });
        expect(empty[0]!.outputs).toEqual([
            { x: 800, y: 96 },
            { x: 800 + 378, y: 96 },
        ]);
        expect(empty[1]!.outputs).toEqual([{ x: 800 + 2 * 378, y: 96 }]);
        expect(empty[2]).toMatchObject({ slotted: true, taskX: 800, taskY: 96 + 587 + 96 });
        const below = agentRunOutputLayout(tasks, [2, 1, 0], { nodes: [{ id: "x", type: "image", title: "x", x: 120, y: 50, width: 300, height: 400, metadata: {} }] });
        expect(below[0]!.taskY).toBe(450 + 160);
        expect(below[0]!.outputs[0]!.x).toBe(120 + 800);
    });
});
