import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CanvasVideoGroupedModelPicker } from "@/app/(user)/canvas/components/canvas-video-grouped-model-picker";
import { CanvasVideoTierPicker } from "@/app/(user)/canvas/components/canvas-video-tier-picker";
import { MODEL_EMPTY_LINK_CLASS, MODEL_EMPTY_TITLE_CLASS, MODEL_EMPTY_TRIGGER_LABEL, ModelEmptyState } from "@/components/model-empty-state";
import { ModelPicker } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

// SSR 下 zustand 读的是初始快照，setState 不生效；直接 mock 成可切换角色的选择器
const userState = vi.hoisted(() => ({ role: "user" as string }));
vi.mock("@/stores/use-user-store", () => ({
    useUserStore: (selector: (state: { user: { role: string } }) => unknown) => selector({ user: { role: userState.role } }),
}));

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

function hex(color: string) {
    const value = color.replace("#", "");
    return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
}
function luminance(color: string) {
    const [r, g, b] = hex(color).map((channel) => {
        const v = channel / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
const classColor = (className: string, dark = false) => className.match(dark ? /dark:text-\[(#[0-9a-f]{6})\]/i : /(?:^|\s)text-\[(#[0-9a-f]{6})\]/i)![1];

const emptyConfig: AiConfig = { ...defaultConfig, models: [], imageModels: [], videoModels: [], textModels: [], audioModels: [], logicalModels: [] };
const imageConfig: AiConfig = { ...emptyConfig, models: ["gpt-image-1"], imageModels: ["gpt-image-1"] };

afterEach(() => {
    userState.role = "user";
});

describe("模型空态（style-review N1 / N6）", () => {
    it("图片面板的模型触发按钮在没有可选模型时显示「暂无可用模型」、标记 data-empty，并用省略号而不是切字", () => {
        const markup = renderToStaticMarkup(<ModelPicker config={emptyConfig} value="" capability="image" allowedModels={[]} open={false} onOpenChange={vi.fn()} onChange={vi.fn()} />);
        expect(markup).toContain(`>${MODEL_EMPTY_TRIGGER_LABEL}<`);
        expect(markup).toContain('data-empty="true"');
        expect(markup).toContain('title="暂时没有可用的模型，请稍后再试或联系管理员"');
        expect(markup).toMatch(/class="canvas-model-picker-text min-w-0 truncate/);
        expect(markup).not.toContain("text-clip");
        // chevron 是带 4px 间距的独立图标，不再是紧贴文字的「⌄」字符
        expect(markup).not.toContain("⌄");
        expect(markup).toContain("gap-1");
    });

    it("有模型时不带 data-empty", () => {
        const markup = renderToStaticMarkup(<ModelPicker config={imageConfig} value="gpt-image-1" capability="image" open={false} onOpenChange={vi.fn()} onChange={vi.fn()} />);
        expect(markup).not.toContain("data-empty");
        expect(markup).not.toContain(MODEL_EMPTY_TRIGGER_LABEL);
    });

    it("视频分组下拉与档位下拉的空态触发按钮和图片面板同一种写法（文案 + data-empty + 画布 warning 色）", () => {
        const grouped = renderToStaticMarkup(
            <CanvasVideoGroupedModelPicker config={emptyConfig} value="" models={[]} themeText="#1e293b" activeBackground="#eef2f6" onChange={vi.fn()} />,
        );
        expect(grouped).toContain(`>${MODEL_EMPTY_TRIGGER_LABEL}<`);
        expect(grouped).toContain('data-empty="true"');
        expect(grouped).toContain("var(--canvas-control-warning-text, #1e293b)");
        const tier = renderToStaticMarkup(<CanvasVideoTierPicker value="" options={[]} themeText="#1e293b" activeBackground="#eef2f6" onChange={vi.fn()} />);
        expect(tier).toContain("暂无可用档位");
        expect(tier).toContain('data-empty="true"');
        const tierWithOptions = renderToStaticMarkup(<CanvasVideoTierPicker value="a" options={[{ value: "a", label: "标准" }]} themeText="#1e293b" activeBackground="#eef2f6" onChange={vi.fn()} />);
        expect(tierWithOptions).not.toContain("data-empty");
    });

    it("三个下拉的浮层空态都只用 ModelEmptyState", () => {
        expect(read("./model-picker.tsx")).toContain("<ModelEmptyState />");
        expect(read("../app/(user)/canvas/components/canvas-video-grouped-model-picker.tsx")).toContain("<ModelEmptyState />");
        expect(read("../app/(user)/canvas/components/canvas-video-tier-picker.tsx")).toContain("<ModelEmptyState");
    });

    it("管理员链接和标题在深浅两套主题下对比度都 ≥ 4.5:1", () => {
        userState.role = "admin";
        const markup = renderToStaticMarkup(<ModelEmptyState />);
        expect(markup).toContain("去后台配置模型");
        expect(markup).toContain(MODEL_EMPTY_LINK_CLASS);
        expect(markup).not.toContain("--brand-600");
        // 浮层底色：浅色是白底，深色取画布工具条面板色（最暗的情况）
        const lightBg = canvasThemes.light.toolbar.panel;
        const darkBg = canvasThemes.dark.toolbar.panel;
        expect(contrast(classColor(MODEL_EMPTY_LINK_CLASS), lightBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(classColor(MODEL_EMPTY_LINK_CLASS, true), darkBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(classColor(MODEL_EMPTY_TITLE_CLASS), lightBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(classColor(MODEL_EMPTY_TITLE_CLASS, true), darkBg)).toBeGreaterThanOrEqual(4.5);
        // 与画布主题 warningText 保持一致
        expect(classColor(MODEL_EMPTY_TITLE_CLASS)).toBe(canvasThemes.light.node.warningText);
        expect(classColor(MODEL_EMPTY_TITLE_CLASS, true)).toBe(canvasThemes.dark.node.warningText);
    });

    it("普通用户看不到后台链接", () => {
        userState.role = "user";
        expect(renderToStaticMarkup(<ModelEmptyState />)).not.toContain("去后台配置模型");
    });

    it("画布面板的 warning 色足够深（触发按钮文字 ≥ 4.5:1）", () => {
        expect(contrast(canvasThemes.light.node.warningText, canvasThemes.light.toolbar.panel)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(canvasThemes.dark.node.warningText, canvasThemes.dark.toolbar.panel)).toBeGreaterThanOrEqual(4.5);
    });
});
