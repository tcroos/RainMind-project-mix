import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { canvasThemes } from "@/lib/canvas-theme";
import { AgentChatComposer, AgentChatMessage, AgentPlanNotes, AgentProcessPanel } from "./canvas-agent-chat-ui";
import type { CanvasAgentProcess } from "./canvas-agent-process";

const baseProps = {
    prompt: "换成紫毛",
    placeholder: "描述需求",
    theme: canvasThemes.light,
    onPromptChange: vi.fn(),
    onSubmit: vi.fn(),
};

describe("Canvas Agent image attachments", () => {
    it("renders the add-reference slot at the left edge of the composer toolbar", () => {
        const markup = renderToStaticMarkup(<AgentChatComposer {...baseProps} onAddFiles={vi.fn()} />);

        expect(markup).toContain("data-canvas-agent-input-row");
        expect(markup).toContain('aria-label="添加参考素材"');
        // 参考素材入口固定在输入卡左下角（toolbar 起点），不再跟随缩略图行
        const toolbarIndex = markup.indexOf("data-canvas-agent-toolbar");
        const attachIndex = markup.indexOf('aria-label="添加参考素材"');
        expect(toolbarIndex).toBeGreaterThan(-1);
        expect(attachIndex).toBeGreaterThan(toolbarIndex);
        expect(attachIndex - toolbarIndex).toBeLessThan(400);
    });

    it("shows an immediate upload preview and blocks submission until it is ready", () => {
        const markup = renderToStaticMarkup(<AgentChatComposer {...baseProps} attachments={[{ id: "upload", name: "clipboard-image.png", url: "blob:preview", status: "uploading" }]} onAddFiles={vi.fn()} onRemoveAttachment={vi.fn()} />);

        expect(markup).toContain('aria-label="clipboard-image.png 上传中"');
        expect(markup).toContain('aria-label="正在上传图片"');
        expect(markup.indexOf('aria-label="clipboard-image.png 上传中"')).toBeLessThan(markup.indexOf("<textarea"));
        expect(markup).toMatch(/aria-label="发送"[^>]*disabled=""/);
    });

    it("keeps a failed preview in place with retry and remove actions", () => {
        const markup = renderToStaticMarkup(
            <AgentChatComposer {...baseProps} attachments={[{ id: "failed", name: "reference.png", url: "blob:failed", status: "failed", error: "上传失败" }]} onAddFiles={vi.fn()} onRetryAttachment={vi.fn()} onRemoveAttachment={vi.fn()} />,
        );

        expect(markup).toContain('aria-label="重试上传图片：reference.png"');
        expect(markup).toContain('aria-label="移除参考素材：reference.png"');
        expect(markup).toContain('title="上传失败"');
        expect(markup).toMatch(/aria-label="发送"[^>]*disabled=""/);
    });

    it.each(["light", "dark"] as const)("uses a compact themed remove badge in %s mode", (themeName) => {
        const theme = canvasThemes[themeName];
        const markup = renderToStaticMarkup(<AgentChatComposer {...baseProps} theme={theme} attachments={[{ id: "ready", name: "reference.png", url: "blob:ready", status: "ready" }]} onRemoveAttachment={vi.fn()} />);

        expect(markup).toContain("right-0 top-0");
        expect(markup).toContain("size-7");
        expect(markup).toContain("size-4");
        expect(markup).toContain("rounded-full");
        expect(markup).toContain(`--remove-surface:${theme.node.removeSurface}`);
        expect(markup).toContain(`--remove-border:${theme.node.removeBorder}`);
        expect(markup).toContain(`--remove-text:${theme.node.removeText}`);
        expect(markup).toContain(`--remove-hover-surface:${theme.node.dangerSurface}`);
        expect(markup).toContain("group-hover/remove:bg-[var(--remove-hover-surface)]");
        expect(markup).toContain("group-focus-visible/remove:bg-[var(--remove-hover-surface)]");
    });

    it("clips the scrolled @ reference preview inside the textarea", () => {
        const markup = renderToStaticMarkup(
            <AgentChatComposer {...baseProps} prompt="请基于 @图片1 生成视频" mentionAssets={[{ id: "image-one", title: "参考图", type: "image", url: "/api/reference-assets/permanent/reference.png" }]} selectedReferenceIds={["image-one"]} />,
        );

        const preview = markup.slice(markup.indexOf('data-testid="canvas-agent-mention-preview"'), markup.indexOf("<textarea"));
        expect(preview).toContain("absolute inset-0 z-[2] overflow-hidden");
        expect(preview).toContain("data-canvas-agent-mention-scroll-layer");
        expect(preview.indexOf("overflow-hidden")).toBeLessThan(preview.indexOf("data-canvas-agent-mention-scroll-layer"));
        expect(markup.slice(markup.indexOf("<textarea"))).not.toContain("color:transparent");
    });

    it("renders selected image and video mentions as labeled thumbnail chips", () => {
        const markup = renderToStaticMarkup(
            <AgentChatComposer
                {...baseProps}
                prompt="以 @图片1 的构图参考 @视频1 的动作"
                mentionAssets={[
                    { id: "image-one", title: "参考图", type: "image", url: "/api/reference-assets/permanent/reference.png" },
                    { id: "video-one", title: "参考视频", type: "video", url: "/api/reference-assets/permanent/reference.mp4" },
                ]}
                selectedReferenceIds={["image-one", "video-one"]}
            />,
        );
        const preview = markup.slice(markup.indexOf('data-testid="canvas-agent-mention-preview"'), markup.indexOf("<textarea"));

        expect(preview).toContain('data-node-id="image-one"');
        expect(preview).toContain('data-node-id="video-one"');
        expect(preview).toContain("inline-flex align-middle rounded-md border");
        expect(preview).toContain("<img");
        expect(preview).toContain("<video");
        expect(preview).toContain("图片1");
        expect(preview).toContain("视频1");
    });
});

describe("Canvas Agent plan notes", () => {
    it("folds the plan decisions and shows the review suggestion without internal fields", () => {
        const markup = renderToStaticMarkup(<AgentPlanNotes decisions={[{ label: "画幅", value: "16:9", reason: "横版主视觉" }]} review={{ summary: "第二张偏冷", issues: [{ message: "统一主色" }] }} muted="#999" />);

        expect(markup).toContain("data-agent-decisions");
        expect(markup).not.toMatch(/<details[^>]*open[^>]*data-agent-decisions/);
        expect(markup).toContain("方案要点（1）");
        expect(markup).toContain("横版主视觉");
        expect(markup).toMatch(/<details open=""[^>]*data-agent-review/);
        expect(markup).toContain("第二张偏冷");
        expect(markup).toContain("统一主色");
    });

    it("renders nothing when there is nothing to show", () => {
        expect(renderToStaticMarkup(<AgentPlanNotes muted="#999" />)).toBe("");
    });
});

describe("Agent 过程区", () => {
    const finished: CanvasAgentProcess = {
        thinking: "先读一下第三个文案的原文。",
        startedAt: 1_000,
        thinkingEndedAt: 4_200,
        steps: [
            { key: "0:c1", name: "read_nodes", summary: "读取画布 3 个节点", status: "done", result: "已读取 3 个节点" },
            { key: "0:c2", name: "view_images", summary: "查看 1 张节点图片", status: "failed", result: "没有可查看的图片" },
        ],
        planItems: [
            { kind: "decision", index: 0, title: "语气：口语化" },
            { kind: "deliverable", index: 0, type: "image", title: "主视觉" },
            { kind: "canvasAction", index: 0, type: "update_node", title: "新品八折啦" },
        ],
        planFinal: true,
        active: false,
    };

    it("规划结束后思考折叠并显示用时，步骤一行一条，正式计划只列产物与画布操作", () => {
        const markup = renderToStaticMarkup(<AgentProcessPanel process={finished} theme={canvasThemes.dark} />);
        expect(markup).toContain("data-agent-thinking");
        expect(markup).not.toMatch(/<details[^>]*open/);
        expect(markup).toContain("已思考 3 秒");
        expect(markup.match(/data-agent-process-step=/g)).toHaveLength(2);
        expect(markup).toContain('data-agent-process-step="failed"');
        expect(markup).toContain("读取画布 3 个节点");
        expect(markup).toContain('data-agent-plan-items="final"');
        expect(markup).toContain("图片 · 主视觉");
        expect(markup).toContain("修改节点 · 新品八折啦");
        expect(markup).not.toContain("语气：口语化");
    });

    it("规划进行中思考默认收起、摘要行露出最近一句；模型没有返回思考时不显示思考区，草稿条目逐条显示", () => {
        const live = renderToStaticMarkup(<AgentProcessPanel process={{ ...finished, active: true, planFinal: false }} theme={canvasThemes.light} />);
        expect(live).not.toMatch(/<details[^>]*open=""/);
        expect(live).toContain("data-agent-thinking-preview");
        expect(live).toContain("思考中");
        expect(live).toContain('data-agent-plan-items="draft"');
        expect(live).toContain("语气：口语化");
        const noThinking = renderToStaticMarkup(<AgentProcessPanel process={{ ...finished, thinking: "", active: true, planFinal: false }} theme={canvasThemes.light} />);
        expect(noThinking).not.toContain("data-agent-thinking");
        expect(noThinking).not.toContain("思考");
    });

    it("Agent 消息正文为空时只渲染过程区", () => {
        const markup = renderToStaticMarkup(<AgentChatMessage item={{ id: "m", role: "assistant", text: "", process: finished }} theme={canvasThemes.light} user={null} />);
        expect(markup).toContain("data-agent-process");
        expect(markup.indexOf("data-agent-process")).toBeLessThan(markup.indexOf("data-agent-plan-items"));
    });
});
