import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

async function source(name: string) {
    return readFile(resolve(process.cwd(), `src/app/(user)/canvas/components/${name}`), "utf8");
}

describe("Canvas prompt panel reference sizing", () => {
    it("sizes and places the panel through the viewport-aware helper instead of a fixed 685px panel", async () => {
        const node = await source("canvas-node.tsx");
        expect(node).toContain("promptPanelWidth(nodeRect.width, surfaceRect.width)");
        expect(node).toContain("computePromptPanelPosition(");
        expect(node).toContain('minHeight: "238px"');
        expect(node).not.toContain("Math.max(685, Math.min(760, data.width))");
        expect(node).not.toContain("nodeRect.bottom + 12 - surfaceRect.top");
        expect(node).not.toContain("w-[960px]");
    });

    it("wraps the tool row instead of hiding controls in a scrollbar-less scroller (style-review N1)", async () => {
        const panel = await source("canvas-node-prompt-panel.tsx");
        // 工具区可换行、不横向滚动；不再挂 .canvas-composer-tools（它的 <440px 容器查询会把模型按钮压成 32px）
        expect(panel).toContain('<div className="flex min-w-0 flex-[1_1_0%] flex-wrap items-center gap-1.5" data-canvas-composer-tools>');
        expect(panel).not.toContain("hide-scrollbar");
        expect(panel).not.toContain("canvas-composer-tools flex");
        expect(panel).not.toMatch(/mt-auto[^"]*overflow-x-auto/);
        // 积分 + 发送是独立一组，ml-auto 钉在右下角，不参与工具区换行
        expect(panel).toContain('<div className="ml-auto flex shrink-0 items-center gap-1" data-canvas-composer-actions>');
        expect(panel).toMatch(/"mt-auto items-end gap-x-2 gap-y-1 pt-2\.5/);
    });

    it("expresses the empty model state only inside the picker, with ellipsis and the canvas warning colour", async () => {
        const panel = await source("canvas-node-prompt-panel.tsx");
        expect(panel).not.toContain("该档位暂无");
        expect(panel).not.toContain("text-muted-foreground\">");
        expect(panel).not.toContain("!text-clip");
        expect(panel).toContain('"--canvas-control-warning-text": theme.node.warningText');
        expect(panel).toContain("data-[empty=true]:!text-[var(--canvas-control-warning-text)]");
        expect(panel).toContain("[&_.canvas-model-picker-text]:truncate");
        expect(panel).toContain("[&_span.truncate]:!text-ellipsis");
        expect(panel.match(/className=\{COMPOSER_MODEL_PICKER_CLASS\}/g)).toHaveLength(2);
        expect(panel.match(/buttonClassName=\{COMPOSER_SETTINGS_BUTTON_CLASS\}/g)).toHaveLength(2);
    });

    it("keeps three lines compact and expands to exactly four larger lines", async () => {
        const panel = await source("canvas-node-prompt-panel.tsx");
        expect(panel).toContain("rounded-[20px] p-2");
        expect(panel).toContain("const maxHeight = 172.8");
        expect(panel).toContain("Math.max(144");
        expect(panel).toContain('overflowY: "auto"');
        expect(panel).toContain('scrollbarGutter: "stable both-edges"');
        expect(panel).toContain("const promptFontSize = 16");
        expect(panel).toContain("const promptLineHeight = 28.8");
        expect(panel).toContain("flex-nowrap");
        expect(panel).toContain('width="46vw"');
        expect(panel).toContain("h-[68dvh]");
    });

    it("uses the shared cancellable hover timer for reference media previews", async () => {
        const panel = await source("canvas-node-prompt-panel.tsx");
        const mentions = await source("canvas-resource-mention-textarea.tsx");
        expect(panel).toContain("scheduleCanvasHoverPreview");
        expect(mentions).toContain("scheduleCanvasHoverPreview");
    });
});
