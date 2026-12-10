import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("create Agent home layout", () => {
    it("opens Lianjing creation tools from the featured cards", async () => {
        const featureRow = await readFile(resolve(process.cwd(), "src/app/(user)/create/components/create-feature-row.tsx"), "utf8");
        expect(featureRow).toContain('fetch("/api/studio/new-canvas", { method: "POST" })');
        expect(featureRow).not.toContain("/canvas?mode=new");
        expect(featureRow).toMatch(/href: "\/studio\/drama", title: "短剧工坊"/);
    });

    it("keeps Agent input, Seko-style feature row, banner and public inspiration in one flow", async () => {
        const [page, composer, messages, conversationList, generationControls, preferences, featureRow, inspiration, previewModal] = await Promise.all([
            readFile(resolve(process.cwd(), "src/app/(user)/create/page.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/app/(user)/create/components/creative-composer.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/app/(user)/create/components/creative-messages.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/app/(user)/create/components/creative-conversation-list.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/app/(user)/create/components/creative-generation-controls.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/components/create-generation-preferences.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/app/(user)/create/components/create-feature-row.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/app/(user)/create/components/create-inspiration-gallery.tsx"), "utf8"),
            readFile(resolve(process.cwd(), "src/components/works/public-work-preview-modal.tsx"), "utf8"),
        ]);

        expect(page).toContain("创作 Agent");
        // 首屏标题为 3 句轮播（用户要求恢复）
        expect(page).toContain("HERO_HEADLINES");
        expect(page).toContain("<CreateHeroHeadline />");
        expect(page).toContain("createAgentDraftFromHash");
        expect(page).toContain("setCreationMode(incomingDraft.mode)");
        expect(page).toContain('data-testid="creative-conversation-scroll"');
        expect(page).toContain("updateConversationScrollState");
        expect(page).toContain("onWheelCapture");
        expect(page).toContain("scrollingAwayFromLatestRef");
        expect(page).toContain("creativeConversationScrollTransition");
        expect(page).toContain('transition === "collapse"');
        expect(page).toContain('transition === "expand"');
        expect(page).toContain("awayFromLatestRef.current = false");
        expect(page).toContain("setAwayFromLatestState(true)");
        expect(page).toContain("回到底部");
        expect(page).toContain("conversationWasLoadingRef");
        expect(page).toContain("if (wasLoading)");
        expect(page).toContain("resizeObserver.observe(content)");
        expect(messages).toContain('data-testid="creative-message-list"');
        expect(messages).toContain("[assets.length, followLatest, lastMessageId, loading]");
        // 历史与资产共用 CreateSidePanel：几何在组件里，页面只负责挂载
        expect(page).toContain('<CreateSidePanel open={historyOpen} title="创作历史"');
        expect(page).toContain("aria-expanded={historyOpen}");
        const sidePanel = await readFile(resolve(process.cwd(), "src/app/(user)/create/components/create-side-panel.tsx"), "utf8");
        expect(sidePanel).toContain('role="dialog"');
        expect(sidePanel).toContain("var(--announcement-drawer-width, 340px)");
        expect(sidePanel).toContain("fixed inset-0 z-40");
        // 工具组是浮在右上角的图标行，进对话才显示（主页不出现历史 / 资产）
        expect(page).toContain('data-testid="creative-page-tools"');
        expect(page).toContain('!showConversation && "hidden"');
        expect(page).toContain("absolute right-3 top-3 z-30 flex items-center gap-0.5");
        expect(page).not.toContain('data-testid="creative-page-tools" className="h-14');
        expect(page).not.toContain("w-[320px]");
        expect(conversationList).toContain('className="flex h-9 w-full');
        expect(conversationList).toContain("group relative flex min-h-10");
        expect(conversationList).toContain("function groupConversations(");
        expect(conversationList).toContain("最近对话 · {items.length}");
        expect(page).not.toContain("最近创作");
        expect(page).toContain("<CreateInspirationGallery");

        // 「+」是新建对话：留在对话视图、清空消息，用空状态引导，不退回主页
        expect(page).toContain('router.replace("/create?new=1")');
        expect(page).toContain('searchParams.get("new") === "1"');
        expect(page).toContain("<CreativeEmptyChat");
        // 侧栏点 Agent（/create 无参数）回主页：清掉当前会话，首屏内容回来
        expect(page).toContain("if (searchKey || !previous) return;");
        // 首屏顺序：输入 → 特色功能 → 折叠式运营 Banner → 灵感发现
        expect(page.indexOf("<CreateFeatureRow")).toBeLessThan(page.indexOf("<CreateBannerCarousel"));
        expect(page.indexOf("<CreateBannerCarousel")).toBeLessThan(page.indexOf("<CreateInspirationGallery"));
        expect(page).toContain("<CreateHomeHeroBackdrop dimmed={homeDocked} />");
        expect(page).not.toContain("<CreateWorkbenchOverview");
        expect(page).not.toContain("composerHeight");
        expect(page).not.toContain("top-[117px]");
        expect(page).toContain('data-testid="creative-composer-dock"');
        expect(page).toContain('data-compact={homeDocked ? "true" : "false"}');
        expect(page).toContain("setHomeDocked");
        expect(page).toContain("composerMeasureRef");
        // 收起时机跟着"输入框底边快滚出视口"走，不能再按固定像素阈值
        expect(page).toContain("homeComposerDocked");
        expect(page).toContain("composerOriginRef");
        expect(page).toContain('data-testid="creative-composer-dock-anchor"');
        expect(page).not.toContain("scrollTop > 120");
        // 上方输入区必须随内容滚走，不能 sticky 钉住再瞬间搬到底部
        expect(page).not.toContain("sticky top-0 z-20 mt-5 sm:mt-8");
        expect(page).toContain('(!showConversation && homeDocked)');
        expect(page).toContain("<CreateDotField />");
        expect(page).not.toContain("onUseAsset");
        expect(page).toContain("usePublicImage");
        expect(composer).toContain('centered ? "max-w-[900px]"');
        expect(composer).toContain('data-compact={compact ? "true" : "false"}');
        expect(composer).toContain('const mediaAttachments = visibleAttachments.filter((asset) => asset.type !== "text")');
        expect(composer).toContain("<ComposerMediaThumbnail key={asset.id} asset={asset} onRemove={onRemoveAttachment} />");
        expect(composer).toContain('trigger="hover"');
        expect(composer).toContain('placement="top"');
        expect(composer).toContain("暂无可预览内容");
        expect(composer).toContain("autoSize={compactMode ? { minRows: 1, maxRows: 1 }");
        expect(composer).toContain("<CreativeGenerationControls");
        expect(composer).toContain("使用 Skill");
        // 「优化提示词」按钮已移除，不出现在 composer 里
        expect(composer).not.toContain('aria-label={optimizing ? "正在优化提示词" : "优化提示词"}');
        expect(composer).toContain("creativeComposerSendButtonClass");
        expect(page).toContain("optimizePrompt");
        expect(page).toContain("mode: creationMode");
        expect(composer).not.toContain("<ReferenceUploadButton");
        expect(composer).toContain("onClick={onReferenceUpload}");
        expect(composer).toContain("创作类型");
        expect(composer).toContain('hover:bg-[var(--surface-soft)]/60');
        expect(composer).toContain('selected ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]"');
        expect(composer).not.toContain('selected ? "bg-[#eef3f6]');
        expect(composer).toContain('const composerPopoverPlacement = (centered ? "bottomLeft" : "topLeft")');
        expect(composer).toContain("placement={composerPopoverPlacement}");
        expect(composer).not.toContain("上传中");
        expect(composer).toContain("data-delete-indicator");
        expect(composer).toContain("size-[22px]");
        expect(composer).toContain("bg-[#66727f]/95");
        expect(composer).toContain("text-white");
        expect(generationControls).toContain("placement={placement}");
        expect(composer).toContain("hide-scrollbar scroll-fade-x flex min-w-0 flex-1");
        expect(composer).toContain('data-testid="creative-composer-reference-row"');
        // 选中的 Skill 是输入框第一行的行内标签（参照 Seko），正文与高亮层同步缩进
        expect(composer).toContain('data-testid="creative-composer-skill-tag"');
        expect(composer).toContain("[text-indent:var(--skill-indent,0px)]");
        // 引导语可点：填入该 Skill 的示例；工具栏不再放「引用 / 使用 Skill」，改用 @ 与 / 唤起
        expect(composer).toContain('data-testid="creative-composer-skill-example"');
        expect(composer).toContain("输入 @ 引用素材");
        expect(composer).toContain("/ 调用 Skill");
        expect(composer).not.toContain(">使用 Skill</span>");
        expect(composer).not.toContain(">引用</span>");
        expect(composer).toContain("creativeComposerIconButtonClass(false)");
        expect(composer).toContain("creativeComposerSendButtonClass");
        expect(composer).toContain('rounded-[20px] p-0');
        // 面板用不透明纯色底，去掉径向泛光与玻璃透光
        expect(composer).toContain("bg-[var(--surface-panel)]");
        expect(composer).not.toContain("surface-panel-gradient");
        expect(composer).not.toContain("border border-[#e8ebef]");
        expect(generationControls).not.toContain("智能模型");
        expect(generationControls).toContain("选择模型");
        expect(generationControls).toContain('type="radio"');
        expect(generationControls).not.toContain('type="checkbox"');
        expect(generationControls).not.toContain("可与其他模型同时生成");
        expect(generationControls).toContain("onSelectModel(model)");
        expect(generationControls).toContain("<Orbit");
        expect(generationControls).toContain("<GenerationPreferencesControl");
        expect(generationControls).toContain('panelClassName="!w-[440px]"');
        expect(generationControls).not.toContain("选择比例");
        expect(composer).toContain("creativeAssetMentionCandidates(referenceAliasAssets");
        expect(composer).toContain('data-testid="creative-mention-caret-anchor"');
        expect(composer).toContain("max-w-[min(48vw,192px)]");
        expect(composer).toContain("{formatCreditAmount(estimatedVideoCost)}积分");
        expect(preferences).toContain("Agent 模式");
        expect(preferences).toContain("图片生成");
        expect(preferences).toContain("视频生成");
        expect(preferences).toContain("音频生成");
        expect(preferences).toContain("生成参数");
        expect(preferences).toContain("画面比例");
        expect(preferences).toContain("1080P");
        expect(preferences).toContain("选择音色");
        expect(preferences).toContain("<Select");
        expect(preferences).not.toContain("选择模型");
        expect(preferences).not.toContain("修改后立即生效，例如 1024 × 1536");
        expect(preferences).not.toContain("恢复智能");
        expect(composer).not.toContain("CreativeImageSizeControl");
        const pointerDownHandler = composer.slice(composer.indexOf("const onPointerDown"), composer.indexOf("const onPointerMove"));
        const pointerMoveHandler = composer.slice(composer.indexOf("const onPointerMove"), composer.indexOf("const finishDrag"));
        expect(pointerDownHandler).not.toContain("setPointerCapture");
        expect(pointerMoveHandler).toContain("setPointerCapture");
        expect(inspiration).toContain("灵感发现");
        expect(inspiration).toContain("使用提示词");
        expect(inspiration).toContain("复制提示词");
        expect(inspiration).toContain("使用图片");
        expect(inspiration).toContain("listPublicGallery");
        // 作品区是列式瀑布流（最短列优先）+ 无限滚动，空态用本地预设预览
        expect(inspiration).toContain("<ColumnMasonry");
        expect(inspiration).toContain("PRESET_MEDIA");
        expect(inspiration).toContain("预设示例瀑布流");
        expect(inspiration).toContain("clampRatio");
        expect(inspiration).toContain("IntersectionObserver");
        expect(inspiration).toContain("nextCursor");
        expect(inspiration).not.toContain("columns-2");
        expect(inspiration).not.toContain("max-h-[560px]");
        expect(inspiration).toContain("<Dropdown");
        expect(inspiration).toContain("<PublicWorkPreviewModal");
        expect(inspiration).toContain("<LazyMediaImage");
        expect(inspiration).not.toContain("href={`/share/");
        expect(featureRow).toContain('data-testid="create-feature-row"');
        expect(featureRow).toContain("特色功能");
        expect(featureRow).toContain('data-testid="create-feature-start"');
        expect(featureRow).toContain("新建画布创作");
        expect(featureRow).toContain("去创作");
        expect(featureRow).toContain("aspect-video");
        expect(previewModal).toContain('aria-label="引用提示词到 Agent"');
        expect(previewModal).toContain('aria-label="添加参考内容"');
        expect(previewModal).not.toMatch(/>\s*引用到 Agent\s*</);
        expect(previewModal).toContain("复制提示词");
        expect(previewModal).toContain('aria-label="关闭作品详情"');
        // 详情：Dreamina 式全屏层，左侧 340px 做同款面板
        expect(previewModal).toContain("w-[clamp(320px,21vw,400px)] shrink-0");
        expect(previewModal).toContain('asset.mediaType === "image" || asset.mediaType === "video"');
    });
});
