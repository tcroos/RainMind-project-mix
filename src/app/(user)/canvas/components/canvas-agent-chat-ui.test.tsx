import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { canvasThemes } from "@/lib/canvas-theme";
import { AgentChatComposer, AgentChatMessage, AgentPlanNotes, AgentProcessPanel, canvasAgentComposerPlaceholder, canvasAgentWorkflowContinueStage } from "./canvas-agent-chat-ui";
import { agentInputHeight, agentInputKeyAction } from "./canvas-agent-input";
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

        expect(markup).toContain("-right-1.5 -top-1.5");
        expect(markup).toContain("size-7");
        expect(markup).toContain("size-[18px]");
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

describe("Agent 输入框", () => {
    it("Enter 发送、Shift/Alt+Enter 换行、Ctrl/⌘+Enter 也发送；输入法组字中（含 Safari 组字刚结束）不发送", () => {
        expect(agentInputKeyAction({ key: "Enter" })).toBe("submit");
        expect(agentInputKeyAction({ key: "Enter", shiftKey: true })).toBe("newline");
        expect(agentInputKeyAction({ key: "Enter", altKey: true })).toBe("newline");
        expect(agentInputKeyAction({ key: "Enter", metaKey: true })).toBe("submit");
        expect(agentInputKeyAction({ key: "Enter", ctrlKey: true })).toBe("submit");
        expect(agentInputKeyAction({ key: "a" })).toBe("none");
        expect(agentInputKeyAction({ key: "Enter", isComposing: true })).toBe("none");
        expect(agentInputKeyAction({ key: "Enter", keyCode: 229 })).toBe("none");
        expect(agentInputKeyAction({ key: "Enter" }, { endedAt: 1_000, now: 1_010 })).toBe("none");
        expect(agentInputKeyAction({ key: "Enter" }, { endedAt: 1_000, now: 1_500 })).toBe("submit");
    });

    it("高度随内容增长，到上限后内部滚动", () => {
        expect(agentInputHeight(10, 32, 200)).toEqual({ height: 32, scroll: false });
        expect(agentInputHeight(96.4, 32, 200)).toEqual({ height: 97, scroll: false });
        expect(agentInputHeight(480, 32, 200)).toEqual({ height: 200, scroll: true });
    });

    it("单行起步的 textarea；空闲时是发送键，运行中输入为空时变停止键，写了补充要求仍是发送", () => {
        const idle = renderToStaticMarkup(<AgentChatComposer {...baseProps} prompt="" />);
        expect(idle).toMatch(/<textarea[^>]*rows="1"/);
        expect(idle).toMatch(/aria-label="发送"[^>]*disabled=""/);
        expect(idle).not.toContain("data-canvas-agent-stop");
        const running = renderToStaticMarkup(<AgentChatComposer {...baseProps} prompt="" running onStop={vi.fn()} />);
        expect(running).toContain("data-canvas-agent-stop");
        expect(running).toContain('aria-label="停止"');
        expect(running).not.toContain("data-canvas-agent-send");
        const steering = renderToStaticMarkup(<AgentChatComposer {...baseProps} prompt="改成竖版" running onStop={vi.fn()} />);
        expect(steering).toContain('aria-label="发送补充要求"');
        expect(steering).not.toContain("data-canvas-agent-stop");
        // 生成阶段不能插话：写了字也只显示停止
        const locked = renderToStaticMarkup(<AgentChatComposer {...baseProps} prompt="下一步" running sending onStop={vi.fn()} />);
        expect(locked).toContain("data-canvas-agent-stop");
    });

    it("运行中不接收新的参考图；空闲时没有附件就不渲染缩略图行", () => {
        const idle = renderToStaticMarkup(<AgentChatComposer {...baseProps} onAddFiles={vi.fn()} />);
        expect(idle).not.toContain('aria-label="本轮参考素材"');
        expect(idle).not.toMatch(/aria-label="添加参考素材"[^>]*disabled=""|disabled=""[^>]*aria-label="添加参考素材"/);
        const running = renderToStaticMarkup(<AgentChatComposer {...baseProps} onAddFiles={vi.fn()} running onStop={vi.fn()} />);
        expect(running).toMatch(/disabled=""[^>]*aria-label="添加参考素材"/);
    });

    it("占位文字随场景变化", () => {
        expect(canvasAgentComposerPlaceholder({})).toContain("Shift+Enter");
        expect(canvasAgentComposerPlaceholder({ running: true, canSteer: true, answering: true })).toContain("回答");
        expect(canvasAgentComposerPlaceholder({ running: true, canSteer: true })).toContain("补充要求");
        expect(canvasAgentComposerPlaceholder({ running: true })).toContain("停止");
        expect(canvasAgentComposerPlaceholder({ running: true, awaitingConfirmation: true })).toContain("报价");
        expect(canvasAgentComposerPlaceholder({ running: true, awaitingConfirmation: true, destructive: true })).toContain("删除或覆盖");
        // 预算确认卡不是报价卡：占位不能再说「确认上面的报价」；与删除同时待确认时预算卡在前。
        expect(canvasAgentComposerPlaceholder({ running: true, awaitingConfirmation: true, budget: true })).toContain("本次预算");
        expect(canvasAgentComposerPlaceholder({ running: true, awaitingConfirmation: true, budget: true })).not.toContain("报价");
        expect(canvasAgentComposerPlaceholder({ running: true, awaitingConfirmation: true, budget: true, destructive: true })).toContain("本次预算");
    });
});

describe("视频工作流自动续跑消息", () => {
    it("「继续视频创作：进入「X」」显示成阶段分隔线，不是用户气泡", () => {
        expect(canvasAgentWorkflowContinueStage("继续视频创作：进入「角色设计」")).toBe("角色设计");
        expect(canvasAgentWorkflowContinueStage("帮我继续视频创作")).toBeUndefined();
        const markup = renderToStaticMarkup(<AgentChatMessage item={{ id: "u", role: "user", text: "继续视频创作：进入「角色设计」" }} theme={canvasThemes.light} user={null} />);
        expect(markup).toContain("data-agent-stage-divider");
        expect(markup).toContain("进入「角色设计」");
        expect(markup).not.toContain("canvas-agent-user-bubble");
        expect(markup).not.toContain("继续视频创作");
        const normal = renderToStaticMarkup(<AgentChatMessage item={{ id: "u2", role: "user", text: "做个视频" }} theme={canvasThemes.light} user={null} />);
        expect(normal).toContain("canvas-agent-user-bubble");
    });
});


describe("阶段分隔线去重", () => {
    it("重画后再次进入同一阶段不重复画分隔线；换阶段照常显示", async () => {
        const { dropRepeatedStageDividers } = await import("./canvas-agent-chat-ui");
        const messages = [
            { id: "1", role: "user", text: "继续视频创作：进入「场景」" },
            { id: "2", role: "assistant", text: "角色图还满意吗" },
            { id: "3", role: "user", text: "继续视频创作：进入「场景」" },
            { id: "4", role: "assistant", text: "开始做场景" },
            { id: "5", role: "user", text: "继续视频创作：进入「分镜表」" },
            { id: "6", role: "user", text: "我自己说的：进入「分镜表」" },
        ];
        expect(dropRepeatedStageDividers(messages).map((item) => item.id)).toEqual(["1", "2", "4", "5", "6"]);
    });
});

describe("失败只显示一次", () => {
    it("失败说明已在时间线（任务卡原因 / 回复句）里时不再另起红字；时间线没有时照常显示", () => {
        const process = {
            thinking: "",
            planItems: [],
            steps: [],
            timeline: [
                { kind: "text" as const, key: "t1", text: "好的，开始做海报。", source: "reply" as const },
                { kind: "task" as const, key: "k1", taskId: "a", title: "海报", status: "failed" as const, nodeIds: [], error: "上游模型超时，请稍后重试" },
            ],
        };
        const shown = renderToStaticMarkup(<AgentChatMessage item={{ id: "e1", role: "error", title: "Agent 执行失败", text: "上游模型超时，请稍后重试。", process } as never} theme={canvasThemes.light} user={null} />);
        expect(shown.match(/上游模型超时/gu)?.length).toBe(1);
        expect(shown).not.toContain('data-agent-extra="error"');
        const fresh = renderToStaticMarkup(<AgentChatMessage item={{ id: "e2", role: "error", title: "Agent 执行失败", text: "计划格式不对，已停止", process } as never} theme={canvasThemes.light} user={null} />);
        expect(fresh).toContain('data-agent-extra="error"');
    });
});
