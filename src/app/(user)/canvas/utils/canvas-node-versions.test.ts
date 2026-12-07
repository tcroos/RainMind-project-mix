import { describe, expect, it } from "vitest";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { applyCanvasAgentOps } from "./canvas-agent-ops";
import { archiveCanvasNodeVersion, CANVAS_NODE_VERSION_LIMIT, canvasNodeCurrentVersionIndex, canvasNodeVersionCount, seedCanvasNodeVersion, switchCanvasNodeVersion } from "./canvas-node-versions";

const image = (metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData => ({ id: "hero", type: CanvasNodeType.Image, title: "主视觉", position: { x: 0, y: 0 }, width: 300, height: 300, metadata });

describe("节点版本", () => {
    it("第一次替换把原内容补成第 1 版，新内容成为当前版本；重放同一结果不新增", () => {
        const first = archiveCanvasNodeVersion({ content: "/v1.webp", prompt: "一只猫" }, { content: "/v2.webp", prompt: "一只橘猫" }, 10)!;
        expect(first.versions!.map((item) => item.content)).toEqual(["/v1.webp", "/v2.webp"]);
        expect(first.versionIndex).toBe(1);
        expect(first.versions![0]).toMatchObject({ prompt: "一只猫" });
        const replay = archiveCanvasNodeVersion({ content: "/v2.webp", ...first }, { content: "/v2.webp" }, 11)!;
        expect(replay.versions).toHaveLength(2);
        expect(replay.versionIndex).toBe(1);
        expect(archiveCanvasNodeVersion({}, {})).toBeUndefined();
    });

    it(`最多保留 ${CANVAS_NODE_VERSION_LIMIT} 版`, () => {
        let metadata: CanvasNodeData["metadata"] = { content: "/v0" };
        for (let index = 1; index <= CANVAS_NODE_VERSION_LIMIT + 3; index += 1) metadata = { ...metadata, content: `/v${index}`, ...archiveCanvasNodeVersion(metadata, { content: `/v${index}` }, index) };
        expect(metadata.versions).toHaveLength(CANVAS_NODE_VERSION_LIMIT);
        expect(metadata.versions!.at(-1)!.content).toBe(`/v${CANVAS_NODE_VERSION_LIMIT + 3}`);
        expect(metadata.versionIndex).toBe(CANVAS_NODE_VERSION_LIMIT - 1);
    });

    it("重画开始先记住当前内容；已记录时不改", () => {
        const seeded = seedCanvasNodeVersion({ content: "/v1.webp" }, 1)!;
        expect(seeded).toMatchObject({ versionIndex: 0, versions: [{ content: "/v1.webp" }] });
        expect(seedCanvasNodeVersion({ content: "/v1.webp", ...seeded })).toBeUndefined();
        expect(seedCanvasNodeVersion({})).toBeUndefined();
    });

    it("切换版本把媒体字段整体换到节点上", () => {
        const node = image({ content: "/v2.webp", prompt: "新", naturalWidth: 800, ...archiveCanvasNodeVersion({ content: "/v1.webp", prompt: "旧", naturalWidth: 500 }, { content: "/v2.webp", prompt: "新", naturalWidth: 800 }) });
        expect(canvasNodeVersionCount(node)).toBe(2);
        expect(canvasNodeCurrentVersionIndex(node)).toBe(1);
        const switched = switchCanvasNodeVersion(node, 0);
        expect(switched.metadata).toMatchObject({ content: "/v1.webp", prompt: "旧", naturalWidth: 500, versionIndex: 0, status: "success" });
        expect(switchCanvasNodeVersion(node, 5)).toBe(node);
        expect(canvasNodeCurrentVersionIndex(image())).toBe(-1);
    });

    it("重画 ops：seed 保住原内容进入生成中，结果到达后追加为新版本且保留节点名", () => {
        const start = { projectId: "p", title: "t", selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 }, nodes: [image({ content: "/v1.webp", prompt: "旧", generated: true } as CanvasNodeData["metadata"])], connections: [] };
        const loading = applyCanvasAgentOps(start, [{ type: "update_node", id: "hero", archiveVersion: "seed", metadata: { status: "loading", agentRedrawRunId: "run" } }]);
        expect(loading.nodes[0]!.metadata).toMatchObject({ content: "/v1.webp", status: "loading", versionIndex: 0, versions: [{ content: "/v1.webp" }] });
        const done = applyCanvasAgentOps(loading, [{ type: "update_node", id: "hero", archiveVersion: true, metadata: { content: "/v2.webp", status: "success", agentRedrawRunId: "" } }]);
        expect(done.nodes[0]!.title).toBe("主视觉");
        expect(done.nodes[0]!.metadata).toMatchObject({ content: "/v2.webp", versionIndex: 1 });
        expect(done.nodes[0]!.metadata!.versions!.map((item) => item.content)).toEqual(["/v1.webp", "/v2.webp"]);
        // 连线不连自己
        expect(applyCanvasAgentOps(done, [{ type: "connect_nodes", fromNodeId: "hero", toNodeId: "hero" }]).connections).toEqual([]);
    });
});
