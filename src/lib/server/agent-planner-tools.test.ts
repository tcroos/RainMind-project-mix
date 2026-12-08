import { describe, expect, it, vi } from "vitest";

import { canvasFullReadSnapshot, normalizeAgentRunCanvasSnapshot } from "./agent-run-canvas-snapshot";
import { agentPlannerTools, executePlannerReadTool, loadPlannerCanvasView, plannerToolCallSummary, type PlannerCanvasView } from "./agent-planner-tools";

const longText = "很长的文案".repeat(300);
const submission = {
    title: "发布会",
    selectedNodeIds: ["img-1"],
    nodes: [
        { id: "img-1", ref: "n1", label: "图片1", type: "image", title: "主视觉", x: 0, y: 0, width: 400, height: 300, metadata: { url: "/api/reference-assets/a.png", content: "主视觉提示词" } },
        ...Array.from({ length: 70 }, (_, index) => ({ id: `text-${index + 2}`, ref: `n${index + 2}`, type: "text", title: `文案 ${index + 2}`, x: index * 10, y: 0, metadata: { content: index === 0 ? longText : `文案内容 ${index + 2}` } })),
        { id: "img-72", ref: "n72", type: "image", title: "未选中的图", metadata: { url: "/api/generation-log-assets/b.png" } },
    ],
    connections: [{ id: "c", fromNodeId: "text-2", toNodeId: "text-3" }],
};

function run(createdAt = 10_000) {
    return { userId: "user", projectId: "project", createdAt, snapshot: normalizeAgentRunCanvasSnapshot(submission, "project"), canvasReadSnapshot: canvasFullReadSnapshot(submission, "project") };
}

describe("规划只读工具的数据来源", () => {
    it("有选区时规划快照只给轮廓，只读工具仍能读到选区外节点全文（不受 60 节点预算裁剪）", async () => {
        const current = run();
        expect(current.snapshot.nodes.find((node) => node.id === "text-2")!.metadata.content).toBeUndefined();
        const view = await loadPlannerCanvasView(current);
        expect(view.source).toBe("submitted");
        expect(view.nodes).toHaveLength(72);
        expect(view.selectedNodeRefs).toEqual(["n1"]);
        const result = await executePlannerReadTool("read_nodes", JSON.stringify({ nodeIds: ["n2", "n999"] }), { loadView: async () => view, loadImage: async () => "" });
        const payload = JSON.parse(result.content) as { nodes: Array<{ ref: string; content: string }>; notFound: string[] };
        expect(payload.nodes[0]!.ref).toBe("n2");
        expect(payload.nodes[0]!.content).toBe(longText);
        expect(payload.notFound).toEqual(["n999"]);
        expect(result.readNodeIds).toEqual(["text-2"]);
        expect(result.summary).toBe("已读取 1 个节点，1 个未找到");
    });

    it("数据库里画布在提交后保存了新版本时以新版本为准，短 ID 沿用提交编号，新增节点标注不可引用", async () => {
        const loadProject = vi.fn(async () => ({
            updatedAt: new Date(20_000).toISOString(),
            title: "发布会（已改）",
            nodes: [
                { id: "text-2", type: "text", title: "文案 2", position: { x: 5, y: 6 }, width: 200, height: 100, metadata: { content: "用户提交后改过的文案" } },
                { id: "brand-new", type: "text", title: "新节点", position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { content: "新内容" } },
            ],
            connections: [],
        }));
        const view = await loadPlannerCanvasView(run(10_000), loadProject as never);
        expect(loadProject).toHaveBeenCalledWith("project", "user");
        expect(view.source).toBe("saved");
        expect(view.nodes.find((node) => node.id === "text-2")).toMatchObject({ ref: "n2", metadata: { content: "用户提交后改过的文案" } });
        expect(view.nodes.find((node) => node.id === "brand-new")).toMatchObject({ addedAfterSubmit: true });
        expect(view.nodes.find((node) => node.id === "brand-new")!.ref).toBeUndefined();
        expect(view.removedNodeRefs).toContain("n1");
        const page = await executePlannerReadTool("read_canvas", "{}", { loadView: async () => view, loadImage: async () => "" });
        expect(page.content).toContain("提交后新增，本轮计划不能引用");
        expect(page.content).toContain("画布在提交后已保存了更新版本");
    });

    it("规划期间浏览器推来的未保存画布比数据库版本新时优先读它；数据库更新时再以数据库为准", async () => {
        const liveNodes = [{ id: "text-2", type: "text", title: "文案 2", x: 0, y: 0, metadata: { content: "还没保存的改动" } }, { id: "draft", type: "text", title: "草稿", metadata: { content: "刚加的" } }];
        const savedProject = async () => ({ updatedAt: new Date(20_000).toISOString(), title: "已保存", nodes: [{ id: "text-2", type: "text", title: "文案 2", position: { x: 0, y: 0 }, width: 1, height: 1, metadata: { content: "保存过的旧文案" } }], connections: [] });
        const newer = await loadPlannerCanvasView({ ...run(10_000), liveCanvas: { snapshot: { title: "发布会", nodes: liveNodes, connections: [] }, reportedAt: 25_000 } }, savedProject as never);
        expect(newer.source).toBe("live");
        expect(newer.nodes.find((node) => node.id === "text-2")).toMatchObject({ ref: "n2", metadata: { content: "还没保存的改动" } });
        expect(newer.nodes.find((node) => node.id === "draft")).toMatchObject({ addedAfterSubmit: true });
        const page = await executePlannerReadTool("read_canvas", "{}", { loadView: async () => newer, loadImage: async () => "" });
        expect(page.content).toContain("尚未保存");
        const older = await loadPlannerCanvasView({ ...run(10_000), liveCanvas: { snapshot: { nodes: liveNodes }, reportedAt: 15_000 } }, savedProject as never);
        expect(older.source).toBe("saved");
        const stale = await loadPlannerCanvasView({ ...run(30_000), liveCanvas: { snapshot: { nodes: liveNodes }, reportedAt: 20_000 } });
        expect(stale.source).toBe("submitted");
    });

    it("没有选区时不重复存一份完整快照（规划快照本身就是完整的）", () => {
        expect(canvasFullReadSnapshot({ ...submission, selectedNodeIds: [] })).toBeUndefined();
        expect(canvasFullReadSnapshot(submission)!.selectedNodeIds).toEqual(["img-1"]);
    });

    it("数据库版本不比提交新、或读取失败时使用提交快照", async () => {
        const older = await loadPlannerCanvasView(run(30_000), async () => ({ updatedAt: new Date(20_000).toISOString(), title: "旧", nodes: [], connections: [] }));
        expect(older.source).toBe("submitted");
        const failing = await loadPlannerCanvasView(run(), async () => {
            throw new Error("db down");
        });
        expect(failing.source).toBe("submitted");
    });

    it("read_canvas 分页且内容只给前 120 字；view_images 最多 4 张且只取图片节点", async () => {
        const view = await loadPlannerCanvasView(run());
        const second = await executePlannerReadTool("read_canvas", JSON.stringify({ page: 2, pageSize: 30, nodeType: null }), { loadView: async () => view, loadImage: async () => "" });
        const payload = JSON.parse(second.content) as { page: number; pageCount: number; totalNodes: number; nodes: Array<{ ref: string; preview?: string }> };
        expect(payload).toMatchObject({ page: 2, pageCount: 3, totalNodes: 72 });
        expect(payload.nodes[0]!.ref).toBe("n31");
        const first = JSON.parse((await executePlannerReadTool("read_canvas", JSON.stringify({ page: 1 }), { loadView: async () => view, loadImage: async () => "" })).content) as { nodes: Array<{ ref: string; preview?: string }>; connections: unknown[] };
        expect(first.nodes.find((node) => node.ref === "n2")!.preview!.length).toBeLessThan(140);
        expect(first.connections).toEqual([{ from: "n2", to: "n3" }]);

        const loadImage = vi.fn(async (url: string) => (url.endsWith("a.png") ? "data:image/png;base64,AAA" : ""));
        const images = await executePlannerReadTool("view_images", JSON.stringify({ nodeIds: ["n1", "n2", "n72"] }), { loadView: async () => view, loadImage });
        expect(images.images).toEqual(["data:image/png;base64,AAA"]);
        expect(JSON.parse(images.content)).toMatchObject({ notImage: ["n2"], unavailable: ["n72"] });
        const tooMany = await executePlannerReadTool("view_images", JSON.stringify({ nodeIds: ["n1", "n2", "n3", "n4", "n5"] }), { loadView: async () => view, loadImage });
        expect(tooMany.ok).toBe(false);
    });

    it("对外摘要只含工具名与参数概要", () => {
        expect(plannerToolCallSummary("read_nodes", JSON.stringify({ nodeIds: ["n2", "n3", "n5"] }))).toBe("读取画布 3 个节点：n2、n3、n5");
        expect(plannerToolCallSummary("read_canvas", JSON.stringify({ page: null, nodeType: "image" }))).toBe("浏览画布图片节点概览（第 1 页）");
        expect(plannerToolCallSummary("read_nodes", JSON.stringify({ nodeIds: [] }))).toBe("读取节点内容");
        expect(plannerToolCallSummary("view_images", "{}")).toBe("查看节点画面");
        expect(plannerToolCallSummary("view_images", JSON.stringify({ nodeIds: ["n1"] }))).toBe("查看 1 张节点图片：n1");
        const unknown: PlannerCanvasView = { source: "submitted", title: "", selectedNodeRefs: [], nodes: [], connections: [], removedNodeRefs: [] };
        return expect(executePlannerReadTool("delete_everything", "{}", { loadView: async () => unknown, loadImage: async () => "" })).resolves.toMatchObject({ ok: false });
    });

    it("view_media：图片附原图、视频附关键帧（没有时用封面）；模型不能看图时直接拒绝且不取图", async () => {
        const view = await loadPlannerCanvasView(run());
        const videoNode = { ...view.nodes.find((node) => node.ref === "n72")!, id: "vid", ref: "n99", type: "video", metadata: { url: "http://127.0.0.1:4010/v.mp4", posterUrl: "http://127.0.0.1:4010/p.png" } };
        const withVideo = { ...view, nodes: [...view.nodes, videoNode] } as PlannerCanvasView;
        const loadImage = vi.fn(async (url: string) => `data:image/jpeg;base64,${Buffer.from(url).toString("base64")}`);
        const loadVideoFrames = vi.fn(async () => ["data:image/jpeg;base64,F1", "data:image/jpeg;base64,F2", "data:image/jpeg;base64,F3"]);
        const result = await executePlannerReadTool("view_media", JSON.stringify({ nodeIds: ["n1", "n99", "n2"] }), { loadView: async () => withVideo, loadImage, loadVideoFrames });
        expect(result.ok).toBe(true);
        expect(result.images).toHaveLength(4);
        expect(JSON.parse(result.content)).toMatchObject({ attached: [{ ref: "n1", images: "第 1 张" }, { ref: "n99", images: "第 2–4 张", frames: "首 / 中 / 尾关键帧" }], notMedia: ["n2"] });

        const poster = await executePlannerReadTool("view_media", JSON.stringify({ nodeIds: ["n99"] }), { loadView: async () => withVideo, loadImage, loadVideoFrames: async () => [] });
        expect(JSON.parse(poster.content).attached[0]).toMatchObject({ frames: "封面" });

        loadImage.mockClear();
        const blind = await executePlannerReadTool("view_media", JSON.stringify({ nodeIds: ["n1"] }), { loadView: async () => withVideo, loadImage, visionSupported: false });
        expect(blind.ok).toBe(false);
        expect(blind.summary).toBe("当前模型不能看图");
        expect(loadImage).not.toHaveBeenCalled();
        expect(agentPlannerTools(false).map((tool) => tool.name)).toEqual(["read_canvas", "read_nodes"]);
        expect(agentPlannerTools(true).map((tool) => tool.name)).toContain("view_media");
    });
});
