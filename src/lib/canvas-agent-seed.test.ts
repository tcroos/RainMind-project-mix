import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { takeCanvasAgentSeed, writeCanvasAgentSeed } from "./canvas-agent-seed";

describe("首页 Agent 画布种子", () => {
    beforeEach(() => {
        const store = new Map<string, string>();
        vi.stubGlobal("window", { sessionStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key) } });
    });
    afterEach(() => vi.unstubAllGlobals());

    it("带上首页上传的参考图，只保留可长期访问的服务端地址，读一次即删除", () => {
        writeCanvasAgentSeed("p1", {
            prompt: " 让这张图动起来 ",
            skillId: "image-motion",
            images: [
                { url: "/api/reference-assets/a.webp", title: "商品图", width: 1024, height: 1536 },
                { url: "blob:http://localhost/x" },
                { url: "data:image/png;base64,AAAA" },
            ],
        });
        expect(takeCanvasAgentSeed("p1")).toEqual({ prompt: "让这张图动起来", skillId: "image-motion", images: [{ url: "/api/reference-assets/a.webp", title: "商品图", width: 1024, height: 1536 }] });
        expect(takeCanvasAgentSeed("p1")).toBeNull();
    });

    it("带上首页选的规划模型，画布首轮沿用同一个对话模型", () => {
        writeCanvasAgentSeed("p3", { prompt: "帮我出出主意", plannerModelId: " planner-two " });
        expect(takeCanvasAgentSeed("p3")).toEqual({ prompt: "帮我出出主意", skillId: undefined, plannerModelId: "planner-two" });
    });

    it("没选规划模型时不带该字段（画布用后台默认文本模型）", () => {
        writeCanvasAgentSeed("p4", { prompt: "帮我出出主意" });
        expect(takeCanvasAgentSeed("p4")).toEqual({ prompt: "帮我出出主意", skillId: undefined });
    });

    it("兼容旧格式（纯文本 / 无图片）", () => {
        window.sessionStorage.setItem("x", "y");
        writeCanvasAgentSeed("p2", { prompt: "画一只猫" });
        expect(takeCanvasAgentSeed("p2")).toEqual({ prompt: "画一只猫", skillId: undefined });
    });
});
