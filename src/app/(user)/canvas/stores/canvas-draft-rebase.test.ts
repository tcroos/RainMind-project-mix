import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import { rebaseDraftNodesOnServer, serverGenerationIsAhead } from "./canvas-draft-rebase";

function imageNode(id: string, metadata: CanvasNodeData["metadata"], extra: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return { id, type: CanvasNodeType.Image, title: id, position: { x: 0, y: 0 }, width: 300, height: 300, metadata, ...extra };
}

const loadingDraft = imageNode("img", { prompt: "猫", status: "loading", imageTask: { id: "task-1", kind: "generation", model: "mock-image" }, task: { taskId: "task-1", status: "running" } });
const successServer = imageNode(
    "img",
    { prompt: "猫", status: "success", content: "/r/1.webp", serverUrl: "/r/1.webp", storageKey: "k1", naturalWidth: 1024, naturalHeight: 768, imageTask: { id: "task-1", kind: "generation", model: "mock-image" }, task: { taskId: "task-1", status: "success" } },
    { width: 400, height: 300 },
);

describe("rebase local draft onto the server version", () => {
    it("never rolls a finished result back to 'generating'", () => {
        expect(serverGenerationIsAhead(successServer, loadingDraft)).toBe(true);
        const [rebased] = rebaseDraftNodesOnServer([loadingDraft], [successServer]);
        expect(rebased.metadata).toMatchObject({ status: "success", content: "/r/1.webp", serverUrl: "/r/1.webp", task: { status: "success" } });
        expect(rebased.width).toBe(400);
        expect(rebased.height).toBe(300);
    });

    it("keeps the user's own edits (position, prompt) while taking the server's result", () => {
        const draft = { ...loadingDraft, position: { x: 900, y: 40 }, metadata: { ...loadingDraft.metadata, prompt: "改过的猫" } };
        const [rebased] = rebaseDraftNodesOnServer([draft], [successServer]);
        expect(rebased.position).toEqual({ x: 900, y: 40 });
        expect(rebased.metadata?.prompt).toBe("改过的猫");
        expect(rebased.metadata?.status).toBe("success");
    });

    it("takes a terminal failure of the same task instead of resuming 'generating'", () => {
        const failed = imageNode("img", { prompt: "猫", status: "error", errorDetails: "上游失败", imageTask: { id: "task-1", kind: "generation", model: "mock-image" }, task: { taskId: "task-1", status: "error" } });
        const [rebased] = rebaseDraftNodesOnServer([loadingDraft], [failed]);
        expect(rebased.metadata).toMatchObject({ status: "error", errorDetails: "上游失败" });
    });

    it("does not override a new generation the user started in the draft (different task id)", () => {
        const newTask = imageNode("img", { prompt: "狗", status: "loading", imageTask: { id: "task-2", kind: "generation", model: "mock-image" }, task: { taskId: "task-2", status: "running" } });
        expect(serverGenerationIsAhead(successServer, newTask)).toBe(false);
        expect(rebaseDraftNodesOnServer([newTask], [successServer])[0]).toBe(newTask);
    });

    it("leaves nodes alone when the server is not ahead, and returns the same array when nothing changed", () => {
        const draftNodes = [successServer, imageNode("new-only-in-draft", { status: "idle" })];
        expect(rebaseDraftNodesOnServer(draftNodes, [successServer])).toBe(draftNodes);
        const idleServer = imageNode("img", { status: "idle" });
        expect(rebaseDraftNodesOnServer([loadingDraft], [idleServer])[0]).toBe(loadingDraft);
    });

    it("drops stale draft-only result keys the server no longer has", () => {
        const draft = imageNode("img", { status: "loading", errorDetails: "旧错误", imageTask: { id: "task-1", kind: "generation", model: "m" } });
        const [rebased] = rebaseDraftNodesOnServer([draft], [successServer]);
        expect(rebased.metadata && "errorDetails" in rebased.metadata).toBe(false);
    });

    describe("three-way merge with the draft's base (new drafts)", () => {
        // 真实数据（3001 实测）：结果落地时服务端把节点宽 587→588、x 426.5→426，并去掉 imageTask
        const baseLoading = imageNode("img", { prompt: "猫", status: "loading", imageTask: { id: "task-1", kind: "generation", model: "m" }, task: { taskId: "task-1", status: "running" } }, { position: { x: 426.5, y: 100 }, width: 587, height: 330 });
        const serverDone = imageNode("img", { prompt: "猫", status: "success", content: "/r.png", task: { taskId: "task-1", status: "success" } }, { position: { x: 426, y: 100 }, width: 588, height: 330 });

        it("uses the server version for a node the user did not touch in the draft", () => {
            const [rebased] = rebaseDraftNodesOnServer([baseLoading], [serverDone], { baseNodeIds: ["img"], baseNodes: [] });
            expect(rebased).toBe(serverDone);
        });

        it("layers only the user's edited fields on top of the server node", () => {
            const draft = { ...baseLoading, position: { x: 900, y: 40 }, metadata: { ...baseLoading.metadata, prompt: "改过的猫" } };
            const [rebased] = rebaseDraftNodesOnServer([draft], [serverDone], { baseNodeIds: ["img"], baseNodes: [baseLoading] });
            expect(rebased.position).toEqual({ x: 900, y: 40 });
            expect(rebased.width).toBe(588);
            expect(rebased.metadata).toMatchObject({ prompt: "改过的猫", status: "success", content: "/r.png", task: { status: "success" } });
            expect(rebased.metadata?.imageTask).toBeUndefined();
        });

        it("keeps nodes added on the server after the draft, and keeps the user's deletions", () => {
            const keep = imageNode("keep", { status: "idle" });
            const deletedByUser = imageNode("gone", { status: "idle" });
            const agentAdded = imageNode("agent-new", { status: "success", content: "/a.png" });
            const rebased = rebaseDraftNodesOnServer([keep], [keep, deletedByUser, agentAdded], { baseNodeIds: ["keep", "gone"], baseNodes: [] });
            expect(rebased.map((item) => item.id)).toEqual(["keep", "agent-new"]);
        });

        it("still guards the result even if the user's edit touched a result field", () => {
            const draft = { ...baseLoading, metadata: { ...baseLoading.metadata, status: "loading" as const, errorDetails: "x" } };
            const [rebased] = rebaseDraftNodesOnServer([draft], [serverDone], { baseNodeIds: ["img"], baseNodes: [baseLoading] });
            expect(rebased.metadata?.status).toBe("success");
        });
    });

    it("same task, same terminal status: the server's bookkeeping wins (client and worker stamp task.updatedAt differently)", () => {
        // 3001 实测：草稿与服务端唯一差别是 metadata.task.updatedAt
        const draft = { ...successServer, position: { x: 5, y: 5 }, metadata: { ...successServer.metadata, task: { ...successServer.metadata!.task, updatedAt: 1796109606961 } } };
        const server = { ...successServer, position: { x: 5, y: 5 }, metadata: { ...successServer.metadata, task: { ...successServer.metadata!.task, updatedAt: 1796109604611 } } };
        const [rebased] = rebaseDraftNodesOnServer([draft], [server]);
        expect(rebased.metadata?.task?.updatedAt).toBe(1796109604611);
    });
});
