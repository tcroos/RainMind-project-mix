import { describe, expect, it } from "vitest";

import { hoverToolbarTop } from "./canvas-node-hover-toolbar";

describe("hoverToolbarTop", () => {
    it("正常贴在节点上沿上方 12px", () => {
        expect(hoverToolbarTop(300, 600)).toBe(288);
    });

    it("节点贴近顶部时向下避让顶栏（80 + 12 + 40）", () => {
        expect(hoverToolbarTop(60, 400)).toBe(132);
    });

    it("节点已经滚到顶栏后面时不追着显示", () => {
        expect(hoverToolbarTop(-300, 40)).toBe(-312);
    });

    it("让出节点上方的资源标签（1 倍缩放时距上沿 32px）", () => {
        expect(hoverToolbarTop(300, 600, 80, 1)).toBe(268);
    });
});
