import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CANVAS_EMPTY_GUIDE_EXAMPLES, CanvasEmptyGuide } from "./canvas-empty-guide";

describe("CanvasEmptyGuide（空画布引导）", () => {
    it("renders one button per example with the full prompt as its title", () => {
        const markup = renderToStaticMarkup(<CanvasEmptyGuide examples={CANVAS_EMPTY_GUIDE_EXAMPLES} onPick={vi.fn()} />);
        expect(markup).toContain("data-canvas-empty-guide");
        expect(markup.match(/data-canvas-empty-example/g)).toHaveLength(CANVAS_EMPTY_GUIDE_EXAMPLES.length);
        for (const item of CANVAS_EMPTY_GUIDE_EXAMPLES) {
            expect(markup).toContain(item.label);
            expect(markup).toContain(`title="${item.prompt}"`);
        }
    });

    it("only the card captures pointer events, so pan / marquee on the canvas still work", () => {
        const markup = renderToStaticMarkup(<CanvasEmptyGuide examples={CANVAS_EMPTY_GUIDE_EXAMPLES} onPick={vi.fn()} />);
        const overlay = markup.indexOf("pointer-events-none");
        const card = markup.indexOf("pointer-events-auto");
        expect(overlay).toBeGreaterThan(-1);
        expect(card).toBeGreaterThan(overlay);
        expect(markup).toContain('aria-label="从这里开始"');
    });

    it("hands the clicked example's prompt to onPick", () => {
        const onPick = vi.fn();
        const element = CanvasEmptyGuide({ examples: CANVAS_EMPTY_GUIDE_EXAMPLES, onPick });
        // 找到第一个示例按钮的 onClick 并调用，避免引入 DOM 测试环境
        const buttons: Array<{ props: { onClick: () => void } }> = [];
        const walk = (node: unknown) => {
            if (!node || typeof node !== "object") return;
            if (Array.isArray(node)) return node.forEach(walk);
            const el = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } };
            if (el.type === "button" && el.props?.onClick) buttons.push(el as { props: { onClick: () => void } });
            walk(el.props?.children);
        };
        walk(element);
        expect(buttons).toHaveLength(CANVAS_EMPTY_GUIDE_EXAMPLES.length);
        buttons[1].props.onClick();
        expect(onPick).toHaveBeenCalledWith(CANVAS_EMPTY_GUIDE_EXAMPLES[1].prompt);
    });

    it("example prompts are non-empty and labels are short enough for one chip", () => {
        for (const item of CANVAS_EMPTY_GUIDE_EXAMPLES) {
            expect(item.prompt.trim().length).toBeGreaterThan(8);
            expect(item.label.length).toBeLessThanOrEqual(8);
        }
    });
});
