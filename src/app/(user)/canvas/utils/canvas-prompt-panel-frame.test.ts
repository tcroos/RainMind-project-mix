import { describe, expect, it } from "vitest";
import { computePromptPanelFrame } from "./canvas-prompt-panel-frame";

const surface = { width: 1000, height: 600 };
const panel = { width: 400, height: 240 };

describe("computePromptPanelFrame", () => {
    it("放得下时保持节点正下方水平居中", () => {
        const frame = computePromptPanelFrame({ surface, panel, node: { left: 400, top: 100, right: 600, bottom: 300 } });
        expect(frame).toEqual({ left: 300, top: 312, maxHeight: 568 });
    });

    it("节点靠左边时面板夹回左边距内", () => {
        const frame = computePromptPanelFrame({ surface, panel, node: { left: -50, top: 50, right: 150, bottom: 150 } });
        expect(frame.left).toBe(16);
        expect(frame.top).toBe(162);
    });

    it("节点靠右边时面板夹回右边距内", () => {
        const frame = computePromptPanelFrame({ surface, panel, node: { left: 900, top: 50, right: 1100, bottom: 150 } });
        expect(frame.left).toBe(1000 - 400 - 16);
    });

    it("下方放不下而上方放得下时放到节点上方", () => {
        const frame = computePromptPanelFrame({ surface, panel, node: { left: 400, top: 400, right: 600, bottom: 500 } });
        expect(frame.top).toBe(400 - 12 - 240);
    });

    it("上下都放不下时夹在可视带内", () => {
        const frame = computePromptPanelFrame({ surface, panel, node: { left: 400, top: 120, right: 600, bottom: 450 } });
        expect(frame.top).toBe(600 - 240 - 16);
    });

    it("节点在画布上方之外时面板仍贴上边距", () => {
        const frame = computePromptPanelFrame({ surface, panel, node: { left: 400, top: -900, right: 600, bottom: -700 } });
        expect(frame.top).toBe(16);
    });

    it("面板比可视区域还大时贴左上边距并限制高度", () => {
        const frame = computePromptPanelFrame({ surface: { width: 360, height: 300 }, panel: { width: 400, height: 500 }, node: { left: 0, top: 0, right: 100, bottom: 100 } });
        expect(frame).toEqual({ left: 16, top: 16, maxHeight: 268 });
    });

    it("非有限数值不产生 NaN", () => {
        const frame = computePromptPanelFrame({ surface, panel: { width: Number.NaN, height: 240 }, node: { left: Number.NaN, top: 0, right: Number.NaN, bottom: 0 } });
        expect(Number.isFinite(frame.left)).toBe(true);
        expect(Number.isFinite(frame.top)).toBe(true);
    });
});
