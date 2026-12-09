import { describe, expect, it } from "vitest";
import type { CanvasConnection, CanvasNodeData } from "@/app/(user)/canvas/types";
import { CanvasNodeType } from "@/app/(user)/canvas/types";
import { canvasAgentUndoMutationPatch, computeCanvasAgentRunUndo, emptyCanvasAgentRunJournal, isCanvasAgentRunJournalEmpty, mergeCanvasAgentRunJournals, normalizeCanvasAgentRunJournal, recordCanvasAgentJournal } from "./canvas-agent-run-journal";

const node = (id: string, patch: Partial<CanvasNodeData> = {}, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata, ...patch });
const link = (from: string, to: string): CanvasConnection => ({ id: `${from}-${to}`, fromNodeId: from, toNodeId: to });

describe("画布 Agent 改动日志", () => {
    it("记录新建 / 更新 / 删除，同一节点保留最早的 before 与最新的 after", () => {
        const user = node("user", {}, { content: "/a.webp" });
        const old = node("old");
        const start = { nodes: [user, old], connections: [link("user", "old")] };
        const mid = { nodes: [{ ...user, metadata: { content: "/b.webp" } }, node("new")], connections: [link("user", "new")] };
        const end = { nodes: [{ ...user, metadata: { content: "/c.webp" } }, node("new", { position: { x: 50, y: 0 } })], connections: [link("user", "new")] };
        let journal = recordCanvasAgentJournal(emptyCanvasAgentRunJournal("run", 1), start, mid, 2);
        journal = recordCanvasAgentJournal(journal, mid, end, 3);
        const byId = new Map(journal.nodes.map((entry) => [entry.id, entry]));
        expect(byId.get("user")).toMatchObject({ before: { metadata: { content: "/a.webp" } }, after: { metadata: { content: "/c.webp" } } });
        expect(byId.get("old")).toMatchObject({ before: { id: "old" }, after: null });
        expect(byId.get("new")).toMatchObject({ before: null, after: { position: { x: 50 } } });
        expect(journal.connectionsAdded.map((c) => c.id)).toEqual(["user-new"]);
        expect(journal.connectionsRemoved.map((c) => c.id)).toEqual(["user-old"]);
        expect(journal.updatedAt).toBe(3);
    });

    it("本 run 新建后又删掉的节点不留在日志里；没有变化时原样返回", () => {
        const empty = emptyCanvasAgentRunJournal("run", 1);
        const added = recordCanvasAgentJournal(empty, { nodes: [], connections: [] }, { nodes: [node("tmp")], connections: [] });
        const removed = recordCanvasAgentJournal(added, { nodes: [node("tmp")], connections: [] }, { nodes: [], connections: [] });
        expect(removed.nodes).toEqual([]);
        expect(isCanvasAgentRunJournalEmpty(removed)).toBe(true);
        const same = { nodes: [node("x")], connections: [] };
        expect(recordCanvasAgentJournal(empty, same, { nodes: [node("x")], connections: [] })).toBe(empty);
    });

    it("撤销：新建的删掉、改过的恢复、删掉的放回；用户之后改过的跳过并列进冲突", () => {
        const before = { nodes: [node("a", {}, { content: "/a1" }), node("b"), node("gone")], connections: [link("a", "gone")] };
        const after = { nodes: [node("a", {}, { content: "/a2" }), node("b", { title: "Agent 改名" }), node("n1"), node("n2")], connections: [link("a", "n1")] };
        const journal = recordCanvasAgentJournal(emptyCanvasAgentRunJournal("run"), before, after);
        // 用户之后挪了 n2、改了 b 的名字
        const current = [after.nodes[0]!, node("b", { title: "用户改名" }), after.nodes[2]!, node("n2", { position: { x: 300, y: 0 } }), node("mine")];
        const result = computeCanvasAgentRunUndo(journal, current, [...after.connections, link("mine", "n1")]);
        const ids = result.nodes.map((item) => item.id).sort();
        expect(ids).toEqual(["a", "b", "gone", "mine", "n2"]);
        expect(result.nodes.find((item) => item.id === "a")?.metadata?.content).toBe("/a1");
        expect(result.nodes.find((item) => item.id === "b")?.title).toBe("用户改名");
        expect(result.conflicts.map((item) => [item.id, item.reason]).sort()).toEqual([["b", "user_edited"], ["n2", "user_edited"]]);
        expect(result.removedNodeIds).toEqual(["n1"]);
        expect(result.restoredNodeIds.sort()).toEqual(["a", "gone"]);
        expect(result.connections.map((item) => item.id)).toEqual(["a-gone"]);
        expect(result.connectionsRemoved).toBe(1);
        expect(result.connectionsRestored).toBe(1);
        const patch = canvasAgentUndoMutationPatch({ nodes: current, connections: [...after.connections, link("mine", "n1")] }, result);
        expect(patch.nodeDeletes).toEqual(["n1"]);
        expect(patch.nodeUpserts.map((item) => item.id).sort()).toEqual(["a", "gone"]);
        expect(patch.connectionUpserts.map((item) => item.id)).toEqual(["a-gone"]);
        expect(patch.connectionDeletes.sort()).toEqual(["a-n1", "mine-n1"]);
    });

    it("图片加载后的小幅位移与尺寸、状态变化不算用户改动", () => {
        const journal = recordCanvasAgentJournal(emptyCanvasAgentRunJournal("run"), { nodes: [], connections: [] }, { nodes: [node("n", {}, { status: "loading" })], connections: [] });
        const result = computeCanvasAgentRunUndo(journal, [node("n", { position: { x: 3, y: -2 }, width: 140 }, { status: "success", naturalWidth: 10 })], []);
        expect(result.conflicts).toEqual([]);
        expect(result.nodes).toEqual([]);
    });

    it("被删掉的节点 id 又被占用时不覆盖；用户删掉 Agent 改过的节点时提示无法恢复", () => {
        const journal = recordCanvasAgentJournal(emptyCanvasAgentRunJournal("run"), { nodes: [node("x"), node("y")], connections: [] }, { nodes: [node("y", { title: "改" })], connections: [] });
        const result = computeCanvasAgentRunUndo(journal, [node("x", { title: "新建的同 id" })], []);
        expect(result.conflicts.map((item) => [item.id, item.reason]).sort()).toEqual([["x", "occupied"], ["y", "user_deleted"]]);
    });

    it("合并浏览器与服务端日志：before 取先记的一方，after 取较新的一方；校验外部输入", () => {
        const client = { runId: "run", nodes: [{ id: "a", before: node("a", { title: "原" }), after: node("a", { title: "浏览器" }) }], connectionsAdded: [link("a", "b")], connectionsRemoved: [], updatedAt: 1 };
        const server = { runId: "run", nodes: [{ id: "a", before: node("a", { title: "服务端看到的" }), after: node("a", { title: "写回" }) }, { id: "c", before: null, after: node("c") }], connectionsAdded: [link("a", "b")], connectionsRemoved: [], updatedAt: 2 };
        const merged = mergeCanvasAgentRunJournals(client, server)!;
        expect(merged.nodes.find((entry) => entry.id === "a")).toMatchObject({ before: { title: "原" }, after: { title: "写回" } });
        expect(merged.nodes.map((entry) => entry.id)).toEqual(["a", "c"]);
        expect(merged.connectionsAdded).toHaveLength(1);
        expect(mergeCanvasAgentRunJournals(undefined, server)).toBe(server);

        const normalized = normalizeCanvasAgentRunJournal({ nodes: [{ id: "a", before: null, after: node("a") }, { id: "bad", before: { id: 1 }, after: null }, "x"], connectionsAdded: [{ fromNodeId: "a", toNodeId: "b" }, { fromNodeId: 1 }], updatedAt: "7" }, "run")!;
        expect(normalized.nodes.map((entry) => entry.id)).toEqual(["a"]);
        expect(normalized.connectionsAdded).toEqual([{ id: "a->b", fromNodeId: "a", toNodeId: "b" }]);
        expect(normalized.updatedAt).toBe(7);
        expect(normalizeCanvasAgentRunJournal(null, "run")).toBeUndefined();
    });
});
