import { describe, expect, it } from "vitest";
import { estimateCanvasPlanTaskPoints } from "./canvas-agent-plan-points";

describe("estimateCanvasPlanTaskPoints", () => {
    const tasks = [
        { id: "img", title: "海报", type: "image" as const, model: "mock-image", count: 2, status: "ready" as const },
        { id: "vid", title: "视频", type: "video" as const, model: "mock-video", status: "ready" as const },
        { id: "txt", title: "文案", type: "text" as const, model: "gpt", status: "ready" as const },
        { id: "nomodel", title: "图", type: "image" as const, status: "ready" as const },
    ];

    it("prices image tasks by model cost × count and leaves video/text/model-less items to the server", () => {
        const points = estimateCanvasPlanTaskPoints(tasks, { apiSource: "system", modelPointCosts: { "mock-image": 3 } });
        expect(points).toEqual({ img: 6 });
    });

    it("returns 0 for custom channels and free image tiers", () => {
        expect(estimateCanvasPlanTaskPoints(tasks, { apiSource: "custom", modelPointCosts: { "mock-image": 3 } })).toEqual({ img: 0 });
        expect(
            estimateCanvasPlanTaskPoints(tasks, {
                apiSource: "system",
                modelPointCosts: { "mock-image": 3 },
                logicalModels: [{ id: "mock-image", tier: "free" } as never],
                imageTiers: [{ id: "free", free: true, enabled: true }],
            }),
        ).toEqual({ img: 0 });
    });
});
