import { describe, expect, it, vi } from "vitest";

import { CanvasProjectStoreError } from "./canvas-project-store";
import { collectRunCanvasWritebackOps, computeCanvasWriteback, writeBackAgentRunCanvas } from "./agent-run-canvas-writeback";

vi.mock("./canvas-project-store", async () => {
    class CanvasProjectStoreError extends Error {
        constructor(
            message: string,
            readonly status: number,
        ) {
            super(message);
        }
    }
    return { CanvasProjectStoreError, getCanvasProject: vi.fn(), updateCanvasProjectMutationPatch: vi.fn() };
});
vi.mock("./agent-run-store", () => ({ getAgentRun: vi.fn(), updateAgentRunById: vi.fn() }));
vi.mock("./creative-runtime-store", () => ({ CREATIVE_RUN_EVENT_BATCH_SIZE: 500, listCreativeRunEvents: vi.fn() }));

const RUN = "run-1";
const planEvent = {
    type: "canvas.ops",
    data: {
        ops: [
            { type: "add_node", id: "out-1", nodeType: "image", title: "主视觉", position: { x: 100, y: 100 }, metadata: { agentRunId: RUN, status: "loading" } },
            { type: "add_node", id: "out-2", nodeType: "text", title: "文案", position: { x: 600, y: 100 }, metadata: { agentRunId: RUN, status: "loading" } },
            { type: "update_node", id: "user-text", metadata: { content: "Agent 改写" } },
            { type: "select_nodes", ids: ["out-1"] },
            { type: "run_image_tool", nodeId: "user-img", tool: "remove_background" },
            { type: "delete_node", id: "user-img" },
        ],
    },
};
const resultEvent = { type: "task.completed", data: { ops: [{ type: "update_node", id: "out-1", metadata: { status: "success", content: "/api/a.png", serverUrl: "/api/a.png" } }] } };
const textResult = { type: "task.completed", data: { ops: [{ type: "update_node", id: "out-2", metadata: { status: "success", content: "最终文案" } }] } };

function project(nodes: Array<Record<string, unknown>>) {
    return { id: "p", title: "画布", updatedAt: "2026-12-05T00:00:00.000Z", nodes, connections: [] } as never;
}
const userNodes = [
    { id: "user-text", type: "text", title: "原文", position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { content: "用户自己的文案" } },
    { id: "user-img", type: "image", title: "原图", position: { x: 0, y: 300 }, width: 200, height: 200, metadata: {} },
];

describe("画布结果服务端写回", () => {
    it("只收集纯数据操作，丢掉选中、图像工具与删除", () => {
        const ops = collectRunCanvasWritebackOps([planEvent, { type: "run.planning.thinking", data: { text: "x" } }, resultEvent]);
        expect(ops.map((op) => op.type)).toEqual(["add_node", "add_node", "update_node", "update_node"]);
    });

    it("关页前占位都没保存：补上结果节点；用户已有节点一律不动", () => {
        const change = computeCanvasWriteback(project(userNodes), RUN, collectRunCanvasWritebackOps([planEvent, resultEvent, textResult]))!;
        expect(change.nodeUpserts.map((node) => node.id).sort()).toEqual(["out-1", "out-2"]);
        expect(change.nodeUpserts.find((node) => node.id === "out-1")!.metadata).toMatchObject({ status: "success", content: "/api/a.png" });
        expect(change.nodeUpserts.find((node) => node.id === "out-2")!.metadata).toMatchObject({ status: "success", content: "最终文案" });
    });

    it("占位已保存但仍在转圈：只更新本 run 的待定节点；已定稿的结果不被覆盖", () => {
        const saved = [
            ...userNodes,
            { id: "out-1", type: "image", title: "主视觉", position: { x: 100, y: 100 }, width: 330, height: 330, metadata: { agentRunId: RUN, status: "loading" } },
            { id: "out-2", type: "text", title: "文案", position: { x: 600, y: 100 }, width: 300, height: 200, metadata: { agentRunId: RUN, status: "success", content: "用户已改过的文案" } },
        ];
        const change = computeCanvasWriteback(project(saved), RUN, collectRunCanvasWritebackOps([planEvent, resultEvent, textResult]))!;
        expect(change.nodeUpserts.map((node) => node.id)).toEqual(["out-1"]);
        expect(change.nodeUpserts[0]!.metadata).toMatchObject({ status: "success" });
    });

    it("浏览器已经应用并保存：没有可写内容", () => {
        const saved = [...userNodes, { id: "out-1", type: "image", title: "主视觉", position: { x: 1, y: 1 }, width: 330, height: 330, metadata: { agentRunId: RUN, status: "success" } }];
        expect(computeCanvasWriteback(project(saved), RUN, collectRunCanvasWritebackOps([resultEvent]))).toBeUndefined();
    });

    it("浏览器回报已接手时跳过；否则写入并记账；409 时重读重算一次", async () => {
        const updateRun = vi.fn(async () => null);
        const base = { id: RUN, userId: "u", surface: "canvas", projectId: "p", status: "completed", tasks: [] };
        const skipped = await writeBackAgentRunCanvas(RUN, { getRun: async () => ({ ...base, canvasClientAppliedAt: 1 }) as never, updateRun: updateRun as never, now: () => 5 });
        expect(skipped).toEqual({ status: "skipped", reason: "browser_applied", at: 5 });

        const patchProject = vi.fn().mockRejectedValueOnce(new CanvasProjectStoreError("conflict", 409)).mockResolvedValueOnce({ projectId: "p", updatedAt: "x", mutationId: "m" });
        const getProject = vi.fn(async () => project(userNodes));
        const written = await writeBackAgentRunCanvas(RUN, {
            getRun: async () => base as never,
            listEvents: async () => [planEvent, resultEvent] as never,
            getProject: getProject as never,
            patchProject: patchProject as never,
            updateRun: updateRun as never,
            now: () => 9,
        });
        expect(written).toMatchObject({ status: "written", at: 9 });
        expect(written!.nodeIds!.sort()).toEqual(["out-1", "out-2"]);
        expect(getProject).toHaveBeenCalledTimes(2);
        expect(patchProject.mock.calls[1]![2]).toMatchObject({ mutationId: `agent-writeback-${RUN}-1`, baseUpdatedAt: "2026-12-05T00:00:00.000Z" });
        // 写回同时记进本 run 的改动日志（撤销本次用）：补写的两个节点都是本 run 新建的（before=null）。
        expect(updateRun).toHaveBeenLastCalledWith(RUN, { canvasWriteback: written, canvasJournal: expect.objectContaining({ runId: RUN }) }, { type: "run.canvas.written", data: { nodeIds: written!.nodeIds } }, ["completed", "failed", "cancelled"]);

        const journal = (updateRun.mock.calls.at(-1) as unknown as [string, { canvasJournal: { nodes: Array<{ id: string; before: unknown }> } }])[1].canvasJournal;
        expect(journal.nodes.map((entry) => [entry.id, entry.before]).sort()).toEqual([["out-1", null], ["out-2", null]]);

        const untouched = await writeBackAgentRunCanvas(RUN, { getRun: async () => ({ ...base, status: "running" }) as never, updateRun: updateRun as never });
        expect(untouched).toBeUndefined();
    });
});
