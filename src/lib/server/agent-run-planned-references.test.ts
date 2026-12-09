import { describe, expect, it } from "vitest";

import { plannedCanvasNodeReferences } from "./agent-run-execution";
import { canvasSnapshotNodes } from "./agent-run-task-input";

const nodes = canvasSnapshotNodes({
    nodes: [
        { id: "char", type: "image", title: "角色设定·小林", metadata: { remoteUrl: "https://cdn.example/char.png" } },
        { id: "scene", type: "image", title: "场景·屋顶", metadata: { url: "https://cdn.example/scene.png" } },
        { id: "frame", type: "image", title: "分镜图·镜头1", metadata: { serverUrl: "/api/media/frame.png" } },
        { id: "local", type: "image", title: "本地", metadata: { dataUrl: "data:image/png;base64,AAAA" } },
        { id: "text", type: "text", title: "简报", metadata: { content: "x" } },
    ],
});

describe("规划点名的参考图节点", () => {
    it("图片任务：按顺序取有远程地址的图片节点，跳过文本 / 本地未上传 / 已引用的节点", () => {
        expect(plannedCanvasNodeReferences(["char", "text", "local", "scene", "missing"], nodes, "image")).toEqual([
            { nodeId: "char", url: "https://cdn.example/char.png", type: "image" },
            { nodeId: "scene", url: "https://cdn.example/scene.png", type: "image" },
        ]);
        expect(plannedCanvasNodeReferences(["char", "scene"], nodes, "image", new Set(["char"]))).toEqual([{ nodeId: "scene", url: "https://cdn.example/scene.png", type: "image" }]);
    });
    it("视频任务：只取第一张并作为首帧；文本 / 音频任务不带", () => {
        expect(plannedCanvasNodeReferences(["frame", "char"], nodes, "video")).toEqual([{ nodeId: "frame", url: "/api/media/frame.png", type: "image", role: "first_frame" }]);
        expect(plannedCanvasNodeReferences(["char"], nodes, "text")).toEqual([]);
        expect(plannedCanvasNodeReferences(undefined, nodes, "image")).toEqual([]);
    });
});
