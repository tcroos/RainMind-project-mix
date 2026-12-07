import { describe, expect, it } from "vitest";

import { normalizeCreativeRunRiskPolicy } from "@/lib/creative-runtime-contract";
import { deleteConfirmationDigest, deleteConfirmationText, planCanvasActions } from "./agent-canvas-tools";
import { mergeDestructiveConfirmation } from "./agent-run-executor";
import type { AgentRunCanvasSnapshotNode } from "./agent-run-canvas-snapshot";
import { agentToolRisk, costlyAutoApproved, deliverableRisk, maxRisk, taskOverwriteTargets, updateNodeRisk } from "./agent-tool-risk";

function node(id: string, type: string, agentCreated = false): AgentRunCanvasSnapshotNode {
    return { id, ref: id, type, title: `节点${id}`, x: 0, y: 0, metadata: agentCreated ? { agentCreated: true } : {} } as unknown as AgentRunCanvasSnapshotNode;
}

const snapshot = {
    selectedNodeIds: ["sel"],
    nodes: [
        { id: "mine", type: "text", title: "我的文案", x: 0, y: 0, metadata: { content: "原文" } },
        { id: "sel", type: "text", title: "选中文案", x: 0, y: 0, metadata: { content: "选中的原文" } },
        { id: "bot", type: "text", title: "Agent 文案", x: 0, y: 0, metadata: { content: "Agent 写的", agentRunId: "run-old" } },
        { id: "img", type: "image", title: "我的图", x: 0, y: 0, metadata: { url: "/api/a.png" } },
    ],
    connections: [],
};

describe("工具风险分级", () => {
    it("只读 / 排版 / 文本为 safe，计价生成为 costly，删除为 destructive；未知工具按 costly", () => {
        expect(["read_canvas", "read_nodes", "view_media", "ask_user", "move_nodes", "arrange_nodes", "create_node", "generate_text"].map(agentToolRisk)).toEqual(Array(8).fill("safe"));
        expect(["generate_image", "generate_video", "generate_audio", "image_tool"].map(agentToolRisk)).toEqual(Array(4).fill("costly"));
        expect(agentToolRisk("delete_nodes")).toBe("destructive");
        expect(agentToolRisk("mystery")).toBe("costly");
        expect(deliverableRisk("video")).toBe("costly");
        expect(maxRisk("safe", "costly", "safe")).toBe("costly");
        expect(maxRisk("costly", "destructive")).toBe("destructive");
    });

    it("update_node：只有改用户自己、未选中节点的正文才算覆盖", () => {
        expect(updateNodeRisk({ node: node("a", "text"), changesContent: true, selected: false })).toBe("destructive");
        expect(updateNodeRisk({ node: node("a", "text"), changesContent: false, selected: false })).toBe("safe");
        expect(updateNodeRisk({ node: node("a", "text"), changesContent: true, selected: true })).toBe("safe");
        expect(updateNodeRisk({ node: node("a", "text", true), changesContent: true, selected: false })).toBe("safe");
    });

    it("自动执行：开关打开、无破坏性操作、合计不超过阈值才免确认；报价未知不自动", () => {
        const policy = { autoExecuteCostly: true, maxAutoPoints: 100 };
        expect(costlyAutoApproved(policy, 80, false)).toBe(true);
        expect(costlyAutoApproved(policy, 100, false)).toBe(true);
        expect(costlyAutoApproved(policy, 120, false)).toBe(false);
        expect(costlyAutoApproved(policy, 80, true)).toBe(false);
        expect(costlyAutoApproved(policy, undefined, false)).toBe(false);
        expect(costlyAutoApproved({ autoExecuteCostly: false, maxAutoPoints: 100 }, 1, false)).toBe(false);
        expect(costlyAutoApproved(undefined, 1, false)).toBe(false);
    });

    it("请求里的风险策略：缺开关视为未设置，阈值限制在 0–2000", () => {
        expect(normalizeCreativeRunRiskPolicy(undefined)).toBeUndefined();
        expect(normalizeCreativeRunRiskPolicy({ maxAutoPoints: 10 })).toBeUndefined();
        expect(normalizeCreativeRunRiskPolicy({ autoExecuteCostly: true, maxAutoPoints: 99999 })).toEqual({ autoExecuteCostly: true, maxAutoPoints: 2000 });
        expect(normalizeCreativeRunRiskPolicy({ autoExecuteCostly: true, maxAutoPoints: -3 })).toEqual({ autoExecuteCostly: true, maxAutoPoints: 0 });
    });
});

describe("破坏性确认卡", () => {
    it("canvasActions 改写用户自己未选中的文本节点正文 → 列为覆盖；改选中 / Agent 节点或只改标题不列", () => {
        const { plan, issues } = planCanvasActions(
            [
                { action: "update_node", nodeIds: ["mine"], content: "新正文" },
                { action: "update_node", nodeIds: ["sel"], content: "新正文" },
                { action: "update_node", nodeIds: ["bot"], content: "新正文" },
                { action: "update_node", nodeIds: ["img"], title: "新标题" },
            ] as never,
            snapshot,
            "run-1",
        );
        expect(issues).toEqual([]);
        expect(plan.deleteConfirmation?.nodes).toEqual([expect.objectContaining({ id: "mine", title: "我的文案", action: "overwrite" })]);
        expect(deleteConfirmationText(plan.deleteConfirmation!)).toContain("将覆盖 1 个你自己的节点的内容：「我的文案」");
    });

    it("删除与覆盖同时出现时逐个列出，摘要绑定操作类型", () => {
        const { plan } = planCanvasActions(
            [
                { action: "delete_nodes", nodeIds: ["img"], confirmNodeTitles: ["我的图"] },
                { action: "update_node", nodeIds: ["mine"], content: "新正文" },
            ] as never,
            snapshot,
            "run-1",
        );
        const confirmation = plan.deleteConfirmation!;
        expect(confirmation.nodes.map((item) => [item.id, item.action])).toEqual([
            ["img", "delete"],
            ["mine", "overwrite"],
        ]);
        const text = deleteConfirmationText(confirmation);
        expect(text).toContain("将删除 1 个节点：「我的图」");
        expect(text).toContain("将覆盖 1 个你自己的节点的内容：「我的文案」");
        const onlyDelete = [{ ...confirmation.nodes[0]!, action: undefined }];
        expect(deleteConfirmationDigest("r", onlyDelete)).toBe(deleteConfirmationDigest("r", [{ ...confirmation.nodes[0]!, action: "delete" as const }]));
    });

    it("文本任务原位改写用户自己未选中的节点也要确认（合并进确认卡并重算摘要）；媒体任务的目标节点不算覆盖", () => {
        const nodes = new Map([
            ["mine", node("mine", "text")],
            ["bot", node("bot", "text", true)],
            ["img", node("img", "image")],
        ]);
        expect(taskOverwriteTargets([{ type: "text", targetNodeId: "mine" }, { type: "text", targetNodeId: "bot" }, { type: "image", targetNodeId: "img" }], nodes, new Set()).map((item) => item.id)).toEqual(["mine"]);
        expect(taskOverwriteTargets([{ type: "text", targetNodeId: "mine" }], nodes, new Set(["mine"]))).toEqual([]);

        const merged = mergeDestructiveConfirmation("run-1", undefined, snapshot, [{ type: "text", targetNodeId: "mine" }] as never);
        expect(merged?.nodes).toEqual([expect.objectContaining({ id: "mine", action: "overwrite" })]);
        expect(merged?.digest).toBe(deleteConfirmationDigest("run-1", merged!.nodes));
        expect(mergeDestructiveConfirmation("run-1", undefined, snapshot, [{ type: "text", targetNodeId: "sel" }] as never)).toBeUndefined();
    });
});
