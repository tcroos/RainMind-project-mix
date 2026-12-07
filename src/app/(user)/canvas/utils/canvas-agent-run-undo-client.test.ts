import { afterEach, describe, expect, it, vi } from "vitest";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { applyCanvasAgentOps } from "./canvas-agent-ops";
import { clearLocalCanvasAgentJournal, readLocalCanvasAgentJournal, recordLocalCanvasAgentJournal, setCanvasAgentJournalUploader } from "./canvas-agent-run-journal-client";
import { CanvasAgentUndoEmptyError, hasLocalCanvasAgentChanges, undoCanvasAgentRunInBrowser } from "./canvas-agent-run-undo-client";

const node = (id: string, patch: Partial<CanvasNodeData> = {}): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {}, ...patch });
const snapshot = (nodes: CanvasNodeData[]) => ({ projectId: "p", title: "t", selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 }, nodes, connections: [] });

describe("浏览器里的撤销本次", () => {
    afterEach(() => {
        setCanvasAgentJournalUploader(null);
        clearLocalCanvasAgentJournal("run");
        vi.useRealTimers();
    });

    it("应用 ops 时记日志（本地 + 防抖上报），撤销时与服务端日志合并后回退，用户改过的跳过", async () => {
        vi.useFakeTimers();
        const uploads: unknown[] = [];
        setCanvasAgentJournalUploader(async (_runId, journal) => uploads.push(journal));
        const start = snapshot([node("mine", { metadata: { content: "/a" } }), node("hero", { metadata: { content: "/v1", generated: true } as CanvasNodeData["metadata"] })]);
        const planned = applyCanvasAgentOps(start, [
            { type: "add_node", id: "out", nodeType: CanvasNodeType.Image, title: "新图", position: { x: 400, y: 0 } },
            { type: "update_node", id: "hero", archiveVersion: "seed", metadata: { status: "loading" } },
        ]);
        recordLocalCanvasAgentJournal("run", start, planned);
        const done = applyCanvasAgentOps(planned, [{ type: "update_node", id: "hero", archiveVersion: true, metadata: { content: "/v2", status: "success" } }]);
        recordLocalCanvasAgentJournal("run", planned, done);
        expect(hasLocalCanvasAgentChanges("run")).toBe(true);
        expect(readLocalCanvasAgentJournal("run")!.nodes.map((entry) => entry.id).sort()).toEqual(["hero", "out"]);
        expect(uploads).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1000);
        expect(uploads).toHaveLength(1);
        vi.useRealTimers();

        // 服务端写回补了一个节点；用户之后把「新图」挪走了
        const serverJournal = { runId: "run", nodes: [{ id: "late", before: null, after: node("late") }], connectionsAdded: [], connectionsRemoved: [], updatedAt: Date.now() + 1 };
        const api = vi.fn(async (_runId: string, input: { phase: string }) => (input.phase === "plan" ? { journal: serverJournal } : {}));
        const current = [...done.nodes.map((item) => (item.id === "out" ? { ...item, position: { x: 900, y: 0 } } : item)), node("late")];
        const restore = vi.fn();
        const result = await undoCanvasAgentRunInBrowser({ runId: "run", current: () => ({ nodes: current, connections: [] }), onRestore: restore, api: api as never });

        expect(result.revertedNodeIds.sort()).toEqual(["hero", "late"]);
        expect(result.conflicts).toEqual([{ id: "out", title: "新图", reason: "user_edited" }]);
        const [restoredNodes] = restore.mock.calls[0]!;
        expect((restoredNodes as CanvasNodeData[]).find((item) => item.id === "hero")?.metadata).toEqual({ content: "/v1", generated: true });
        expect((restoredNodes as CanvasNodeData[]).map((item) => item.id).sort()).toEqual(["hero", "mine", "out"]);
        expect(api).toHaveBeenLastCalledWith("run", { phase: "client", result });
        expect(hasLocalCanvasAgentChanges("run")).toBe(false);
    });

    it("本地与服务端都没有日志时提示没有可撤销的改动", async () => {
        const api = vi.fn(async () => ({ journal: null }));
        await expect(undoCanvasAgentRunInBrowser({ runId: "run", current: () => ({ nodes: [], connections: [] }), onRestore: vi.fn(), api: api as never })).rejects.toBeInstanceOf(CanvasAgentUndoEmptyError);
        expect(api).toHaveBeenCalledTimes(1);
    });
});
