import { describe, expect, it } from "vitest";

import type { CanvasProject } from "./canvas-project-contract";
import { applyCanvasProjectMutation, createCanvasProjectMutation, hasCanvasProjectMutationChanges } from "./canvas-project-mutation";

function project(): CanvasProject {
    return {
        id: "canvas-one",
        title: "画布",
        createdAt: "2026-08-01T00:00:00.000Z",
        updatedAt: "2026-08-01T00:00:00.000Z",
        nodes: [
            { id: "node-a", type: "text" as CanvasProject["nodes"][number]["type"], title: "A", position: { x: 0, y: 0 }, width: 100, height: 100 },
            { id: "node-b", type: "text" as CanvasProject["nodes"][number]["type"], title: "B", position: { x: 140, y: 0 }, width: 100, height: 100 },
        ],
        connections: [{ id: "edge-a", fromNodeId: "node-a", toNodeId: "node-b" }],
        chatSessions: [{ id: "session-a", title: "会话", messages: [], createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z" }],
        activeChatId: "session-a",
        backgroundMode: "lines",
        showImageInfo: false,
        viewport: { x: 0, y: 0, k: 1 },
    };
}

describe("canvas project mutations", () => {
    it("sends only changed entities and scalar fields", () => {
        const previous = project();
        const next = {
            ...previous,
            title: "新标题",
            nodes: [
                { ...previous.nodes[0], title: "更新后的 A" },
                { id: "node-c", type: previous.nodes[0].type, title: "C", position: { x: 280, y: 0 }, width: 100, height: 100 },
            ],
            connections: [],
            updatedAt: "2026-08-01T00:00:00.001Z",
        };
        const mutation = createCanvasProjectMutation(previous, next, "mutation-one");
        expect(mutation).toMatchObject({ mutationId: "mutation-one", baseUpdatedAt: previous.updatedAt, title: "新标题", nodeDeletes: ["node-b"], connectionDeletes: ["edge-a"] });
        expect(mutation.nodeUpserts?.map((node) => node.id)).toEqual(["node-a", "node-c"]);
        expect(mutation).not.toHaveProperty("chatSessionUpserts");
    });

    it("applies updates in stable order and keeps unrelated data", () => {
        const previous = project();
        const mutation = createCanvasProjectMutation(previous, { ...previous, nodes: [{ ...previous.nodes[0], title: "更新" }], connections: [], updatedAt: "2026-08-01T00:00:00.001Z" }, "mutation-two");
        const applied = applyCanvasProjectMutation(previous, mutation, "2026-08-01T00:00:00.002Z");
        expect(applied.nodes.map((node) => node.id)).toEqual(["node-a"]);
        expect(applied.nodes[0].title).toBe("更新");
        expect(applied.connections).toEqual([]);
        expect(applied.chatSessions).toEqual(previous.chatSessions);
        expect(applied.updatedAt).toBe("2026-08-01T00:00:00.002Z");
    });

    it("recognizes a mutation with no changed fields as a no-op", () => {
        const current = project();
        const mutation = createCanvasProjectMutation(current, { ...current, updatedAt: "2026-08-01T00:00:00.001Z" }, "mutation-empty");

        expect(mutation).toEqual({ mutationId: "mutation-empty", baseUpdatedAt: current.updatedAt });
        expect(hasCanvasProjectMutationChanges(mutation)).toBe(false);
    });

    it("keeps unchanged entities out of the mutation on a large canvas", () => {
        const previous = project();
        const many = Array.from({ length: 700 }, (_, index) => ({
            id: `node-${index}`,
            type: previous.nodes[0].type,
            title: `N${index}`,
            position: { x: index * 10, y: 0 },
            width: 100,
            height: 100,
        }));
        const before = { ...previous, nodes: many };
        const after = { ...previous, nodes: [...many.slice(0, -1), { ...many[many.length - 1], title: "changed" }] };
        const mutation = createCanvasProjectMutation(before, after, "mutation-large");
        expect(mutation.nodeUpserts?.map((node) => node.id)).toEqual([`node-${many.length - 1}`]);
        expect(mutation.nodeDeletes).toBeUndefined();
    });

    it("still detects nested field changes on a previously unchanged entity", () => {
        const previous = project();
        const first = createCanvasProjectMutation(previous, { ...previous, title: "t2" }, "mutation-a");
        expect(first.title).toBe("t2");
        const second = createCanvasProjectMutation(previous, { ...previous, nodes: [{ ...previous.nodes[0], position: { x: 42, y: 0 } }, previous.nodes[1]] }, "mutation-b");
        expect(second.nodeUpserts?.map((node) => node.id)).toEqual(["node-a"]);
    });

    it("ignores object key order (Postgres jsonb reorders keys on read-back)", () => {
        const local = project();
        local.nodes = [{ id: "node-a", type: "image" as CanvasProject["nodes"][number]["type"], title: "A", position: { x: 1, y: 2 }, width: 100, height: 80, metadata: { status: "success", content: "/a.png", task: { taskId: "t1", status: "success" } } }];
        // 同样的内容，键顺序完全打乱，相当于从 jsonb 读回来的版本
        const fromServer = JSON.parse(
            JSON.stringify({ ...local, nodes: [{ metadata: { task: { status: "success", taskId: "t1" }, content: "/a.png", status: "success" }, height: 80, width: 100, position: { y: 2, x: 1 }, title: "A", type: "image", id: "node-a" }] }),
        ) as CanvasProject;
        expect(JSON.stringify(fromServer.nodes)).not.toBe(JSON.stringify(local.nodes));
        expect(hasCanvasProjectMutationChanges(createCanvasProjectMutation(fromServer, local, "key-order"))).toBe(false);
        expect(hasCanvasProjectMutationChanges(createCanvasProjectMutation(local, fromServer, "key-order-2"))).toBe(false);
    });

    it("treats an undefined field like a missing one, but still sees real nested and array-order changes", () => {
        const base = project();
        const withUndefined = { ...base, nodes: [{ ...base.nodes[0], metadata: { status: "success" as const, errorDetails: undefined } }, base.nodes[1]] };
        const plain = { ...base, nodes: [{ ...base.nodes[0], metadata: { status: "success" as const } }, base.nodes[1]] };
        expect(hasCanvasProjectMutationChanges(createCanvasProjectMutation(plain, withUndefined, "undef"))).toBe(false);
        const refsA = { ...base, nodes: [{ ...base.nodes[0], metadata: { references: ["x", "y"] } }, base.nodes[1]] };
        const refsB = { ...base, nodes: [{ ...base.nodes[0], metadata: { references: ["y", "x"] } }, base.nodes[1]] };
        expect(createCanvasProjectMutation(refsA, refsB, "arr").nodeUpserts?.map((node) => node.id)).toEqual(["node-a"]);
        const deepA = { ...base, nodes: [{ ...base.nodes[0], metadata: { task: { taskId: "t1", status: "running" as const } } }, base.nodes[1]] };
        const deepB = { ...base, nodes: [{ ...base.nodes[0], metadata: { task: { status: "success" as const, taskId: "t1" } } }, base.nodes[1]] };
        expect(createCanvasProjectMutation(deepA, deepB, "deep").nodeUpserts?.map((node) => node.id)).toEqual(["node-a"]);
    });
});
