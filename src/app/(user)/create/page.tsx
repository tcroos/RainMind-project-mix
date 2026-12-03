"use client";

import { useVideoReferenceQuote } from "@/hooks/use-video-reference-quote";

import { App, Button, Drawer, Grid, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { ChevronRight, ChevronsDown, FolderOpen, History, Plus, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { CREATIVE_UPLOAD_ACCEPT, creativeUploadKindForMime, creativeUploadMaxBytes, creativeUploadMaxMegabytes, isCreativeUploadMimeType } from "@/lib/creative-upload";
import { creativeReferenceCounts, creativeReferenceSetError } from "@/lib/creative-reference-capabilities";
import { estimateCreativeVideoCost } from "@/lib/creative-video-estimate";
import { creativeSelectedModelProfile } from "@/lib/creative-model-capabilities";
import type { CreateOverviewAsset } from "@/lib/create-workbench-overview";
import type { CreativeAsset, CreativeGenerationMode, CreativeGenerationPreferences, CreativeMessage } from "@/lib/creative-runtime-contract";
import { reconcileCreativeGenerationPreferences } from "@/lib/creative-model-capabilities";
import { cn } from "@/lib/utils";
import type { VideoGenerationReference, VideoReferenceRole } from "@/lib/video-reference-contract";
import { useCreativeAgentModels } from "@/hooks/use-creative-agent-options";
import { listAgentSkills, type AgentSkillSummary } from "@/services/api/agent-skills";
import type { CreativeAgentRun } from "@/services/api/creative";
import { optimizePrompt } from "@/services/api/prompt-optimization";
import { usePublicSessionStore } from "@/stores/use-public-session-store";
import { useConfigStore } from "@/stores/use-config-store";
import type { PublicGalleryItem } from "@/services/api/work-governance";
import { createAgentDraftFromHash } from "@/lib/create-agent-prompt";
import { resolveSiteTitle } from "@/lib/site-brand";

import { CreateDotField } from "./components/create-dot-field";
import { CreativeComposer } from "./components/creative-composer";
import { CreativeAssetsPanel } from "./components/creative-assets-panel";
import { applyAgentGenerationCapability, shouldShowVideoFrameControls } from "./components/creative-composer-video-mode";
import { CreativeConversationList } from "./components/creative-conversation-list";
import { CreateBannerCarousel } from "./components/create-banner-carousel";
import { CreateFeatureRow } from "./components/create-feature-row";
import { PROJECTS_CHANGED_EVENT } from "@/components/layout/sidebar-projects";
import { writeCanvasAgentSeed } from "@/lib/canvas-agent-seed";
import { requestCreditCost } from "@/constant/credits";
import { skillPresentation } from "@/lib/skill-presentation";
import { createCanvasProject } from "@/services/api/canvas-projects";
import { CreateHomeHeroBackdrop } from "./components/create-home-hero-backdrop";
import { CreateInspirationGallery } from "./components/create-inspiration-gallery";
import { CreateSidePanel } from "./components/create-side-panel";
import { CreativeEmptyChat } from "./components/creative-empty-chat";
import { CREATIVE_RESULT_ACTION_EVENT, type CreativeResultAction } from "./components/creative-media-result";
import { CreativeMessages, CREATIVE_DELETE_ROUND_EVENT, CREATIVE_REEDIT_EVENT, CREATIVE_REGENERATE_EVENT, CREATIVE_USE_PROMPT_EVENT } from "./components/creative-messages";
import { publicCreativeAssetPrompt, remapCreativeAssetReferences } from "./components/creative-asset-mention";
import { createConversationHref, createConversationIdFromSearch } from "./create-conversation-navigation";
import { creativeConversationScrollTransition } from "./create-conversation-scroll";
import { homeComposerDocked } from "./create-home-dock";
import { useCreateAgent } from "./use-create-agent";

/* 功能胶囊：图标统一用主题橙（同一色相、只做点缀），
 * 既不回到「天蓝/紫/翡翠/红四色」那种碎，也不至于整页只有黑白。 */

const HOME_DOCK_ENABLED = false;

export default function CreatePage() {
    const { message } = App.useApp();
    const router = useRouter();
    const inputRef = useRef<TextAreaRef>(null);
    const referenceInputRef = useRef<HTMLInputElement>(null);
    const frameInputRef = useRef<HTMLInputElement>(null);
    const frameUploadRoleRef = useRef<FrameRole | undefined>(undefined);
    const initialConversationRestoredRef = useRef(false);
    const initialPromptRestoredRef = useRef(false);
    const conversationScrollRef = useRef<HTMLElement>(null);
    const composerHostRef = useRef<HTMLDivElement>(null);
    const composerLayoutRef = useRef<DOMRect | null>(null);
    const conversationWasLoadingRef = useRef(false);
    const previousScrollTopRef = useRef(0);
    const awayFromLatestRef = useRef(false);
    const scrollingAwayFromLatestRef = useRef(false);
    const touchScrollYRef = useRef<number | undefined>(undefined);
    const promptValueRef = useRef("");
    const promptRevisionRef = useRef(0);
    const optimizingRef = useRef(false);
    const [prompt, setPrompt] = useState("");
    const [optimizingPrompt, setOptimizingPrompt] = useState(false);
    const [skills, setSkills] = useState<AgentSkillSummary[]>([]);
    const [skillsLoading, setSkillsLoading] = useState(true);
    const [selectedSkillId, setSelectedSkillId] = useState<string>();
    const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
    const [creationMode, setCreationMode] = useState<"agent" | CreativeGenerationMode>("image");
    /* 首页参照即梦：「生成」只做图片 / 视频；「Agent 画布」把需求带进一块新画布，由画布里的 Agent 编排 */
    const [homeTab, setHomeTab] = useState<"generate" | "canvas">("generate");
    const [startingCanvas, setStartingCanvas] = useState(false);
    const [skillPickerSignal, setSkillPickerSignal] = useState(0);
    const [generationPreferences, setGenerationPreferences] = useState<CreativeGenerationPreferences>({});
    const searchParams = useSearchParams();
    /* ?new=1 表示「刚点过新建对话」：清空消息但留在对话视图，
     * 用空状态引导填内容；不带任何参数才是主页。
     * 这样侧栏点 Agent（/create 无参数）就能回到主页。 */
    const searchKey = searchParams.toString();
    const newChatMode = searchParams.get("new") === "1";
    /* 点「新建对话」后消息立刻被清空，但 URL 还要等 router.replace 生效。
     * 中间这一两帧 hasConversation 已经是 false、newChatMode 还没来，
     * 会把主页渲染出来闪一下。用本地标记把这几十毫秒盖住。 */
    const [newChatPending, setNewChatPending] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [assetsOpen, setAssetsOpen] = useState(false);
    const [awayFromLatest, setAwayFromLatest] = useState(false);
    const [composerExpanded, setComposerExpanded] = useState(true);
    const [homeDocked, setHomeDocked] = useState(false);
    const [dockSpacerHeight, setDockSpacerHeight] = useState(0);
    const dockAnchorRef = useRef<HTMLDivElement>(null);
    const composerOriginRef = useRef(0);
    const homeDockedRef = useRef(false);
    const showConversationRef = useRef(false);
    const composerMeasureRef = useRef<HTMLDivElement>(null);
    const publicSettings = usePublicSessionStore((state) => state.payload?.settings);
    const config = useConfigStore((state) => state.config);
    const siteTitle = resolveSiteTitle(publicSettings?.site?.title);
    const agent = useCreateAgent();
    const openAgentConversation = agent.openConversation;
    const newAgentConversation = agent.newConversation;
    const hasConversation = agent.messages.length > 0;
    const showConversation = hasConversation || agent.conversationLoading || newChatMode || newChatPending;
    showConversationRef.current = showConversation;
    homeDockedRef.current = homeDocked;
    const selectedSkill = skills.find((skill) => skill.id === selectedSkillId);
    const modelOptions = useCreativeAgentModels();
    const selectedModels = modelOptions.filter((model) => selectedModelIds.includes(model.id));
    const selectedVideoModels = selectedModels.filter((model) => model.capability === "video");
    const defaultVideoModelId = config.videoModel || publicSettings?.defaultModels?.videoModel || "";
    const defaultImageModelId = config.imageModel || publicSettings?.defaultModels?.imageModel || "";
    const defaultVideoModel = modelOptions.find((model) => model.id.toLowerCase() === defaultVideoModelId.toLowerCase());
    const videoCapabilityModels = selectedVideoModels.length ? selectedVideoModels : defaultVideoModel ? [defaultVideoModel] : [];
    const videoReferenceProfile = creativeSelectedModelProfile(videoCapabilityModels, "video");
    const videoReferenceActive = creationMode === "video" || (selectedModels.length > 0 && selectedModels.every((model) => model.capability === "video"));
    const billedVideoModel = videoCapabilityModels.length === 1 && videoCapabilityModels[0].capabilityProfile?.videoBilling?.referenceVideoSeconds ? videoCapabilityModels[0] : undefined;
    const selectedVideoAssets = agent.selectedAssets.filter((asset) => asset.type === "image" || asset.type === "video" || asset.type === "audio");
    const videoQuoteReferences: VideoGenerationReference[] = (["image", "video", "audio"] as const).flatMap((type) =>
        selectedVideoAssets
            .filter((asset) => asset.type === type)
            .map((asset) => {
                const url = asset.serverUrl || (asset.storageKey ? `/api/reference-assets/${asset.storageKey.split("/").map(encodeURIComponent).join("/")}` : asset.remoteUrl || "");
                const role: VideoReferenceRole = type === "image" && asset.id === generationPreferences.video?.firstFrameAssetId ? "first_frame" : type === "image" && asset.id === generationPreferences.video?.lastFrameAssetId ? "last_frame" : "reference";
                return url ? { type, url, role } : undefined;
            })
            .filter((reference): reference is NonNullable<typeof reference> => Boolean(reference)),
    );
    const videoQuote = useVideoReferenceQuote(
        Boolean(videoReferenceActive && billedVideoModel),
        {
            model: billedVideoModel?.id || "",
            size: generationPreferences.video?.size || config.size,
            vquality: generationPreferences.video?.quality || config.vquality,
            videoSeconds: String(generationPreferences.video?.seconds || config.videoSeconds),
            videoGenerateAudio: String(generationPreferences.video?.generateAudio ?? config.videoGenerateAudio),
            videoWatermark: String(generationPreferences.video?.watermark ?? config.videoWatermark),
        },
        videoQuoteReferences,
    );
    const estimatedVideoCost = videoQuote ? videoQuote.quote?.points : estimateCreativeVideoCost(config, videoCapabilityModels, generationPreferences);
    /* 图片也给预计消耗：所选（或默认）图片模型 × 张数，拿不到价格（自有接口、免费档）时不显示 */
    const estimatedImageCost = useMemo(() => {
        if (creationMode !== "image") return undefined;
        const model = selectedModels.find((item) => item.capability === "image")?.id || config.imageModel || publicSettings?.defaultModels?.imageModel || "";
        if (!model) return undefined;
        const cost = requestCreditCost({
            apiSource: config.apiSource,
            modelPointCosts: config.modelPointCosts,
            generationPointMultipliers: config.generationPointMultipliers,
            logicalModels: config.logicalModels,
            imageTiers: config.imageTiers,
            model,
            kind: "image",
            quality: generationPreferences.image?.quality || config.quality,
            count: generationPreferences.image?.count || 1,
        });
        return cost > 0 ? cost : undefined;
    }, [config, creationMode, generationPreferences.image?.count, generationPreferences.image?.quality, publicSettings?.defaultModels?.imageModel, selectedModels]);
    const updatePrompt = useCallback((value: string) => {
        promptValueRef.current = value;
        promptRevisionRef.current += 1;
        setPrompt(value);
    }, []);

    useEffect(() => {
        let active = true;
        void listAgentSkills("all")
            .then((items) => {
                if (active) setSkills(items);
            })
            .catch(() => {
                if (active) setSkills([]);
            })
            .finally(() => {
                if (active) setSkillsLoading(false);
            });
        return () => {
            active = false;
        };
    }, []);

    /* 首页生图/生视频：用户未手动选模型时，默认选中后台配置的默认模型 */
    useEffect(() => {
        if (creationMode !== "image" && creationMode !== "video") return;
        if (selectedModelIds.length > 0) return;
        const defaultId = creationMode === "video" ? defaultVideoModelId : defaultImageModelId;
        if (!defaultId) return;
        const target = modelOptions.find((model) => model.id.toLowerCase() === defaultId.toLowerCase() && model.capability === creationMode);
        if (target) setSelectedModelIds([target.id]);
    }, [creationMode, defaultImageModelId, defaultVideoModelId, modelOptions, selectedModelIds]);

    useEffect(() => {
        if (initialConversationRestoredRef.current) return;
        initialConversationRestoredRef.current = true;
        const conversationId = createConversationIdFromSearch(window.location.search);
        if (!conversationId) return;
        void openAgentConversation(conversationId).catch((error) => {
            message.error(error instanceof Error ? error.message : "恢复对话失败");
            router.replace("/create");
        });
    }, [message, openAgentConversation, router]);

    useEffect(() => {
        if (initialPromptRestoredRef.current) return;
        initialPromptRestoredRef.current = true;
        const incomingDraft = createAgentDraftFromHash(window.location.hash);
        /* Skill 广场「用这个 Skill 开始」：#…&skill=id，切到 Agent 画布并选中该 Skill */
        const incomingSkillId = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("skill") || "";
        if (incomingSkillId) {
            setHomeTab("canvas");
            setCreationMode("agent");
            setSelectedSkillId(incomingSkillId);
            if (incomingDraft?.prompt) updatePrompt(incomingDraft.prompt);
            router.replace("/create");
            window.requestAnimationFrame(() => inputRef.current?.focus());
            return;
        }
        if (!incomingDraft || (!incomingDraft.prompt && !incomingDraft.mode)) return;
        if (incomingDraft.prompt) updatePrompt(incomingDraft.prompt);
        if (incomingDraft.mode) {
            setCreationMode(incomingDraft.mode);
            setGenerationPreferences(incomingDraft.mode === "agent" ? {} : { mode: incomingDraft.mode });
        }
        router.replace("/create");
        window.requestAnimationFrame(() => inputRef.current?.focus());
        message.success(incomingDraft.prompt ? "已填入创作需求" : "已选择创作类型");
    }, [message, router, updatePrompt]);

    useEffect(() => {
        if (!agent.conversationId || createConversationIdFromSearch(window.location.search) === agent.conversationId) return;
        router.replace(createConversationHref(agent.conversationId), { scroll: false });
    }, [agent.conversationId, router]);

    /* 从「某条会话 / 新对话」回到不带参数的 /create，就是回主页：
     * 侧栏点 Agent 走的就是这条路，此时把当前消息清掉，首屏的灵感与项目才会回来。 */
    const previousSearchKeyRef = useRef(searchKey);
    useEffect(() => {
        const previous = previousSearchKeyRef.current;
        previousSearchKeyRef.current = searchKey;
        if (searchKey || !previous) return;
        setNewChatPending(false);
        newAgentConversation();
        setHistoryOpen(false);
        setAssetsOpen(false);
    }, [newAgentConversation, searchKey]);

    // URL 已经切到 ?new=1，本地标记就可以撤掉，后续完全由路由驱动
    useEffect(() => {
        if (newChatMode) setNewChatPending(false);
    }, [newChatMode]);

    useEffect(() => {
        previousScrollTopRef.current = 0;
        awayFromLatestRef.current = false;
        scrollingAwayFromLatestRef.current = false;
        touchScrollYRef.current = undefined;
        setAwayFromLatest(false);
        setComposerExpanded(true);
        setHomeDocked(false);
    }, [agent.conversationId]);

    // 悬浮态需要知道输入区在流内时的高度，靠它占位，避免收起时整页跳动
    useLayoutEffect(() => {
        const element = composerMeasureRef.current;
        if (!element || homeDocked) return;
        const measure = () => setDockSpacerHeight(element.offsetHeight);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [homeDocked, showConversation]);

    // 上方输入区真正滚到看不见（底边越过滚动区顶边）才浮出底部小胶囊，回滚留迟滞带防止抖动。
    // 判定只用「滚动量 vs 输入区底边在内容坐标系里的位置」，不用输入的实时位置——否则收起瞬间
    // 输入区被移到屏幕底部，再量一次就会被判成"没滚走"，于是来回抖。
    // 这个回调必须保持稳定引用：它会被 resize effect 订阅，一旦随 homeDocked 变化就会在
    // "改状态 → effect 重跑 → 再改状态" 之间自激。
    const updateHomeDocked = useCallback((element: HTMLElement) => {
        /* 首页滚动后不再浮出底部输入胶囊：和顶部输入框重复，且会遮住灵感作品（2026-11-28 用户反馈） */
        if (!HOME_DOCK_ENABLED) return;
        void element;
        if (showConversationRef.current) return;
        const docked = homeDockedRef.current;
        if (!docked) {
            const anchor = dockAnchorRef.current;
            if (!anchor) return;
            composerOriginRef.current = anchor.getBoundingClientRect().bottom - element.getBoundingClientRect().top + element.scrollTop;
        }
        const next = homeComposerDocked({ scrollTop: element.scrollTop, origin: composerOriginRef.current, docked });
        if (next === docked) return;
        homeDockedRef.current = next;
        setHomeDocked(next);
    }, []);

    // 窗口尺寸变化会改变输入区底边的位置，立刻重算一次停靠状态
    useEffect(() => {
        const element = conversationScrollRef.current;
        if (!element) return;
        const sync = () => updateHomeDocked(element);
        sync();
        window.addEventListener("resize", sync);
        return () => window.removeEventListener("resize", sync);
    }, [updateHomeDocked]);

    useEffect(() => {
        const wasLoading = conversationWasLoadingRef.current;
        conversationWasLoadingRef.current = agent.conversationLoading;
        const element = conversationScrollRef.current;
        if (!element || agent.conversationLoading || !agent.messages.length) return;
        if (wasLoading) {
            awayFromLatestRef.current = false;
            setAwayFromLatest(false);
            setComposerExpanded(true);
        }
        const content = element.querySelector<HTMLElement>('[data-testid="creative-message-list"]');
        if (!content) return;
        const settle = () => {
            if (awayFromLatestRef.current) return;
            element.scrollTop = element.scrollHeight;
            previousScrollTopRef.current = element.scrollTop;
        };
        const resizeObserver = new ResizeObserver(settle);
        resizeObserver.observe(content);
        const frame = window.requestAnimationFrame(settle);
        return () => {
            window.cancelAnimationFrame(frame);
            resizeObserver.disconnect();
        };
    }, [agent.conversationId, agent.conversationLoading, agent.messages.length]);

    const openConversation = (id: string) => {
        router.push(createConversationHref(id));
        void openAgentConversation(id).catch((error) => {
            message.error(error instanceof Error ? error.message : "打开对话失败");
            router.replace("/create");
        });
    };

    /* 「新建对话」= 清空当前消息、留在对话视图并显示引导，不退回主页 */
    const newConversation = () => {
        // 先立标记再清消息，避免清空到路由生效之间闪一帧主页
        setNewChatPending(true);
        newAgentConversation();
        setHistoryOpen(false);
        setAssetsOpen(false);
        updatePrompt("");
        router.replace("/create?new=1");
    };

    const submit = async () => {
        if (!prompt.trim()) {
            message.warning("请先描述你的创作需求");
            inputRef.current?.focus();
            return;
        }
        if (!showConversation && homeTab === "canvas") {
            if (startingCanvas) return;
            const text = prompt.trim();
            setStartingCanvas(true);
            try {
                const project = await createCanvasProject({ title: canvasTitleFromPrompt(text) });
                writeCanvasAgentSeed(project.id, { prompt: text, skillId: selectedSkillId });
                setSelectedSkillId(undefined);
                window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
                updatePrompt("");
                router.push(`/canvas/${project.id}`);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "新建画布失败");
                setStartingCanvas(false);
            }
            return;
        }
        const videoPreference = generationPreferences.video;
        const videoFrameModeActive = shouldShowVideoFrameControls(creationMode, generationPreferences);
        if (videoFrameModeActive && videoPreference?.referenceMode === "first_frame" && !videoPreference.firstFrameAssetId) {
            message.warning("请先选择视频首帧图片");
            return;
        }
        if (videoFrameModeActive && videoPreference?.referenceMode === "first_last" && (!videoPreference.firstFrameAssetId || !videoPreference.lastFrameAssetId)) {
            message.warning("请先同时选择视频首帧和尾帧图片");
            return;
        }
        if (creationMode === "video" && videoPreference?.referenceMode !== "first_frame" && videoPreference?.referenceMode !== "first_last") {
            const referenceCounts = creativeReferenceCounts(agent.selectedAssets);
            const error = creativeReferenceSetError(videoReferenceProfile, referenceCounts);
            if (error) {
                message.warning(error);
                return;
            }
        }
        promptRevisionRef.current += 1;
        try {
            if (videoQuote && !videoQuote.quote) {
                message.warning(videoQuote.error || "请等待参考视频计费核验完成");
                return;
            }
            const preferences = { ...generationPreferences, ...(videoQuote?.quote ? { video: { ...generationPreferences.video, confirmedQuote: videoQuote.quote } } : {}), ...(creationMode !== "agent" ? { mode: creationMode } : {}) };
            if (
                await agent.submit(prompt, {
                    publicPrompt: publicCreativeAssetPrompt(prompt),
                    skillIds: selectedSkillId ? [selectedSkillId] : [],
                    ...(selectedModelIds.length ? { modelIds: selectedModelIds } : {}),
                    ...(Object.keys(preferences).length ? { preferences } : {}),
                })
            ) {
                updatePrompt("");
                setSelectedSkillId(undefined);
                setGenerationPreferences((current) => (current.video ? { ...current, video: { ...current.video, firstFrameAssetId: undefined, lastFrameAssetId: undefined } } : current));
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材上传失败");
        }
    };

    const retryRound = async (assistantMessage: CreativeMessage, run?: CreativeAgentRun) => {
        try {
            if (!run) return await agent.retrySubmission(assistantMessage.id);
            const failedTasks = run.tasks.filter((task) => task.status === "failed");
            if (failedTasks.length) {
                await agent.retryTasks(
                    run.id,
                    failedTasks.map((task) => task.id),
                );
                return true;
            }
            await agent.retryRun(run.id);
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重试失败");
            return false;
        }
    };

    const uploadAttachments = async (files: File[], successMessage?: string) => {
        const unsupported = files.find((file) => !isCreativeUploadMimeType(file.type));
        if (unsupported) {
            message.error(`${unsupported.name} 不是支持的图片、视频或音频格式`);
            return [] as CreativeAsset[];
        }
        const oversized = files.find((file) => file.size > creativeUploadMaxBytes(creativeUploadKindForMime(file.type)));
        if (oversized) {
            const kind = creativeUploadKindForMime(oversized.type);
            message.error(`${oversized.name} 超过 ${creativeUploadMaxMegabytes(kind)}MB 上限`);
            return [] as CreativeAsset[];
        }
        try {
            const items = await agent.uploadAttachments(files);
            if (items.length) message.success(successMessage || `已添加 ${items.length} 份素材`);
            return items;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材上传失败");
            return [] as CreativeAsset[];
        }
    };

    const uploadReferenceAttachments = async (files: File[]) => {
        if (creationMode !== "video") {
            await uploadAttachments(files);
            return;
        }
        if (files.some((file) => !isCreativeUploadMimeType(file.type) || file.size > creativeUploadMaxBytes(creativeUploadKindForMime(file.type)))) {
            await uploadAttachments(files);
            return;
        }
        const currentCounts = creativeReferenceCounts(agent.selectedAssets);
        const nextCounts = { ...currentCounts };
        for (const file of files) {
            const type = file.type.split("/")[0];
            if (type === "image" || type === "video" || type === "audio") nextCounts[type] += 1;
        }
        const error = creativeReferenceSetError(videoReferenceProfile, nextCounts);
        if (error) {
            message.warning(error);
            return;
        }
        await uploadAttachments(files, `已添加 ${files.length} 份参考素材`);
    };

    const usePublicPrompt = (value: string) => {
        updatePrompt(value);
        window.requestAnimationFrame(() => inputRef.current?.focus());
        message.success("已填入公开提示词");
    };

    const optimizeCurrentPrompt = async () => {
        const source = promptValueRef.current.trim();
        if (!source || optimizingRef.current) return;
        const revision = promptRevisionRef.current;
        optimizingRef.current = true;
        setOptimizingPrompt(true);
        try {
            const optimized = await optimizePrompt({ requestId: `prompt-${crypto.randomUUID()}`, prompt: source, mode: creationMode });
            if (promptRevisionRef.current !== revision) {
                message.info("输入内容已变化，未覆盖当前提示词");
                return;
            }
            updatePrompt(optimized);
            window.requestAnimationFrame(() => inputRef.current?.focus());
            message.success("提示词已优化");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "提示词优化失败");
        } finally {
            optimizingRef.current = false;
            setOptimizingPrompt(false);
        }
    };

    const importReferenceMedia = async (input: { url: string; mimeType?: string; fileStem: string }) => {
        try {
            const response = await fetch(input.url);
            if (!response.ok) throw new Error("读取参考素材失败");
            const blob = await response.blob();
            const mimeType = blob.type || input.mimeType || "";
            if (!isCreativeUploadMimeType(mimeType)) throw new Error("该媒体格式暂不支持作为参考素材");
            const extension = mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png";
            const referenced = await uploadAttachments([new File([blob], `${input.fileStem}.${extension}`, { type: mimeType })], "已引用到 Agent 输入框");
            if (referenced.length) window.requestAnimationFrame(() => inputRef.current?.focus());
        } catch (error) {
            message.error(error instanceof Error ? error.message : "引用素材失败");
        }
    };

    const usePublicImage = async (item: PublicGalleryItem) => {
        const preview = item.preview;
        if (!preview || preview.mediaType !== "image") return;
        await importReferenceMedia({ url: preview.url, mimeType: preview.mimeType, fileStem: item.slug });
    };

    const selectSkill = (skill: AgentSkillSummary) => {
        /* Skill 只在 Agent 里生效：首页在「生成」时点快捷 Skill，顺手切到「Agent 画布」 */
        if (!showConversation && homeTab !== "canvas") changeHomeTab("canvas");
        setSelectedSkillId(skill.id);
        window.requestAnimationFrame(() => inputRef.current?.focus());
    };

    const selectModel = (model: (typeof modelOptions)[number]) => {
        setSelectedModelIds([model.id]);
        setGenerationPreferences((preferences) => reconcileCreativeGenerationPreferences(preferences, [model]));
        window.requestAnimationFrame(() => inputRef.current?.focus());
    };

    function changeHomeTab(tab: "generate" | "canvas") {
        setHomeTab(tab);
        if (tab === "generate") setSelectedSkillId(undefined);
        setCreationMode(tab === "canvas" ? "agent" : (current) => (current === "image" || current === "video" ? current : "image"));
    }
    const changeCreationMode = (mode: "agent" | CreativeGenerationMode) => {
        setCreationMode(mode);
        setGenerationPreferences((current) => {
            const automaticPreferences = { ...current };
            delete automaticPreferences.mode;
            const next: CreativeGenerationPreferences = mode === "agent" ? automaticPreferences : { ...current, mode };
            if (mode === "video" || !next.video) return next;
            return { ...next, video: { ...next.video, referenceMode: "reference", firstFrameAssetId: undefined, lastFrameAssetId: undefined } };
        });
        if (mode === "agent") {
            setSelectedModelIds([]);
            return;
        }
        setSelectedModelIds([]);
    };

    const changeGenerationCapability = (capability: CreativeGenerationMode) => {
        setGenerationPreferences((current) => {
            const next = { ...current, mode: capability };
            if (capability === "video" || !current.video) return next;
            return { ...next, video: { ...current.video, referenceMode: "reference", firstFrameAssetId: undefined, lastFrameAssetId: undefined } };
        });
    };

    const changeGenerationPreference = (capability: "image" | "video" | "audio", patch: Record<string, string | number | boolean>) => {
        setGenerationPreferences((current) => {
            const activePreferences = applyAgentGenerationCapability(creationMode, capability, current);
            if (capability !== "video") return { ...activePreferences, [capability]: { ...activePreferences[capability], ...patch } };
            const nextVideo = { ...activePreferences.video, ...patch };
            if (patch.referenceMode === "reference") return { ...activePreferences, video: { ...nextVideo, firstFrameAssetId: undefined, lastFrameAssetId: undefined } };
            if (patch.referenceMode === "first_frame") return { ...activePreferences, video: { ...nextVideo, lastFrameAssetId: undefined } };
            return { ...activePreferences, video: nextVideo };
        });
    };

    const selectVideoFrame = (role: FrameRole, assetId: string) => {
        const otherId = role === "first_frame" ? generationPreferences.video?.lastFrameAssetId : generationPreferences.video?.firstFrameAssetId;
        if (otherId === assetId) {
            message.warning("首帧和尾帧不能使用同一张图片");
            return;
        }
        setGenerationPreferences((current) => {
            const video = current.video || {};
            return {
                ...current,
                video: {
                    ...video,
                    referenceMode: role === "last_frame" ? "first_last" : video.referenceMode === "first_last" ? "first_last" : "first_frame",
                    ...(role === "first_frame" ? { firstFrameAssetId: assetId } : { lastFrameAssetId: assetId }),
                },
            };
        });
    };

    const removeVideoFrame = (role: FrameRole) => {
        setGenerationPreferences((current) =>
            current.video
                ? {
                      ...current,
                      video: {
                          ...current.video,
                          ...(role === "first_frame" ? { firstFrameAssetId: undefined } : { lastFrameAssetId: undefined }),
                      },
                  }
                : current,
        );
    };

    const removeAttachment = (id: string) => {
        const currentAssetIds = agent.selectedAssetIds;
        const nextAssetIds = currentAssetIds.filter((assetId) => assetId !== id);
        const nextPrompt = remapCreativeAssetReferences(promptValueRef.current, [...agent.assets, ...agent.selectedAssets], currentAssetIds, nextAssetIds);
        agent.removeAttachment(id);
        if (nextPrompt !== promptValueRef.current) updatePrompt(nextPrompt);
        setGenerationPreferences((current) =>
            current.video
                ? {
                      ...current,
                      video: {
                          ...current.video,
                          ...(current.video.firstFrameAssetId === id ? { firstFrameAssetId: undefined } : {}),
                          ...(current.video.lastFrameAssetId === id ? { lastFrameAssetId: undefined } : {}),
                      },
                  }
                : current,
        );
    };

    const toggleReferencedAsset = (id: string) => {
        const currentAssetIds = agent.selectedAssetIds;
        const nextAssetIds = currentAssetIds.includes(id) ? currentAssetIds.filter((assetId) => assetId !== id) : [...currentAssetIds, id];
        const nextPrompt = remapCreativeAssetReferences(promptValueRef.current, [...agent.assets, ...agent.selectedAssets], currentAssetIds, nextAssetIds);
        agent.toggleAsset(id);
        if (nextPrompt !== promptValueRef.current) updatePrompt(nextPrompt);
    };

    const setAwayFromLatestState = (away: boolean) => {
        if (away === awayFromLatestRef.current) return;
        awayFromLatestRef.current = away;
        setAwayFromLatest(away);
    };

    const updateConversationScrollState = (element: HTMLElement) => {
        const scrollTop = element.scrollTop;
        const distanceFromLatest = Math.max(0, element.scrollHeight - element.clientHeight - scrollTop);
        const transition = creativeConversationScrollTransition({
            scrollTop,
            previousScrollTop: previousScrollTopRef.current,
            distanceFromLatest,
            userScrollingAway: scrollingAwayFromLatestRef.current,
        });
        if (Math.abs(scrollTop - previousScrollTopRef.current) > 3) scrollingAwayFromLatestRef.current = false;
        previousScrollTopRef.current = scrollTop;
        if (transition === "collapse") {
            setAwayFromLatestState(true);
            setComposerExpanded(false);
        } else if (transition === "expand") {
            scrollingAwayFromLatestRef.current = false;
            setAwayFromLatestState(false);
            setComposerExpanded(true);
        }
    };

    const scrollToLatest = () => {
        scrollingAwayFromLatestRef.current = false;
        awayFromLatestRef.current = false;
        setAwayFromLatest(false);
        setComposerExpanded(true);
        const element = conversationScrollRef.current;
        if (!element) return;
        previousScrollTopRef.current = element.scrollTop;
        const settle = (behavior: ScrollBehavior = "smooth") => element.scrollTo({ top: element.scrollHeight, behavior });
        const resizeObserver = new ResizeObserver(() => settle("auto"));
        resizeObserver.observe(element);
        window.requestAnimationFrame(() => {
            settle();
            window.requestAnimationFrame(() => settle());
            window.setTimeout(() => {
                settle("auto");
                resizeObserver.disconnect();
            }, 500);
        });
    };

    const composerCompact = showConversation && awayFromLatest && !composerExpanded;
    useLayoutEffect(() => {
        const host = composerHostRef.current;
        if (!host) return;
        const next = host.getBoundingClientRect();
        const previous = composerLayoutRef.current;
        if (previous && (Math.abs(previous.top - next.top) > 1 || Math.abs(previous.left - next.left) > 1)) {
            host.animate([{ transform: `translate(${previous.left - next.left}px, ${previous.top - next.top}px)` }, { transform: "translate(0, 0)" }], { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" });
        }
        composerLayoutRef.current = next;
    }, [showConversation]);
    /* 结果图悬停操作：引用该图并预填一句引导，切到对应创作类型 */
    useEffect(() => {
        const onAction = (event: Event) => {
            const { action, assetId } = (event as CustomEvent<{ action: CreativeResultAction; assetId: string }>).detail || {};
            if (!assetId) return;
            agent.selectAsset(assetId);
            if (action === "video") {
                setCreationMode("video");
                updatePrompt("让这张图动起来：");
            } else {
                setCreationMode("image");
                updatePrompt("在这张图的基础上修改：");
            }
            window.requestAnimationFrame(() => inputRef.current?.focus());
        };
        window.addEventListener(CREATIVE_RESULT_ACTION_EVENT, onAction);
        return () => window.removeEventListener(CREATIVE_RESULT_ACTION_EVENT, onAction);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- agent.selectAsset 每次渲染都是新函数，只需最新闭包
    }, [updatePrompt]);

    /* 生成结果「使用提示词」：把该轮提示词填回输入框 */
    useEffect(() => {
        const onUsePrompt = (event: Event) => {
            const text = (event as CustomEvent<{ text?: string }>).detail?.text;
            if (typeof text !== "string" || !text.trim()) return;
            updatePrompt(text);
            window.requestAnimationFrame(() => inputRef.current?.focus());
        };
        window.addEventListener(CREATIVE_USE_PROMPT_EVENT, onUsePrompt);
        return () => window.removeEventListener(CREATIVE_USE_PROMPT_EVENT, onUsePrompt);
    }, [updatePrompt]);

    /* 重新编辑：回填提示词，并恢复该轮的创作类型、参数与模型 */
    useEffect(() => {
        const onReedit = (event: Event) => {
            const detail = (event as CustomEvent<{ text?: string; mode?: CreativeGenerationMode; preferences?: CreativeGenerationPreferences; modelIds?: string[] }>).detail || {};
            if (typeof detail.text !== "string" || !detail.text.trim()) return;
            updatePrompt(detail.text);
            if (detail.mode) setCreationMode(detail.mode);
            if (detail.preferences) setGenerationPreferences(detail.preferences);
            if (detail.modelIds?.length) setSelectedModelIds(detail.modelIds);
            window.requestAnimationFrame(() => inputRef.current?.focus());
        };
        window.addEventListener(CREATIVE_REEDIT_EVENT, onReedit);
        return () => window.removeEventListener(CREATIVE_REEDIT_EVENT, onReedit);
    }, [updatePrompt]);

    /* 重新生成：用同一提示词、参数与模型再跑一次 */
    useEffect(() => {
        const onRegenerate = (event: Event) => {
            const detail = (event as CustomEvent<{ text?: string; assetIds?: string[]; preferences?: CreativeGenerationPreferences; modelIds?: string[] }>).detail || {};
            if (typeof detail.text !== "string" || !detail.text.trim()) return;
            void agent
                .submit(detail.text, {
                    publicPrompt: publicCreativeAssetPrompt(detail.text),
                    ...(detail.assetIds?.length ? { assetIds: detail.assetIds } : {}),
                    ...(detail.preferences ? { preferences: detail.preferences } : {}),
                    ...(detail.modelIds?.length ? { modelIds: detail.modelIds } : {}),
                })
                .catch((error: unknown) => message.error(error instanceof Error ? error.message : "重新生成失败"));
        };
        window.addEventListener(CREATIVE_REGENERATE_EVENT, onRegenerate);
        return () => window.removeEventListener(CREATIVE_REGENERATE_EVENT, onRegenerate);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 事件里取最新的 agent.submit
    }, [agent.submit, message]);

    /* 删除本批次：后端清库 + 本地移除该轮 */
    useEffect(() => {
        const onDeleteRound = (event: Event) => {
            const { runId, messageIds } = (event as CustomEvent<{ runId?: string; messageIds?: string[] }>).detail || {};
            if (!runId) return;
            void agent
                .removeRound(runId, messageIds || [])
                .then(() => message.success("已删除本批次"))
                .catch((error: unknown) => message.error(error instanceof Error ? error.message : "删除本批次失败"));
        };
        window.addEventListener(CREATIVE_DELETE_ROUND_EVENT, onDeleteRound);
        return () => window.removeEventListener(CREATIVE_DELETE_ROUND_EVENT, onDeleteRound);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [agent.removeRound, message]);

    /* ⌘K / Ctrl+K 聚焦输入框 */
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                inputRef.current?.focus();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    /* 拖拽上传：把图片 / 视频 / 音频拖到页面任意位置就加为参考素材 */
    const [dragActive, setDragActive] = useState(false);
    const dragDepthRef = useRef(0);
    const dragHandlers = {
        onDragEnter: (event: React.DragEvent) => {
            if (!Array.from(event.dataTransfer.types).includes("Files")) return;
            event.preventDefault();
            dragDepthRef.current += 1;
            setDragActive(true);
        },
        onDragOver: (event: React.DragEvent) => {
            if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
        },
        onDragLeave: () => {
            dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
            if (!dragDepthRef.current) setDragActive(false);
        },
        onDrop: (event: React.DragEvent) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            dragDepthRef.current = 0;
            setDragActive(false);
            void uploadAttachments(Array.from(event.dataTransfer.files));
        },
    };

    const composer = (
        <CreativeComposer
            inputRef={inputRef}
            value={prompt}
            busy={agent.sending}
            optimizing={optimizingPrompt}
            centered={!showConversation}
            onChange={updatePrompt}
            onOptimize={() => void optimizeCurrentPrompt()}
            onSubmit={() => void submit()}
            onCancel={() => void agent.cancel().catch((error) => message.error(error instanceof Error ? error.message : "停止任务失败"))}
            attachments={agent.selectedAssets}
            skills={skills}
            skillsLoading={skillsLoading}
            selectedSkill={selectedSkill}
            models={modelOptions}
            selectedModels={selectedModels}
            creationMode={creationMode}
            openSkillPickerSignal={skillPickerSignal}
            allowSkills={showConversation || homeTab === "canvas"}
            modeOptions={homeTab === "canvas" ? ["agent"] : ["image", "video", "audio"]}
            placeholder={showConversation ? undefined : homeTab === "canvas" ? "描述你的创作需求，Agent 会在一块新画布上帮你拆解并编排图片、视频和音频" : creationMode === "video" ? "请描述你想生成的视频" : creationMode === "audio" ? "请描述你想生成的音频" : "请描述你想生成的图片"}
            generationPreferences={generationPreferences}
            referenceProfile={videoReferenceActive ? videoReferenceProfile : undefined}
            estimatedVideoCost={videoReferenceActive ? estimatedVideoCost : estimatedImageCost}
            uploading={agent.uploading}
            compact={composerCompact || (!showConversation && homeDocked)}
            floating={!showConversation && homeDocked}
            onExpand={() => {
                setComposerExpanded(true);
                if (!showConversation) {
                    setHomeDocked(false);
                    conversationScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }
                window.requestAnimationFrame(() => inputRef.current?.focus());
            }}
            onRemoveAttachment={removeAttachment}
            onSelectSkill={selectSkill}
            onRemoveSkill={() => setSelectedSkillId(undefined)}
            onSelectModel={selectModel}
            onChangeCreationMode={changeCreationMode}
            onChangeGenerationCapability={changeGenerationCapability}
            onChangeGenerationPreference={changeGenerationPreference}
            onSelectVideoFrame={selectVideoFrame}
            onUploadVideoFrame={(role) => {
                frameUploadRoleRef.current = role;
                frameInputRef.current?.click();
            }}
            onRemoveVideoFrame={removeVideoFrame}
            onReferenceUpload={() => referenceInputRef.current?.click()}
            onPasteImages={(files) => void uploadAttachments(files)}
            referenceAssets={agent.assets}
            selectedAssetIds={agent.selectedAssetIds}
            onReferenceAsset={agent.selectAsset}
        />
    );

    /* 历史记录用统一的右侧浮层外壳：位置、宽度、圆角、投影对齐「消息中心」，
     * 点 × 或面板外任意位置都会关闭。 */
    const historyList = (
        <div className="flex h-full min-h-0 flex-col pt-1">
            <CreativeConversationList
                items={agent.conversations}
                activeId={agent.conversationId}
                loading={agent.historyLoading}
                hasMore={agent.historyHasMore}
                loadingMore={agent.historyLoadingMore}
                onLoadMore={() => void agent.loadMoreConversations()}
                onNew={() => {
                    newConversation();
                    setHistoryOpen(false);
                }}
                onOpen={(id) => {
                    openConversation(id);
                    setHistoryOpen(false);
                }}
                onRename={async (id, title) => {
                    try {
                        await agent.renameConversation(id, title);
                        message.success("标题已更新");
                    } catch (error) {
                        message.error(error instanceof Error ? error.message : "修改标题失败");
                        throw error;
                    }
                }}
                onDelete={async (ids) => {
                    try {
                        await agent.deleteConversations(ids);
                        message.success(ids.length > 1 ? `已删除 ${ids.length} 条对话` : "对话已删除");
                    } catch (error) {
                        message.error(error instanceof Error ? error.message : "删除对话失败");
                        throw error;
                    }
                }}
            />
        </div>
    );

    return (
        <main className="relative flex h-full min-h-0 flex-col overflow-hidden text-[var(--ink-1)]" {...dragHandlers}>
            {dragActive ? (
                <div data-testid="create-drop-overlay" className="pointer-events-none absolute inset-3 z-[60] grid place-items-center rounded-3xl border-2 border-dashed border-[var(--brand-500)] bg-[var(--surface-canvas)]/80 backdrop-blur-sm">
                    <div className="text-center">
                        <p className="text-[18px] font-semibold text-[var(--ink-1)]">松开即可添加为参考素材</p>
                        <p className="mt-1 text-[13px] text-[var(--ink-3)]">支持图片、视频和音频</p>
                    </div>
                </div>
            ) : null}
            <CreateDotField />
            <div className="relative flex min-h-0 flex-1">
                {/* 右侧浮层展开时给对话让出宽度，消息不会被面板压住 */}
                <div className={cn("relative flex min-w-0 flex-1 flex-col transition-[padding] duration-200", (historyOpen || assetsOpen) && "lg:pr-[calc(var(--announcement-drawer-width,340px)+28px)]")}>
                    {/* 主页只留首屏内容：历史 / 资产是「对话里」的工具，进了对话才出现 */}
                    {showConversation && hasConversation ? (
                        <CreateConversationTitle
                            title={agent.conversations.find((item) => item.id === agent.conversationId)?.title || "新对话"}
                            onRename={async (title) => {
                                if (!agent.conversationId) return;
                                try {
                                    await agent.renameConversation(agent.conversationId, title);
                                } catch (error) {
                                    message.error(error instanceof Error ? error.message : "修改标题失败");
                                }
                            }}
                        />
                    ) : null}
                    <div className={cn("pointer-events-none absolute right-3 top-3 z-30 flex items-center gap-0.5 sm:right-5", !showConversation && "hidden")} data-testid="creative-page-tools">
                        {hasConversation ? (
                            <Tooltip title="新建对话" placement="bottom">
                            <Button
                                type="text"
                                shape="circle"
                                className="pointer-events-auto !size-9 !min-w-9 !text-[var(--ink-2)] hover:!bg-[var(--surface-soft)] hover:!text-[var(--ink-1)]"
                                icon={<Plus className="size-4" />}
                                onClick={newConversation}
                                aria-label="新建对话"
                            />
                            </Tooltip>
                        ) : null}
                        <Tooltip title="创作历史" placement="bottom">
                        <Button
                            type="text"
                            shape="circle"
                            className={
                                historyOpen ? "pointer-events-auto !size-9 !min-w-9 !bg-[var(--surface-inset)] !text-[var(--ink-1)]" : "pointer-events-auto !size-9 !min-w-9 !text-[var(--ink-2)] hover:!bg-[var(--surface-soft)] hover:!text-[var(--ink-1)]"
                            }
                            icon={<History className="size-4" />}
                            onClick={() => {
                                setHistoryOpen((current) => !current);
                                setAssetsOpen(false);
                            }}
                            aria-label={historyOpen ? "关闭创作历史" : "打开创作历史"}
                            aria-expanded={historyOpen}
                        />
                        </Tooltip>
                        <Tooltip title="本对话的素材" placement="bottom">
                        <Button
                            type="text"
                            shape="circle"
                            icon={<FolderOpen className="size-4" />}
                            className={
                                assetsOpen ? "pointer-events-auto !size-9 !min-w-9 !bg-[var(--surface-inset)] !text-[var(--ink-1)]" : "pointer-events-auto !size-9 !min-w-9 !text-[var(--ink-2)] hover:!bg-[var(--surface-soft)] hover:!text-[var(--ink-1)]"
                            }
                            onClick={() => {
                                setAssetsOpen((current) => !current);
                                setHistoryOpen(false);
                            }}
                            aria-label={assetsOpen ? "关闭资产面板" : "打开资产面板"}
                            aria-expanded={assetsOpen}
                        />
                        </Tooltip>
                    </div>

                    <section
                        ref={conversationScrollRef}
                        data-testid="creative-conversation-scroll"
                        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
                        onScroll={(event) => {
                            updateConversationScrollState(event.currentTarget);
                            updateHomeDocked(event.currentTarget);
                        }}
                        onWheelCapture={(event) => {
                            if (event.deltaY < 0) scrollingAwayFromLatestRef.current = true;
                            else if (event.deltaY > 0) scrollingAwayFromLatestRef.current = false;
                        }}
                        onTouchStart={(event) => {
                            touchScrollYRef.current = event.touches[0]?.clientY;
                        }}
                        onTouchMove={(event) => {
                            const nextY = event.touches[0]?.clientY;
                            const previousY = touchScrollYRef.current;
                            if (nextY === undefined || previousY === undefined) return;
                            if (nextY > previousY) scrollingAwayFromLatestRef.current = true;
                            else if (nextY < previousY) scrollingAwayFromLatestRef.current = false;
                            touchScrollYRef.current = nextY;
                        }}
                        onTouchEnd={() => {
                            touchScrollYRef.current = undefined;
                        }}
                        onKeyDownCapture={(event) => {
                            if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) scrollingAwayFromLatestRef.current = true;
                            else if (["ArrowDown", "PageDown", "End"].includes(event.key) || event.key === " ") scrollingAwayFromLatestRef.current = false;
                        }}
                    >
                        {showConversation && !hasConversation && !agent.conversationLoading ? (
                            <CreativeEmptyChat
                                siteTitle={siteTitle}
                                skills={skills.slice(0, 4)}
                                onPickSkill={(skill) => selectSkill(skill)}
                                onPick={(value) => {
                                    updatePrompt(value);
                                    window.requestAnimationFrame(() => inputRef.current?.focus());
                                }}
                            />
                        ) : showConversation ? (
                            <CreativeMessages
                                messages={agent.messages}
                                presentation={creationMode === "agent" ? "agent" : "gen"}
                                assets={agent.assets}
                                loading={agent.conversationLoading}
                                projectLinks={agent.projectLinks}
                                projectErrors={agent.projectErrors}
                                runDetails={agent.runDetails}
                                materializingProjectId={agent.materializingProjectId}
                                onMaterializeProject={agent.materializeProject}
                                onRetryMessage={retryRound}
                                onConfirmRunQuote={(runId) => void agent.confirmRunQuote(runId)}
                                onCancelRun={(runId) => void agent.cancelRun(runId)}
                                quoteActionRunId={agent.quoteActionRunId}
                                quoteActionKind={agent.quoteActionKind}
                                quoteActionErrors={agent.quoteActionError}
                                selectedAssetIds={agent.selectedAssetIds}
                                onToggleAsset={toggleReferencedAsset}
                                hasOlder={agent.hasOlderMessages}
                                olderLoading={agent.olderMessagesLoading}
                                onLoadOlder={() => void agent.loadOlderMessages()}
                                followLatest={!awayFromLatest}
                            />
                        ) : (
                            <div className="relative isolate min-h-full">
                                <CreateHomeHeroBackdrop dimmed={homeDocked} />
                                <div
                                    className="relative mx-auto flex w-full min-w-0 max-w-[1920px] flex-col items-center px-2 pb-3 pt-4 sm:px-8 sm:pb-6 sm:pt-7 lg:pt-[clamp(24px,5vh,52px)]"
                                    style={homeDocked ? { paddingBottom: 104 } : undefined}
                                >
                                    {/* 首屏标题：语义 h1 保留「{siteTitle} 创作 Agent」，视觉上是一句每 4 秒轮播的引导语 */}
                                    <div className="relative z-10 text-center">
                                        <h1 className="sr-only">{siteTitle} 创作 Agent</h1>
                                        <CreateHeroHeadline />
                                        <div role="tablist" aria-label="创作方式" data-testid="create-home-tabs" className="relative mx-auto mt-3 inline-flex rounded-full bg-black/[0.06] p-0 backdrop-blur-xl dark:bg-white/20 sm:mt-3.5">
                                            {/* 选中态滑块：圆头胶囊，四周 2px 内边距，悬在轨道里；浅色纯白、深色叠柔光渐变 */}
                                            <span
                                                aria-hidden
                                                className="pointer-events-none absolute inset-y-[2px] w-[calc(50%-4px)] overflow-hidden rounded-full bg-white transition-[left] duration-300 ease-[cubic-bezier(.22,.61,.36,1)]"
                                                style={{ left: homeTab === "canvas" ? "calc(50% + 2px)" : "2px" }}
                                            >
                                                <span
                                                    aria-hidden
                                                    className="absolute inset-0 opacity-0 transition-opacity duration-300 dark:opacity-100"
                                                    style={{ background: "radial-gradient(130% 170% at 10% 35%, #ffd8b0 0%, rgba(255,216,176,0) 55%), radial-gradient(130% 170% at 90% 65%, #c9e2ff 0%, rgba(201,226,255,0) 55%), #ffffff" }}
                                                />
                                            </span>
                                            {([
                                                { key: "generate", label: "生成" },
                                                { key: "canvas", label: "Agent 画布" },
                                            ] as const).map((tab) => (
                                                <button
                                                    key={tab.key}
                                                    type="button"
                                                    role="tab"
                                                    aria-selected={homeTab === tab.key}
                                                    onClick={() => changeHomeTab(tab.key)}
                                                    /* 全局 .workspace-shell button 的文字色带 !important，选中态的反色只能写在 style 里 */
                                                    style={homeTab === tab.key ? { color: "#1f2328" } : undefined}
                                                    className={cn(
                                                        "relative z-10 h-9 w-[120px] rounded-full px-6 text-[14px] font-medium transition-colors duration-300 sm:w-[150px]",
                                                        homeTab === tab.key ? "" : "text-[var(--ink-2)] hover:text-[var(--ink-1)]",
                                                    )}
                                                >
                                                    {tab.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    <div
                                        ref={composerHostRef}
                                        data-testid="creative-composer-dock"
                                        data-compact={homeDocked ? "true" : "false"}
                                        className={cn("w-full", homeDocked ? "pointer-events-none absolute inset-x-0 bottom-0 z-30 px-2.5 pb-3 sm:px-8 sm:pb-5" : "relative z-20 mt-3 sm:mt-4")}
                                    >
                                        <div ref={composerMeasureRef} className={cn("relative", homeDocked && "pointer-events-auto mx-auto w-full max-w-[620px]")}>
                                            {composer}
                                        </div>
                                    </div>
                                    {/* 占位锚点：任何时候都留在输入区原位，既托住滚动位置，也作为“输入框底边”的测量基准 */}
                                    <div ref={dockAnchorRef} aria-hidden data-testid="creative-composer-dock-anchor" className={cn("w-full shrink-0", homeDocked && "mt-5 sm:mt-8")} style={{ height: homeDocked ? dockSpacerHeight : 0 }} />
                                    {/* 快捷 Skill（参照 Seko）：带缩略图的胶囊卡片，选中高亮；末尾「更多 Skill」打开完整选择器 */}
                                    <div data-testid="create-skill-shortcuts" className="hide-scrollbar mt-5 flex w-full max-w-[1200px] min-w-0 items-center justify-start gap-2 overflow-x-auto py-1 sm:mt-6 sm:justify-center">
                                        {skillsLoading
                                            ? Array.from({ length: 4 }, (_, index) => <span key={index} className="h-11 w-36 shrink-0 animate-pulse rounded-xl bg-[var(--surface-inset)]" />)
                                            : skills.slice(0, 5).map((skill) => {
                                                  const cover = skillPresentation(skill).cover;
                                                  const active = selectedSkillId === skill.id;
                                                  return (
                                                      <button
                                                          key={skill.id}
                                                          type="button"
                                                          aria-pressed={active}
                                                          aria-label={`使用 ${skill.name} Skill`}
                                                          title={skill.description}
                                                          onClick={() => (active ? setSelectedSkillId(undefined) : selectSkill(skill))}
                                                          className={cn(
                                                              "group inline-flex h-11 shrink-0 items-center gap-2.5 rounded-xl bg-white/55 py-1 pl-1 pr-3.5 text-[13.5px] font-medium text-[var(--ink-1)] shadow-[0_1px_2px_rgba(17,17,19,0.05),inset_0_0_0_1px_var(--hairline)] backdrop-blur-xl transition hover:-translate-y-px hover:bg-white/70 hover:shadow-[0_6px_16px_-8px_rgba(17,17,19,0.25),inset_0_0_0_1px_var(--hairline)] dark:bg-white/10 dark:hover:bg-white/20",
                                                              active && "shadow-[inset_0_0_0_1.5px_var(--ink-1)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-1)]",
                                                          )}
                                                      >
                                                          {cover ? (
                                                              <img src={cover} alt="" width={36} height={36} className="size-9 shrink-0 rounded-[9px] bg-[var(--surface-inset)] object-cover" loading="eager" decoding="async" />
                                                          ) : (
                                                              <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-[var(--brand-soft)] text-[14px] text-[var(--brand-600)]">{Array.from(skill.name)[0]}</span>
                                                          )}
                                                          {skill.name}
                                                      </button>
                                                  );
                                              })}
                                        {!skillsLoading && skills.length ? (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (!showConversation && homeTab !== "canvas") changeHomeTab("canvas");
                                                    setSkillPickerSignal((value) => value + 1);
                                                }}
                                                style={{ color: "var(--brand-600)" }}
                                                className="inline-flex h-11 shrink-0 items-center gap-0.5 rounded-xl bg-white/55 px-3.5 text-[13.5px] font-medium text-[var(--brand-600)] shadow-[inset_0_0_0_1px_var(--hairline)] backdrop-blur-xl transition hover:bg-white/70 dark:bg-white/10 dark:hover:bg-white/20"
                                            >
                                                更多 Skill <ChevronRight className="size-4" />
                                            </button>
                                        ) : null}
                                    </div>
                                    <CreateFeatureRow />
                                    {/* 活动与运营轮播（折叠式）：紧跟特色功能，首屏可见 */}
                                    <CreateBannerCarousel />
                                </div>
                                {/* 社区作品区：纯文字 tab + 分类（吸顶）、瀑布流、悬停播视频、滚动自动续页 */}
                                <div className="mx-auto w-full max-w-[1920px] px-2 pb-24 sm:px-8">
                                    <CreateInspirationGallery
                                        onUsePrompt={usePublicPrompt}
                                        onUseImage={usePublicImage}
                                        onUseReferences={async (files) => {
                                            await uploadAttachments(files, "参考内容已带入输入框");
                                        }}
                                    />
                                </div>
                            </div>
                        )}
                    </section>

                    {showConversation ? (
                        <div
                            ref={composerHostRef}
                            data-testid="creative-composer-dock"
                            data-compact={composerCompact ? "true" : "false"}
                            className={cn("relative shrink-0", composerCompact && "pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-transparent")}
                        >
                            {awayFromLatest ? (
                                <Button
                                    type="text"
                                    icon={<ChevronsDown className="size-4" />}
                                    className="!pointer-events-auto !absolute !-top-11 !left-1/2 !z-20 !h-9 !-translate-x-1/2 !rounded-lg !border !border-[#e1e5e9] !bg-white !px-3 !text-sm !font-medium !text-[#596572] !shadow-[0_6px_20px_rgba(32,36,42,0.08)] hover:!bg-[#f4f6f8] hover:!text-[#20242a] dark:!border-[#343a42] dark:!bg-[#1c2025] dark:!text-[#b7c0ca] dark:!shadow-black/25 dark:hover:!bg-[#272c33] dark:hover:!text-white"
                                    onClick={scrollToLatest}
                                >
                                    回到底部
                                </Button>
                            ) : null}
                            {composer}
                        </div>
                    ) : null}
                </div>
                <CreativeAssetsPanel
                    open={assetsOpen}
                    conversationId={agent.conversationId}
                    assets={agent.assets}
                    selectedAssetIds={agent.selectedAssetIds}
                    onToggleAsset={toggleReferencedAsset}
                    onUsePrompt={(value) => {
                        updatePrompt(value);
                        window.requestAnimationFrame(() => inputRef.current?.focus());
                        message.success("已填入提示词");
                    }}
                    onClose={() => setAssetsOpen(false)}
                />
            </div>
            <input
                ref={referenceInputRef}
                type="file"
                multiple
                accept={CREATIVE_UPLOAD_ACCEPT}
                className="hidden"
                onChange={(event) => {
                    const files = Array.from(event.target.files || []);
                    event.target.value = "";
                    if (files.length) void uploadReferenceAttachments(files);
                }}
            />
            <input
                ref={frameInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                    const role = frameUploadRoleRef.current;
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!role || !file) return;
                    void uploadAttachments([file]).then((items) => {
                        const image = items.find((item) => item.type === "image");
                        if (image) selectVideoFrame(role, image.id);
                    });
                }}
            />

            <CreateSidePanel open={historyOpen} title="创作历史" icon={<History className="size-4" />} onClose={() => setHistoryOpen(false)}>
                {historyList}
            </CreateSidePanel>
        </main>
    );
}


type FrameRole = Extract<VideoReferenceRole, "first_frame" | "last_frame">;

const HERO_HEADLINES = ["有什么新的创作灵感？", "今天想拍一部什么样的短剧？", "把一个想法，变成一支视频"] as const;

/** 首屏引导语：每 4 秒淡入淡出换一句，减少动态偏好时只显示第一句 */
function CreateHeroHeadline() {
    const [index, setIndex] = useState(0);
    useEffect(() => {
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
        const timer = window.setInterval(() => setIndex((current) => (current + 1) % HERO_HEADLINES.length), 4000);
        return () => window.clearInterval(timer);
    }, []);
    return (
        <p aria-hidden className="relative h-9 text-[24px] font-medium leading-9 tracking-[-0.01em] text-[var(--ink-1)]/85 sm:h-11 sm:text-[30px] sm:leading-[44px]">
            {HERO_HEADLINES.map((text, i) => (
                <span
                    key={text}
                    className={cn("absolute inset-x-0 whitespace-nowrap transition-[opacity,transform] duration-500", i === index ? "translate-y-0 opacity-100 delay-500" : "-translate-y-1 opacity-0 delay-0")}
                >
                    {text}
                </span>
            ))}
            <span className="invisible">{HERO_HEADLINES[0]}</span>
        </p>
    );
}

function canvasTitleFromPrompt(text: string) {
    const firstLine = text.split(/\n/)[0].trim();
    return firstLine.length > 18 ? `${firstLine.slice(0, 18)}…` : firstLine || "未命名画布";
}

/** 对话页顶部标题：点一下就地改名，回车保存，Esc 取消 */
function CreateConversationTitle({ title, onRename }: { title: string; onRename: (title: string) => Promise<void> }) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(title);
    useEffect(() => {
        if (!editing) setDraft(title);
    }, [editing, title]);
    const commit = async () => {
        const value = draft.trim();
        setEditing(false);
        if (value && value !== title) await onRename(value);
    };
    return (
        <div data-testid="creative-conversation-title" className="pointer-events-none absolute left-1/2 top-3 z-30 flex h-9 max-w-[min(480px,calc(100%-220px))] -translate-x-1/2 items-center">
            {editing ? (
                <input
                    autoFocus
                    value={draft}
                    maxLength={60}
                    aria-label="对话标题"
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => void commit()}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") void commit();
                        if (event.key === "Escape") setEditing(false);
                    }}
                    className="pointer-events-auto h-8 w-80 max-w-full rounded-lg bg-[var(--surface-panel)] px-3 text-center text-[14px] font-medium text-[var(--ink-1)] shadow-[inset_0_0_0_1.5px_var(--ink-3)] outline-none"
                />
            ) : (
                <Tooltip title="点击重命名" placement="bottom">
                    <button type="button" onClick={() => setEditing(true)} className="pointer-events-auto h-8 max-w-full truncate rounded-lg px-3 text-[14px] font-medium text-[var(--ink-1)] transition-colors hover:bg-[var(--surface-soft)]">
                        {title}
                    </button>
                </Tooltip>
            )}
        </div>
    );
}
