import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasToolbar } from "./canvas-toolbar";

function render(props: { selectedCount?: number; selectedMediaCount?: number } = {}) {
    return renderToStaticMarkup(
        <CanvasToolbar
            selectedCount={props.selectedCount ?? 0}
            selectedMediaCount={props.selectedMediaCount ?? 0}
            selectedMediaDownloadPending={false}
            canUndo={false}
            canRedo={false}
            backgroundMode="dots"
            interactionMode="select"
            showImageInfo={false}
            onAddImage={vi.fn()}
            onAddPanorama={vi.fn()}
            onAddVideo={vi.fn()}
            onAddAudio={vi.fn()}
            onAddText={vi.fn()}
            onUndo={vi.fn()}
            onRedo={vi.fn()}
            onUpload={vi.fn()}
            onDownloadSelectedMedia={vi.fn()}
            onDelete={vi.fn()}
            onClear={vi.fn()}
            onInteractionModeChange={vi.fn()}
            onBackgroundModeChange={vi.fn()}
            onShowImageInfoChange={vi.fn()}
            onOpenAssets={vi.fn()}
            onAutoLayout={vi.fn()}
            onToggleAgent={vi.fn()}
            onOpenShortcuts={vi.fn()}
        />,
    );
}

function countButtons(markup: string) {
    return (markup.match(/<button/g) || []).length;
}

describe("CanvasToolbar dock", () => {
    it("无选区时删除、下载常驻但置灰", () => {
        const markup = render();
        expect(markup).toMatch(/<button[^>]*disabled=""[^>]*aria-label="删除选中（先选择节点）"|<button[^>]*aria-label="删除选中（先选择节点）"[^>]*disabled=""/);
        expect(markup).toContain("data-canvas-batch-download");
        expect(markup).toMatch(/<button[^>]*data-canvas-batch-download[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-canvas-batch-download/);
    });

    it("选中前后按钮数量不变（Dock 宽度不跳）", () => {
        expect(countButtons(render({ selectedCount: 3, selectedMediaCount: 2 }))).toBe(countButtons(render()));
    });

    it("多选媒体时下载按钮可用，保留原有无障碍名称", () => {
        const markup = render({ selectedCount: 2, selectedMediaCount: 2 });
        expect(markup).toContain('aria-label="批量下载 2 个图片或视频"');
        expect(markup).toContain('aria-label="删除选中"');
    });

    it("清空画布图标用主题危险色，不再写死 #f87171", () => {
        useThemeStore.setState({ theme: "light" });
        const light = render();
        expect(light).not.toContain("#f87171");
        expect(light).toContain(`color:${canvasThemes.light.node.danger}`);
    });
});
