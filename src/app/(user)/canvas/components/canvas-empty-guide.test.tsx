import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CanvasNodeType } from "../types";
import { CanvasEmptyGuide } from "./canvas-empty-guide";

describe("CanvasEmptyGuide（空画布引导）", () => {
    it("renders four starter cards, one per node type", () => {
        const markup = renderToStaticMarkup(<CanvasEmptyGuide onAddNode={vi.fn()} onOpenAgent={vi.fn()} />);
        expect(markup).toContain("data-canvas-empty-guide");
        expect(markup).toContain("双击画布");
        expect(markup).toContain("创建节点");
        expect(markup.match(/data-canvas-empty-starter/g)).toHaveLength(4);
        for (const label of ["撰写原创剧本", "生成图片", "生成视频", "生成音频"]) {
            expect(markup).toContain(label);
        }
        for (const type of [CanvasNodeType.Text, CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio]) {
            expect(markup).toContain(`data-node-type="${type}"`);
        }
    });

    it("renders the agent guidance bar as a single clickable button (no input)", () => {
        const markup = renderToStaticMarkup(<CanvasEmptyGuide onAddNode={vi.fn()} onOpenAgent={vi.fn()} />);
        expect(markup).toContain("告诉我你的创作诉求，我来帮你做");
        expect(markup).toContain("data-canvas-empty-agent-open");
        expect(markup).not.toContain("data-canvas-empty-agent-input");
        expect(markup).not.toContain("<input");
        expect(markup).not.toContain("data-canvas-empty-example");
    });

    it("only interactive children capture pointer events, so pan / marquee still work", () => {
        const markup = renderToStaticMarkup(<CanvasEmptyGuide onAddNode={vi.fn()} onOpenAgent={vi.fn()} />);
        const overlay = markup.indexOf("pointer-events-none");
        const card = markup.indexOf("pointer-events-auto");
        expect(overlay).toBeGreaterThan(-1);
        expect(card).toBeGreaterThan(overlay);
    });
});
