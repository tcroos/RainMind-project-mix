import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import { draftConflictingNodeIds } from "./canvas-draft-rebase";
import { canvasDraftConflictCount, canvasDraftRestorePromptText, type CanvasProjectDraft, type CanvasProject } from "./use-canvas-store";

const node = (id: string, x = 0, metadata: CanvasNodeData["metadata"] = { content: id }): CanvasNodeData => ({ id, type: CanvasNodeType.Text, title: id, position: { x, y: 0 }, width: 300, height: 200, metadata });

const project = (nodes: CanvasNodeData[], updatedAt: string) => ({ id: "p1", title: "画布", nodes, connections: [], updatedAt, createdAt: "t0" }) as unknown as CanvasProject;

function draftOf(nodes: CanvasNodeData[], baseNodes: CanvasNodeData[], baseNodeIds: string[], baseUpdatedAt = "v1"): CanvasProjectDraft {
    return { version: 1, projectId: "p1", userId: "u1", savedAt: 0, baseUpdatedAt, baseNodeIds, baseNodes, project: { title: "画布", nodes, connections: [] } as unknown as CanvasProjectDraft["project"] };
}

describe("draftConflictingNodeIds", () => {
    const base = [node("a", 0), node("b", 500)];
    it("服务端只改了用户没碰过的节点：不算冲突（单标签页 keepalive / 生成写回推进 updatedAt 的情形）", () => {
        const draftNodes = [node("a", 200), node("b", 500)];
        const serverNodes = [node("a", 0), node("b", 900)];
        expect(draftConflictingNodeIds(draftNodes, serverNodes, { baseNodeIds: ["a", "b"], baseNodes: [base[0]] })).toEqual([]);
    });

    it("同一个字段两边都改了、改得不一样：冲突", () => {
        const draftNodes = [node("a", 200), node("b", 500)];
        const serverNodes = [node("a", 700), node("b", 500)];
        expect(draftConflictingNodeIds(draftNodes, serverNodes, { baseNodeIds: ["a", "b"], baseNodes: [base[0]] })).toEqual(["a"]);
    });

    it("两边改成同一个值：不冲突", () => {
        const draftNodes = [node("a", 200)];
        expect(draftConflictingNodeIds(draftNodes, [node("a", 200)], { baseNodeIds: ["a"], baseNodes: [base[0]] })).toEqual([]);
    });

    it("生成结果字段以服务端为准，不算冲突", () => {
        const baseNode = node("a", 0, { status: "loading", prompt: "猫" });
        const draftNodes = [node("a", 200, { status: "loading", prompt: "猫" })];
        const serverNodes = [node("a", 0, { status: "success", prompt: "猫", content: "/img.png" })];
        expect(draftConflictingNodeIds(draftNodes, serverNodes, { baseNodeIds: ["a"], baseNodes: [baseNode] })).toEqual([]);
    });

    it("用户改过的节点在服务端被删了：冲突", () => {
        expect(draftConflictingNodeIds([node("a", 200)], [], { baseNodeIds: ["a"], baseNodes: [base[0]] })).toEqual(["a"]);
    });

    it("老草稿没有基线信息：无法判断", () => {
        expect(draftConflictingNodeIds([node("a", 200)], [node("a", 0)], {})).toBeNull();
    });
});

describe("恢复草稿弹窗文案", () => {
    it("单标签页、服务端版本号变了但没有冲突：不说「在别处也有更新」", () => {
        const draft = draftOf([node("a", 200), node("b", 500)], [node("a", 0)], ["a", "b"]);
        const server = project([node("a", 0), node("b", 900)], "v2");
        const count = canvasDraftConflictCount(draft, server);
        expect(count).toBe(0);
        const text = canvasDraftRestorePromptText("12/1 11:35", count);
        expect(text).not.toMatch(/别处|覆盖/);
        expect(text).toContain("要恢复这些改动吗");
    });

    it("真冲突：说明几个节点会被覆盖", () => {
        const draft = draftOf([node("a", 200)], [node("a", 0)], ["a"]);
        const server = project([node("a", 700)], "v2");
        expect(canvasDraftConflictCount(draft, server)).toBe(1);
        expect(canvasDraftRestorePromptText("12/1 11:35", 1)).toContain("其中 1 个节点在那之后又被改过");
    });

    it("版本没变一定没有冲突", () => {
        const draft = draftOf([node("a", 200)], [node("a", 0)], ["a"], "v1");
        expect(canvasDraftConflictCount(draft, project([node("a", 700)], "v1"))).toBe(0);
    });

    it("老草稿：不臆断来源", () => {
        const text = canvasDraftRestorePromptText("12/1 11:35", null);
        expect(text).toContain("可能来自生成结果或其他标签页");
        expect(text).not.toContain("在别处也有更新");
    });
});
