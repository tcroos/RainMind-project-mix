import { describe, expect, it, vi } from "vitest";
import type { CanvasNodeData } from "@/app/(user)/canvas/types";
import { CanvasNodeType } from "@/app/(user)/canvas/types";
import { emptyCanvasAgentRunJournal, recordCanvasAgentJournal } from "@/lib/canvas-agent-run-journal";
import { CanvasProjectStoreError } from "./canvas-project-store";
import { AgentRunUndoError, agentRunUndoAvailability, mergeClientAgentRunJournal, undoAgentRunCanvasOnServer } from "./agent-run-canvas-undo";

const node = (id: string, patch: Partial<CanvasNodeData> = {}): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {}, ...patch });

describe("撤销本次（服务端）", () => {
    const journal = recordCanvasAgentJournal(emptyCanvasAgentRunJournal("run", 1), { nodes: [node("keep")], connections: [] }, { nodes: [node("keep", { title: "Agent 改名" }), node("added")], connections: [] }, 2);
    const run = { id: "run", userId: "u", projectId: "p", surface: "canvas", status: "completed", tasks: [], canvasJournal: journal } as never;

    it("只在画布任务结束后、且未撤销过时可用", () => {
        expect(agentRunUndoAvailability({ surface: "canvas", status: "completed" }).ok).toBe(true);
        expect(agentRunUndoAvailability({ surface: "canvas", status: "running" }).ok).toBe(false);
        expect(agentRunUndoAvailability({ surface: "chat", status: "completed" }).ok).toBe(false);
        expect(agentRunUndoAvailability({ surface: "canvas", status: "completed", canvasUndo: { at: 1, mode: "client", revertedNodeIds: [], conflicts: [] } }).ok).toBe(false);
    });

    it("按日志回退数据库里的画布，409 时重读重算一次，并记下结果", async () => {
        const project = (updatedAt: string) => ({ id: "p", title: "t", updatedAt, nodes: [node("keep", { title: "Agent 改名" }), node("added"), node("mine")], connections: [] });
        const getProject = vi.fn().mockResolvedValueOnce(project("v1")).mockResolvedValueOnce(project("v2"));
        const patchProject = vi.fn().mockRejectedValueOnce(new CanvasProjectStoreError("conflict", 409)).mockResolvedValueOnce({});
        const updateRun = vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ ...(run as object), ...patch }));
        const result = await undoAgentRunCanvasOnServer("run", { getRun: async () => run, getProject: getProject as never, patchProject: patchProject as never, updateRun: updateRun as never, now: () => 9 });
        expect(getProject).toHaveBeenCalledTimes(2);
        expect(patchProject.mock.calls[1]![2]).toMatchObject({ mutationId: "agent-undo-run-1", baseUpdatedAt: "v2", nodeDeletes: ["added"], nodeUpserts: [expect.objectContaining({ id: "keep", title: "keep" })] });
        expect(result.undo).toEqual({ at: 9, mode: "server", revertedNodeIds: ["added", "keep"], conflicts: [] });
        expect(updateRun).toHaveBeenCalledWith("run", { canvasUndo: result.undo }, expect.objectContaining({ type: "run.canvas.undone" }), ["completed", "failed", "cancelled"]);
    });

    it("没有改动日志时报错", async () => {
        await expect(undoAgentRunCanvasOnServer("run", { getRun: async () => ({ ...(run as object), canvasJournal: undefined }) as never })).rejects.toBeInstanceOf(AgentRunUndoError);
    });

    it("合并浏览器上报的日志；空日志不写", async () => {
        const updateRun = vi.fn(async () => null);
        const client = { nodes: [{ id: "x", before: null, after: node("x") }], connectionsAdded: [], connectionsRemoved: [], updatedAt: 0 };
        const merged = await mergeClientAgentRunJournal(run, client, { updateRun: updateRun as never });
        expect(merged!.nodes.map((entry) => entry.id).sort()).toEqual(["added", "keep", "x"]);
        expect(updateRun).toHaveBeenCalledTimes(1);
        updateRun.mockClear();
        expect(await mergeClientAgentRunJournal(run, { nodes: [] }, { updateRun: updateRun as never })).toBe(journal);
        expect(updateRun).not.toHaveBeenCalled();
    });
});
