import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../types";

import { cloneCanvasNodes, cloneNodeTitle, sanitizeClonedNodeMetadata } from "./canvas-node-clone";

function node(id: string, metadata: CanvasNodeData["metadata"] = {}, type = CanvasNodeType.Image): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata };
}

describe("sanitizeClonedNodeMetadata", () => {
    it("drops task, polling, agent, batch, layer-batch and group fields", () => {
        const result = sanitizeClonedNodeMetadata({
            content: "https://example.com/a.png",
            prompt: "cat",
            status: "loading",
            task: { id: "t1" } as never,
            imageTask: { id: "i1", kind: "generate" as never, model: "m" },
            videoTask: { id: "v1", provider: "generation", model: "m", pollPath: "/poll" },
            videoTaskRequest: { clientRequestId: "c", attemptNo: 1 },
            audioTask: { id: "a1", model: "m" },
            textTask: { id: "x1", model: "m" },
            uploadState: "uploading",
            errorDetails: "boom",
            agentRunId: "run",
            agentTaskId: "task",
            agentTaskStatus: "running",
            agentGenerationTaskIds: ["g"],
            imageLayerTaskId: "layer-task",
            imageLayerBatch: { grant: "g", slotId: "s" },
            isBatchRoot: true,
            batchRootId: "root",
            batchChildIds: ["c1"],
            primaryImageId: "c1",
            imageBatchExpanded: true,
            groupId: "group-old",
        });
        expect(result).toEqual({ content: "https://example.com/a.png", prompt: "cat", status: "success", isBatchRoot: false, imageBatchExpanded: false });
    });

    it("resets a node without content to idle and does not mutate the source", () => {
        const source = { status: "loading" as const, imageTask: { id: "i1", kind: "generate" as never, model: "m" } };
        expect(sanitizeClonedNodeMetadata(source)).toEqual({ status: "idle" });
        expect(source.imageTask.id).toBe("i1");
    });
});

describe("cloneNodeTitle", () => {
    it("uses a single Chinese suffix", () => {
        expect(cloneNodeTitle("Cat")).toBe("Cat 副本");
        expect(cloneNodeTitle("Cat 副本")).toBe("Cat 副本");
        expect(cloneNodeTitle("Cat Copy")).toBe("Cat 副本");
    });
});

describe("cloneCanvasNodes", () => {
    it("remaps ids, offsets positions and keeps only connections inside the selection", () => {
        const nodes = [node("a"), node("b")];
        const connections: CanvasConnection[] = [
            { id: "ab", fromNodeId: "a", toNodeId: "b" },
            { id: "xb", fromNodeId: "outside", toNodeId: "b" },
        ];
        let counter = 0;
        const result = cloneCanvasNodes(nodes, connections, { x: 10, y: 20 }, (item) => `${item.id}-new`, () => `conn-${++counter}`);
        expect(result.nodes.map((item) => item.id)).toEqual(["a-new", "b-new"]);
        expect(result.nodes[0].position).toEqual({ x: 10, y: 20 });
        expect(result.connections).toEqual([{ id: "conn-1", fromNodeId: "a-new", toNodeId: "b-new" }]);
    });

    it("maps a fully copied group to a new group and drops a lone member's group", () => {
        const nodes = [node("a", { groupId: "g1" }), node("b", { groupId: "g1" }), node("c", { groupId: "g2" })];
        const result = cloneCanvasNodes(nodes, [], { x: 0, y: 0 }, undefined, undefined, () => "g-new");
        expect(result.nodes[0].metadata?.groupId).toBe("g-new");
        expect(result.nodes[1].metadata?.groupId).toBe("g-new");
        expect(result.nodes[2].metadata?.groupId).toBeUndefined();
    });

    it("detaches pasted batch children from the original root", () => {
        const nodes = [node("child", { batchRootId: "root", content: "u", status: "success" })];
        const result = cloneCanvasNodes(nodes, [], { x: 0, y: 0 });
        expect(result.nodes[0].metadata?.batchRootId).toBeUndefined();
        expect(result.nodes[0].id).not.toBe("child");
    });
});
