import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

async function source(name: string) {
    return readFile(resolve(process.cwd(), `src/app/(user)/canvas/components/${name}`), "utf8");
}

describe("Canvas prompt panel reference sizing", () => {
    it("switches to the tier's first model when the current model does not belong to the new tier", async () => {
        const panel = await source("canvas-node-prompt-panel.tsx");
        // 切档位后模型必须跟着档位走，否则选择器显示不属于该档位的旧模型、模型名变长把参数行挤爆
        expect(panel).toContain("const selectVideoTier = (next: string) => {");
        expect(panel).toContain("const selectImageTier = (next: string) => {");
        expect(panel).toContain("const nextModels = tierModels.get(next) || [];");
        expect(panel).toContain("const nextModels = imageTierModels.get(next) || [];");
        expect(panel.match(/nextModels\.length && !nextModels\.includes\(config\.model\)/g)?.length).toBe(2);
        // 换模型时同时按新模型能力校正尺寸/清晰度/秒数，避免旧模型参数残留
        expect(panel).toContain('canvasModelConfigPatch(config, nextModels[0], "video")');
        expect(panel).toContain('canvasModelConfigPatch(config, nextModels[0], "image")');
    });

    it("sizes the panel from the node width instead of a fixed 960px panel", async () => {
        const node = await source("canvas-node.tsx");
        expect(node).toContain("Math.max(685, Math.min(760, data.width))");
        // 固定摆放（节点下方 12px、水平居中）在纯函数里，放不下时夹回可见画布（canvas-prompt-panel-frame.test.ts）
        expect(node).toContain("computePromptPanelFrame({");
        expect(node).toContain('minHeight: "238px"');
        expect(node).not.toContain("promptPanelWidth(nodeRect.width, surfaceRect.width)");
        expect(node).not.toContain("computePromptPanelPosition(");
        expect(node).not.toContain("w-[960px]");
    });

    it("keeps the tool row on a single line with horizontal overflow", async () => {
        const panel = await source("canvas-node-prompt-panel.tsx");
        // 回退到旧版：工具区单行，放不下时横向滚动；恢复 .canvas-composer-tools 类
        expect(panel).toContain('canvas-composer-tools flex min-w-0 flex-1 items-center gap-2');
        expect(panel).toMatch(/mt-auto flex-nowrap gap-2 overflow-x-auto/);
        expect(panel).not.toContain('flex-\[1_1_0%\] flex-wrap items-center gap-1.5');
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
