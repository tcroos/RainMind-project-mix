import { describe, expect, it } from "vitest";

import { canvasAgentReferenceAliases, remapCanvasAgentReferences } from "./canvas-agent-mention";

const assets = [
    { id: "a", title: "A", type: "image" as const, url: "/a" },
    { id: "v", title: "V", type: "video" as const, url: "/v" },
    { id: "b", title: "B", type: "image" as const, url: "/b" },
    { id: "c", title: "C", type: "image" as const, url: "/c" },
];

describe("@别名与画布角标一致", () => {
    it("按画布全局顺序编号，与选中顺序无关", () => {
        expect(Array.from(canvasAgentReferenceAliases(assets, ["c", "a"]))).toEqual([
            ["c", "图片3"],
            ["a", "图片1"],
        ]);
        expect(canvasAgentReferenceAliases(assets, ["v"]).get("v")).toBe("视频1");
    });

    it("增减选中不会改写已有 @别名，取消选中的引用被移除", () => {
        expect(remapCanvasAgentReferences("把 @图片3 放到 @图片1 背景里", assets, ["c", "a"], ["c"])).toBe("把 @图片3 放到 背景里");
    });
});
