import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { CANVAS_LAYERS, canvasLayerVar, canvasZ, type CanvasLayer } from "./canvas-layers";

const ORDER: CanvasLayer[] = ["world", "node", "nodeSelected", "hoverToolbar", "selectionToolbar", "nodePanel", "interaction", "dock", "agent", "topbar", "agentSheet", "menu", "modal", "portalPopover"];

describe("画布层级表", () => {
    it("从低到高严格递增：悬停条 < 选中条 < 生成面板 < 底栏 < Agent < 顶栏 < 菜单 < Modal", () => {
        expect(Object.keys(CANVAS_LAYERS).sort()).toEqual([...ORDER].sort());
        for (let index = 1; index < ORDER.length; index += 1) {
            expect(CANVAS_LAYERS[ORDER[index]]).toBeGreaterThan(CANVAS_LAYERS[ORDER[index - 1]]);
        }
    });

    it("手机全屏 Agent 面板压住顶栏，但仍在右键菜单/Modal 之下", () => {
        expect(CANVAS_LAYERS.agentSheet).toBeGreaterThan(CANVAS_LAYERS.topbar);
        expect(CANVAS_LAYERS.agentSheet).toBeLessThan(CANVAS_LAYERS.menu);
    });

    it("悬停工具条不能压 Agent 面板，多选工具条不能压顶栏", () => {
        expect(CANVAS_LAYERS.hoverToolbar).toBeLessThan(CANVAS_LAYERS.agent);
        expect(CANVAS_LAYERS.selectionToolbar).toBeLessThan(CANVAS_LAYERS.topbar);
    });

    it("inline 用法带回落值", () => {
        expect(canvasZ("hoverToolbar")).toBe("var(--canvas-z-hover-toolbar, 30)");
    });

    it("CSS 变量与 TS 常量一致", () => {
        const css = readFileSync(resolve(__dirname, "../app/styles/global-canvas-overrides.css"), "utf8");
        for (const layer of ORDER) {
            const match = css.match(new RegExp(`${canvasLayerVar(layer)}:\\s*(\\d+);`));
            expect(match?.[1], layer).toBe(String(CANVAS_LAYERS[layer]));
        }
    });
});
