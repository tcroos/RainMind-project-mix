import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import { applyNodeGroup, buildGroupLabels, clearNonMembersFromGroupFrame, commonGroupId, expandGroupSelection, GROUP_FRAME_PADDING_X, GROUP_FRAME_PADDING_Y, groupFrameBounds, groupMemberIds, renameNodeGroup } from "./canvas-node-group";

const node = (id: string, groupId?: string): CanvasNodeData => ({
    id,
    type: CanvasNodeType.Image,
    title: id,
    position: { x: 0, y: 0 },
    width: 100,
    height: 100,
    metadata: groupId ? { groupId } : {},
});

describe("canvas node group", () => {
    it("打组把同一个 groupId 写到所有选中节点，不影响其他节点", () => {
        const nodes = [node("a"), node("b"), node("c")];
        const next = applyNodeGroup(nodes, ["a", "c"], "g1");
        expect(next.find((item) => item.id === "a")?.metadata?.groupId).toBe("g1");
        expect(next.find((item) => item.id === "c")?.metadata?.groupId).toBe("g1");
        expect(next.find((item) => item.id === "b")?.metadata?.groupId).toBeUndefined();
        expect(nodes[0].metadata?.groupId).toBeUndefined(); // 不修改入参
    });

    it("解组会清掉整组，不影响别的组", () => {
        const nodes = [node("a", "g1"), node("b", "g1"), node("c", "g2"), node("d", "g2")];
        const next = applyNodeGroup(nodes, ["a", "b"], null);
        expect(next.find((item) => item.id === "a")?.metadata?.groupId).toBeUndefined();
        expect(next.find((item) => item.id === "b")?.metadata?.groupId).toBeUndefined();
        expect(next.find((item) => item.id === "c")?.metadata?.groupId).toBe("g2");
        expect(next.find((item) => item.id === "d")?.metadata?.groupId).toBe("g2");
    });

    it("把节点拽进新组后，旧组只剩一个成员会被清理，避免幽灵组", () => {
        const nodes = [node("a", "g1"), node("b", "g1"), node("c", "g1"), node("d")];
        const next = applyNodeGroup(nodes, ["a", "b", "d"], "g2");
        expect(next.find((item) => item.id === "a")?.metadata?.groupId).toBe("g2");
        expect(next.find((item) => item.id === "b")?.metadata?.groupId).toBe("g2");
        expect(next.find((item) => item.id === "d")?.metadata?.groupId).toBe("g2");
        expect(next.find((item) => item.id === "c")?.metadata?.groupId).toBeUndefined();
    });

    it("输入里已存在的单成员组也会被清理", () => {
        const nodes = [node("a", "g1"), node("b", "g2"), node("c", "g2")];
        const next = applyNodeGroup(nodes, ["b"], null);
        expect(next.find((item) => item.id === "a")?.metadata?.groupId).toBeUndefined();
        expect(next.find((item) => item.id === "c")?.metadata?.groupId).toBeUndefined();
    });

    it("commonGroupId 仅在同一非空组时返回组号", () => {
        const nodes = [node("a", "g1"), node("b", "g1"), node("c", "g2"), node("d")];
        expect(commonGroupId(nodes, ["a", "b"])).toBe("g1");
        expect(commonGroupId(nodes, ["a", "c"])).toBeNull();
        expect(commonGroupId(nodes, ["a", "d"])).toBeNull();
        expect(commonGroupId(nodes, ["a"])).toBe("g1");
        expect(commonGroupId(nodes, [])).toBeNull();
        expect(commonGroupId(nodes, ["missing"])).toBeNull();
    });

    it("groupMemberIds 返回整组成员", () => {
        const nodes = [node("a", "g1"), node("b", "g2"), node("c", "g1")];
        expect(groupMemberIds(nodes, "g1")).toEqual(["a", "c"]);
        expect(groupMemberIds(nodes, "none")).toEqual([]);
    });

    it("expandGroupSelection 由任一成员扩展到整组", () => {
        const nodes = [node("a", "g1"), node("b", "g2"), node("c", "g1"), node("d")];
        expect([...expandGroupSelection(nodes, ["a"])].sort()).toEqual(["a", "c"]);
        expect([...expandGroupSelection(nodes, ["a", "b"])].sort()).toEqual(["a", "b", "c"]);
        expect([...expandGroupSelection(nodes, ["d"])]).toEqual(["d"]);
    });

    it("组名：默认「组 N」，命名的组不占号", () => {
        const nodes = [node("a", "g1"), node("b", "g1"), node("c", "g2"), node("d", "g2"), node("e", "g3"), node("f", "g3")];
        expect([...buildGroupLabels(nodes).values()]).toEqual(["组 1", "组 2", "组 3"]);
        const renamed = renameNodeGroup(nodes, "g1", "  角色 设定 ");
        const labels = buildGroupLabels(renamed);
        expect(labels.get("g1")).toBe("角色 设定");
        expect(labels.get("g2")).toBe("组 1");
        expect(labels.get("g3")).toBe("组 2");
    });

    it("组改名写到全部成员；同名返回同一引用；空名恢复默认", () => {
        const nodes = [node("a", "g1"), node("b", "g1"), node("c")];
        const renamed = renameNodeGroup(nodes, "g1", "封面");
        expect(renamed.filter((item) => item.metadata?.groupName === "封面").map((item) => item.id)).toEqual(["a", "b"]);
        expect(renameNodeGroup(renamed, "g1", "封面")).toBe(renamed);
        const cleared = renameNodeGroup(renamed, "g1", "  ");
        expect(cleared.some((item) => item.metadata?.groupName)).toBe(false);
    });

    it("解组 / 换组时清掉组名", () => {
        const named = renameNodeGroup([node("a", "g1"), node("b", "g1"), node("c")], "g1", "封面");
        expect(applyNodeGroup(named, ["a", "b"], null).some((item) => item.metadata?.groupName)).toBe(false);
        const moved = applyNodeGroup(named, ["a", "c"], "g2");
        expect(moved.find((item) => item.id === "a")?.metadata?.groupName).toBeUndefined();
    });

    it("groupFrameBounds = 成员外接矩形 + 边距", () => {
        const members = [{ ...node("a"), position: { x: 0, y: 0 } }, { ...node("b"), position: { x: 300, y: 200 } }];
        expect(groupFrameBounds(members)).toMatchObject({ left: -GROUP_FRAME_PADDING_X, top: -GROUP_FRAME_PADDING_Y, right: 400 + GROUP_FRAME_PADDING_X, bottom: 300 + GROUP_FRAME_PADDING_Y });
    });

    it("打组时把压在组框里的非成员推到框外（最短方向），别组整组一起推", () => {
        const at = (id: string, x: number, y: number, groupId?: string) => ({ ...node(id, groupId), position: { x, y } });
        // 成员 a(0,0) b(400,0) → 组框 x[-18,518] y[-22,122]
        const nodes = [at("a", 0, 0), at("b", 400, 0), at("x", 200, 10), at("far", 2000, 2000), at("g1", 200, 100, "o"), at("g2", 200, 400, "o")];
        const updates = clearNonMembersFromGroupFrame(nodes, ["a", "b"]);
        const byId = new Map(updates.map((update) => [update.id, update.position]));
        expect(byId.has("far")).toBe(false);
        expect(byId.has("a")).toBe(false);
        // x: 向下 122+24-10=136 最短
        expect(byId.get("x")).toEqual({ x: 200, y: 146 });
        // 组 o 外接 y[100,500]：向下 122+24-100=46，两个成员同量位移
        expect(byId.get("g1")).toEqual({ x: 200, y: 146 });
        expect(byId.get("g2")).toEqual({ x: 200, y: 446 });
        const moved = nodes.map((item) => (byId.has(item.id) ? { ...item, position: byId.get(item.id)! } : item));
        const frame = groupFrameBounds(moved.filter((item) => item.id === "a" || item.id === "b"));
        for (const item of moved.filter((n) => n.id !== "a" && n.id !== "b")) {
            const inside = item.position.x < frame.right && item.position.x + item.width > frame.left && item.position.y < frame.bottom && item.position.y + item.height > frame.top;
            expect(inside).toBe(false);
        }
    });

    it("成员不足两个不推", () => {
        expect(clearNonMembersFromGroupFrame([node("a"), node("b")], ["a"])).toEqual([]);
    });
});
