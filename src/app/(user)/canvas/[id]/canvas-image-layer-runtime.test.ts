import { describe, expect, it } from "vitest";

import { canCommitCanvasTaskResult } from "./canvas-task-commit-guard";
import { canvasEcommerceBackgroundPrompt, canvasEcommerceElementPrompt, runCanvasImageLayerTaskBatch, syncCanvasLayerTaskRefs } from "./canvas-image-layer-runtime";

describe("Canvas 电商分层任务编排", () => {
    it("keeps the complete source reference and starts every task before awaiting any result", async () => {
        const source = { id: "source", name: "source.png", type: "image/png", dataUrl: "/source.png" };
        const plans = ["product", "headline", "background"];
        const started: string[] = [];
        const resolvers: Array<() => void> = [];

        const pending = runCanvasImageLayerTaskBatch(plans, source, async (plan, reference) => {
            started.push(`${plan}:${reference.dataUrl}`);
            await new Promise<void>((resolve) => resolvers.push(resolve));
            return plan;
        });

        expect(started).toEqual(["product:/source.png", "headline:/source.png", "background:/source.png"]);
        expect(resolvers).toHaveLength(plans.length);
        resolvers.forEach((resolve) => resolve());
        await expect(pending).resolves.toEqual(plans.map((value) => ({ status: "fulfilled", value })));
    });

    it("carries each element's source coordinates into the image prompt", () => {
        const decomposition = {
            strategy: "ecommerce" as const,
            width: 1200,
            height: 800,
            backgroundDescription: "浅色渐变背景",
            backgroundPreservedVisuals: ["地面阴影"],
            layers: [
                {
                    id: "product-1",
                    name: "主商品",
                    kind: "product" as const,
                    bbox: { x: 120, y: 80, width: 360, height: 420 },
                    zIndex: 1,
                    focusPoints: [{ x: 240, y: 280 }],
                },
            ],
        };

        expect(canvasEcommerceElementPrompt(decomposition.layers[0], decomposition)).toContain("x=120, y=80, width=360, height=420");
        expect(canvasEcommerceElementPrompt(decomposition.layers[0], decomposition)).toContain("原图完整宽高和原坐标");
        expect(canvasEcommerceBackgroundPrompt(decomposition)).toContain("主商品[x=120,y=80,width=360,height=420]");
        expect(canvasEcommerceBackgroundPrompt(decomposition)).toContain("地面阴影");
    });

    it("makes freshly created layer nodes visible to the commit guard before the next render", () => {
        const source = { id: "source", type: "image", x: 0, y: 0, width: 10, height: 10, metadata: {} } as never;
        const layer = { id: "layer-1", type: "image", x: 0, y: 0, width: 10, height: 10, metadata: {} } as never;
        const refs = { nodesRef: { current: [source] }, connectionsRef: { current: [] as Array<{ id: string; fromNodeId: string; toNodeId: string }> } };
        const session = { projectId: "p", token: "t" };
        const identity = { ...session, attemptToken: "a", sourceNodeId: "layer-1", targetNodeId: "layer-1" };
        const guard = () => canCommitCanvasTaskResult({ captured: identity, current: session, nodeIds: new Set(refs.nodesRef.current.map((item: { id: string }) => item.id)), registeredAttemptToken: "a" }).allowed;

        expect(guard()).toBe(false);
        syncCanvasLayerTaskRefs(refs as never, [layer], [{ id: "c1", fromNodeId: "source", toNodeId: "layer-1" }]);
        expect(guard()).toBe(true);
        syncCanvasLayerTaskRefs(refs as never, [layer], [{ id: "c1", fromNodeId: "source", toNodeId: "layer-1" }]);
        expect(refs.nodesRef.current).toHaveLength(2);
        expect(refs.connectionsRef.current).toHaveLength(1);
    });
});
