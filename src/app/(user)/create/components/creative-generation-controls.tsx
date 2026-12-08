"use client";

import { Button, Popover } from "antd";
import { Box, Check, Circle, CircleDot, Clock, Combine, Frame, GalleryHorizontal, Layers, Orbit } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { imageTierMatchesModel, normalizeImageTiers } from "@/lib/image-tier-config";
import { useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import type { CreativeGenerationMode, CreativeGenerationPreferences } from "@/lib/creative-runtime-contract";
import { cn } from "@/lib/utils";

import { creativeComposerPopoverOverflow, type CreativeComposerPopoverPlacement } from "@/components/creative-composer-popover";
import { creativeComposerToolButtonClass } from "@/components/creative-composer-styles";
import { CreativeGenerationPreferences as GenerationPreferencesControl, generationCountSelectionOptions, generationDurationRange, mediaCapabilityLabel, RatioPreviewGlyph, videoReferenceModeOptions, type MediaCapability } from "@/components/create-generation-preferences";
import { creativeSelectedModelProfile, type CreativeModelCapabilityOption } from "@/lib/creative-model-capabilities";

export const OPEN_MODEL_PICKER_EVENT = "creative:open-model-picker";

/* 参考方式图标：按模式给语义化图标（智能参考=组合，首帧=画框，首尾帧=双画框） */
function referenceModeIcon(value: string) {
    if (value === "first_frame") return Frame;
    if (value === "first_last") return GalleryHorizontal;
    return Combine;
}

export type CreativeModelOption = CreativeModelCapabilityOption;

export function CreativeGenerationControls({
    models,
    selectedModels,
    creationMode,
    generationPreferences,
    capabilityProfileOverride,
    placement,
    plannerModels,
    selectedPlannerModelId,
    onSelectPlannerModel,
    onSelectModel,
    onCapabilityChange,
    onChangeGenerationPreference,
}: {
    models: CreativeModelOption[];
    selectedModels: CreativeModelOption[];
    /** Agent 模式的规划（对话）模型候选；仅 Agent 模式使用。文本能力不在 CreativeModelOption 里，所以只约束 id / name。 */
    plannerModels?: ReadonlyArray<{ id: string; name: string }>;
    /** 当前选中的规划模型 id；undefined = 后台默认文本模型。 */
    selectedPlannerModelId?: string;
    onSelectPlannerModel?: (modelId: string | undefined) => void;
    creationMode: "agent" | CreativeGenerationMode;
    generationPreferences: CreativeGenerationPreferences;
    capabilityProfileOverride?: CreativeModelCapabilityOption["capabilityProfile"];
    placement: CreativeComposerPopoverPlacement;
    onSelectModel: (model: CreativeModelOption) => void;
    onCapabilityChange: (capability: MediaCapability) => void;
    onChangeGenerationPreference: (capability: MediaCapability, patch: Record<string, string | number | boolean>) => void;
}) {
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
    const [plannerPickerOpen, setPlannerPickerOpen] = useState(false);
    const [countPickerOpen, setCountPickerOpen] = useState(false);
    const [referencePickerOpen, setReferencePickerOpen] = useState(false);
    const [durationPickerOpen, setDurationPickerOpen] = useState(false);
    const isAdmin = useUserStore((state) => state.user?.role === "admin");
    /* 失败卡片上的「换个模型」会广播这个事件，直接把模型选择器打开 */
    useEffect(() => {
        const open = () => setModelPickerOpen(true);
        window.addEventListener(OPEN_MODEL_PICKER_EVENT, open);
        return () => window.removeEventListener(OPEN_MODEL_PICKER_EVENT, open);
    }, []);
    const [preferredCapability, setPreferredCapability] = useState<MediaCapability>("image");
    const configImageTiers = useConfigStore((state) => state.config.imageTiers);
    const imageTiers = useMemo(() => normalizeImageTiers(configImageTiers), [configImageTiers]);
    const [selectedImageTier, setSelectedImageTier] = useState<string | undefined>(() => {
        if (typeof window === "undefined") return undefined;
        try {
            return window.localStorage.getItem("vozeb-pro:create-image-tier") || undefined;
        } catch {
            return undefined;
        }
    });
    const modelCapabilities = creationMode === "agent" ? (["image", "video", "audio"] as const).filter((capability) => models.some((model) => model.capability === capability)) : [creationMode];
    const activeCapability = creationMode === "agent" ? (modelCapabilities.includes(preferredCapability) ? preferredCapability : selectedModels[0]?.capability || modelCapabilities[0] || "image") : creationMode;
    const preferenceCapabilities = creationMode === "agent" ? (modelCapabilities.length ? modelCapabilities : [activeCapability]) : [creationMode];
    const capabilityProfile = capabilityProfileOverride || creativeSelectedModelProfile(selectedModels, activeCapability);
    /* 数量从参数面板拆出来：单独一个「N 张」下拉，选项 1~4（不含任何限免角标） */
    const selectedCount = activeCapability === "video" ? generationPreferences.video?.count || 1 : generationPreferences.image?.count || 1;
    const countOptions = generationCountSelectionOptions(capabilityProfile?.maxBatchSize, selectedCount);
    /* 图片 / 视频统一：触发按钮显示「比例图标 + 尺寸 · 清晰度」 */
    const isVideoMode = creationMode === "video";
    const activeSizeValue = isVideoMode ? generationPreferences.video?.size || "auto" : generationPreferences.image?.size || "auto";
    const activeSizeLabel = activeSizeValue.includes(":") ? activeSizeValue : activeSizeValue === "auto" ? "智能" : activeSizeValue;
    const activeResolutionLabel = isVideoMode ? generationPreferences.video?.quality || "1080P" : generationPreferences.image?.resolution || "2K";
    const activeTriggerLabel = `${activeSizeLabel} · ${activeResolutionLabel}`;
    const activeCountIndex = Math.max(0, countOptions.findIndex((option) => option.value === selectedCount));
    /* 视频模式：参考方式、时长各自独立成一个工具条按钮 */
    const referenceModeValue = generationPreferences.video?.referenceMode || "reference";
    const referenceModeLabel = videoReferenceModeOptions.find((option) => option.value === referenceModeValue)?.label || "智能参考";
    const ReferenceModeGlyph = referenceModeIcon(referenceModeValue);
    const durationRange = generationDurationRange(capabilityProfile);
    const currentDuration = durationRange.normalize(generationPreferences.video?.seconds || 5);
    const durationIndex = durationRange.values?.length ? Math.max(0, durationRange.values.indexOf(currentDuration)) : currentDuration;
    const modelSummary = selectedModels[0]?.name || (creationMode === "agent" ? "自动选择" : "选择模型");
    const plannerSummary = plannerModels?.find((model) => model.id === selectedPlannerModelId)?.name || "智能默认";
    const availableImageTiers = useMemo(() => imageTiers.filter((tier) => tier.enabled), [imageTiers]);
    const tierOptions = useMemo(() => availableImageTiers.map((tier) => ({ id: tier.id, label: tier.label })), [availableImageTiers]);
    const activeImageTierId = tierOptions.some((tier) => tier.id === selectedImageTier) ? selectedImageTier : tierOptions[0]?.id;
    const imageTierLabels = useMemo<Record<string, string>>(() => Object.fromEntries(availableImageTiers.map((tier) => [tier.id, tier.label])), [availableImageTiers]);
    const visibleModels = useMemo(() => {
        const base = models.filter((model) => model.capability === activeCapability);
        if (activeCapability !== "image" || !activeImageTierId) return base;
        return base.filter((model) => model.tier === activeImageTierId);
    }, [models, activeCapability, activeImageTierId]);

    return (
        <>
            <Popover
                rootClassName="creative-popover"
                trigger="click"
                placement={placement}
                autoAdjustOverflow={creativeComposerPopoverOverflow(placement)}
                arrow={false}
                open={modelPickerOpen}
                onOpenChange={setModelPickerOpen}
                content={
                    <div className="hide-scrollbar max-h-[calc(100vh-96px)] w-[calc(100vw-40px)] max-w-[360px] overflow-y-auto py-1">
                        <div className="flex items-center justify-between gap-3 px-1 pb-3">
                            <div className="min-w-0">
                                <p className="text-[15px] font-semibold text-[var(--ink-1)]">{creationMode === "agent" ? "生成模型" : "选择模型"}</p>
                                {creationMode === "agent" ? <p className="mt-0.5 text-[11px] leading-4 text-[#8b949f] dark:text-[#7f8996]">Agent 仍会先规划再生成；这里选的模型只决定用什么生成。</p> : null}
                            </div>
                        </div>
                        {modelCapabilities.length > 1 ? (
                            <div className={cn("mb-2 grid gap-1 rounded-xl bg-[#eef1f4] p-1 dark:bg-[#252a31]", modelCapabilities.length === 2 ? "grid-cols-2" : "grid-cols-3")}>
                                {modelCapabilities.map((capability) => {
                                    const count = models.filter((model) => model.capability === capability).length;
                                    return (
                                        <button
                                            key={capability}
                                            type="button"
                                            className={cn(
                                                "h-8 rounded-lg text-xs font-medium transition",
                                                activeCapability === capability ? "bg-white text-[#20242a] shadow-sm dark:bg-[#343b44] dark:text-white" : "text-[#7b8591] hover:text-[#20242a] dark:text-[#8f99a5] dark:hover:text-white",
                                            )}
                                            onClick={() => setPreferredCapability(capability)}
                                            aria-pressed={activeCapability === capability}
                                        >
                                            {mediaCapabilityLabel(capability)} · {count}
                                        </button>
                                    );
                                })}
                            </div>
                        ) : null}
                        {activeCapability === "image" && tierOptions.length ? (
                            <div className="mb-2 flex flex-wrap gap-1" role="radiogroup" aria-label="图片档位">
                                {tierOptions.map((tier) => (
                                    <button
                                        key={tier.id}
                                        type="button"
                                        aria-pressed={tier.id === activeImageTierId}
                                        className={cn(
                                            "rounded-lg px-2.5 py-1 text-xs font-medium transition",
                                            tier.id === activeImageTierId
                                                ? "bg-[#eef1f4] text-[#20242a] dark:bg-[#343b44] dark:text-white"
                                                : "text-[#7b8591] hover:bg-[#f2f4f6] dark:text-[#8f99a5] dark:hover:bg-[#292f37]",
                                        )}
                                        onClick={() => {
                                            setSelectedImageTier(tier.id);
                                            try {
                                                window.localStorage.setItem("vozeb-pro:create-image-tier", tier.id);
                                            } catch {
                                                // localStorage can be unavailable in restricted contexts.
                                            }
                                        }}
                                    >
                                        {tier.label}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                        <div className="hide-scrollbar max-h-64 space-y-1 overflow-y-auto overscroll-contain" role="radiogroup" aria-label="选择生成模型">
                            {!visibleModels.length ? (
                                <p className="px-2 py-5 text-center text-xs text-[#8b949f] dark:text-[#7f8996]">
                                    {activeCapability === "image" && activeImageTierId
                                        ? `「${imageTierLabels[activeImageTierId] || activeImageTierId}」暂无可用模型${isAdmin ? "，可在后台 → 逻辑模型把图片模型挂到该档位" : "，换个档位试试"}`
                                        : `当前未配置可用的${mediaCapabilityLabel(activeCapability)}模型`}
                                </p>
                            ) : null}
                            {visibleModels
                                .map((model) => {
                                            const selected = selectedModels[0]?.id === model.id;
                                    return (
                                        <label
                                            key={model.id}
                                            className={cn(
                                                "flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-2 text-left transition focus-within:ring-2 focus-within:ring-[#738899]",
                                                selected ? "bg-[#eef1f4] text-[#20242a] dark:bg-[#292f37] dark:text-white" : "text-[#4d5662] hover:bg-[#f4f6f8] dark:text-[#c2c9d1] dark:hover:bg-[#242930]",
                                            )}
                                            onClick={() => setModelPickerOpen(false)}
                                        >
                                            <input
                                                type="radio"
                                                name="creative-generation-model"
                                                className="sr-only"
                                                checked={selected}
                                                onChange={() => {
                                                    setPreferredCapability(model.capability);
                                                    onSelectModel(model);
                                                }}
                                                aria-label={`${model.name}，${mediaCapabilityLabel(model.capability)}模型`}
                                            />
                                            <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-white text-[#465365] shadow-sm dark:bg-[#343b44] dark:text-[#e6eaf0]">
                                                <ModelPlatformIcon model={model} />
                                            </span>
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-xs font-medium">{model.name}</span>
                                                <span className="mt-0.5 block text-[11px] leading-4 text-[#8b949f] dark:text-[#7f8996]">
                                                    {model.capability === "image" && model.tier && imageTierLabels[model.tier] ? imageTierLabels[model.tier] : mediaCapabilityLabel(model.capability)}模型
                                                </span>
                                            </span>
                                            {selected ? <CircleDot className="mt-1 size-4 shrink-0 text-[#405c6a] dark:text-[#a8c8dc]" /> : <Circle className="mt-1 size-4 shrink-0 text-[#aeb7c0] dark:text-[#66717d]" />}
                                        </label>
                                    );
                                })}
                        </div>
                    </div>
                }
            >
                <Button type="text" className={creativeComposerToolButtonClass(modelPickerOpen)} icon={<Box className="size-4" />} aria-label={`生成模型：${modelSummary}`} aria-haspopup="menu" aria-expanded={modelPickerOpen}>
                    <span className="max-w-[126px] truncate text-[13px] font-medium sm:max-w-[172px]">{modelSummary}</span>
                </Button>
            </Popover>
            {creationMode === "agent" && onSelectPlannerModel ? (
                <Popover
                    rootClassName="creative-popover"
                    trigger="click"
                    placement={placement}
                    autoAdjustOverflow={creativeComposerPopoverOverflow(placement)}
                    arrow={false}
                    open={plannerPickerOpen}
                    onOpenChange={setPlannerPickerOpen}
                    content={
                        <div className="hide-scrollbar max-h-[calc(100vh-96px)] w-[calc(100vw-40px)] max-w-[320px] overflow-y-auto py-1">
                            <div className="px-1 pb-3">
                                <p className="text-[15px] font-semibold text-[var(--ink-1)]">规划模型</p>
                                <p className="mt-0.5 text-[11px] leading-4 text-[#8b949f] dark:text-[#7f8996]">负责理解需求、拆解任务和写提示词的对话模型，与生成模型无关。</p>
                            </div>
                            <div className="hide-scrollbar max-h-64 space-y-1 overflow-y-auto overscroll-contain" role="radiogroup" aria-label="选择规划模型">
                                <button
                                    type="button"
                                    role="radio"
                                    aria-checked={!selectedPlannerModelId}
                                    className={cn(
                                        "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left transition",
                                        !selectedPlannerModelId ? "bg-[#eef1f4] text-[#20242a] dark:bg-[#292f37] dark:text-white" : "text-[#4d5662] hover:bg-[#f4f6f8] dark:text-[#c2c9d1] dark:hover:bg-[#242930]",
                                    )}
                                    onClick={() => {
                                        onSelectPlannerModel(undefined);
                                        setPlannerPickerOpen(false);
                                    }}
                                >
                                    <span className="min-w-0">
                                        <span className="block truncate text-xs font-medium">智能默认</span>
                                        <span className="mt-0.5 block text-[11px] leading-4 text-[#8b949f] dark:text-[#7f8996]">使用后台配置的默认文本模型</span>
                                    </span>
                                    {!selectedPlannerModelId ? <CircleDot className="size-4 shrink-0 text-[#405c6a] dark:text-[#a8c8dc]" /> : <Circle className="size-4 shrink-0 text-[#aeb7c0] dark:text-[#66717d]" />}
                                </button>
                                {!plannerModels?.length ? <p className="px-2 py-4 text-center text-xs text-[#8b949f] dark:text-[#7f8996]">当前未配置可用的文本模型</p> : null}
                                {plannerModels?.map((model) => {
                                    const selected = selectedPlannerModelId === model.id;
                                    return (
                                        <button
                                            key={model.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            className={cn(
                                                "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left transition",
                                                selected ? "bg-[#eef1f4] text-[#20242a] dark:bg-[#292f37] dark:text-white" : "text-[#4d5662] hover:bg-[#f4f6f8] dark:text-[#c2c9d1] dark:hover:bg-[#242930]",
                                            )}
                                            onClick={() => {
                                                onSelectPlannerModel(model.id);
                                                setPlannerPickerOpen(false);
                                            }}
                                        >
                                            <span className="min-w-0">
                                                <span className="block truncate text-xs font-medium">{model.name}</span>
                                                <span className="mt-0.5 block text-[11px] leading-4 text-[#8b949f] dark:text-[#7f8996]">对话模型</span>
                                            </span>
                                            {selected ? <CircleDot className="size-4 shrink-0 text-[#405c6a] dark:text-[#a8c8dc]" /> : <Circle className="size-4 shrink-0 text-[#aeb7c0] dark:text-[#66717d]" />}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    }
                >
                    <Button type="text" className={creativeComposerToolButtonClass(plannerPickerOpen)} icon={<Orbit className="size-4" />} aria-label={`规划模型：${plannerSummary}`} aria-haspopup="menu" aria-expanded={plannerPickerOpen}>
                        <span className="max-w-[126px] truncate text-[13px] font-medium sm:max-w-[172px]">{plannerSummary}</span>
                    </Button>
                </Popover>
            ) : null}
            {isVideoMode ? (
                <Popover
                    rootClassName="creative-popover"
                    trigger="click"
                    placement={placement}
                    autoAdjustOverflow={creativeComposerPopoverOverflow(placement)}
                    arrow={false}
                    open={referencePickerOpen}
                    onOpenChange={setReferencePickerOpen}
                    content={
                        <div className="w-[224px] p-1">
                            {videoReferenceModeOptions.map((option) => {
                                const active = option.value === referenceModeValue;
                                const OptionIcon = referenceModeIcon(option.value);
                                return (
                                    <button
                                        key={option.value}
                                        type="button"
                                        className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-[13px] font-medium text-[var(--ink-1)] transition hover:bg-[var(--surface-soft)]"
                                        onClick={() => {
                                            onChangeGenerationPreference("video", { referenceMode: option.value });
                                            setReferencePickerOpen(false);
                                        }}
                                    >
                                        <span className="inline-flex items-center gap-2">
                                            <OptionIcon className="size-4 text-[var(--ink-2)]" />
                                            {option.label}
                                        </span>
                                        {active ? <Check className="size-4 text-[var(--brand-600)]" /> : null}
                                    </button>
                                );
                            })}
                        </div>
                    }
                >
                    <Button type="text" className={creativeComposerToolButtonClass(referencePickerOpen)} icon={<ReferenceModeGlyph className="size-4" />} aria-haspopup="menu" aria-expanded={referencePickerOpen}>
                        <span className="text-[13px] font-medium">{referenceModeLabel}</span>
                    </Button>
                </Popover>
            ) : null}
            {/* Agent 模式不显示生成参数：画幅 / 画质 / 数量 / 时长由规划模型按需求决定，用户自选会覆盖它的判断。 */}
            {creationMode === "agent" ? null : (
            <GenerationPreferencesControl
                capability={activeCapability}
                capabilities={preferenceCapabilities}
                preferences={generationPreferences}
                capabilityProfile={capabilityProfile}
                triggerLabel={activeTriggerLabel}
                triggerIcon={<RatioPreviewGlyph value={activeSizeValue} />}
                showCount={false}
                hideVideoReference={isVideoMode}
                hideVideoDuration={isVideoMode}
                panelClassName="!w-[440px]"
                placement={placement}
                onCapabilityChange={(capability) => {
                    setPreferredCapability(capability);
                    onCapabilityChange(capability);
                }}
                onChange={(patch) => onChangeGenerationPreference(activeCapability, patch as Record<string, string | number | boolean>)}
            />
            )}
            {creationMode !== "agent" ? (
                <Popover
                    rootClassName="creative-popover"
                    trigger="click"
                    placement={placement}
                    autoAdjustOverflow={creativeComposerPopoverOverflow(placement)}
                    arrow={false}
                    open={countPickerOpen}
                    onOpenChange={setCountPickerOpen}
                    content={
                        <div className="w-[300px] p-1">
                            <p className="px-2 pb-2 text-sm font-semibold text-[var(--ink-1)]">选择生成数量</p>
                            <div
                                className="relative grid rounded-full bg-[var(--surface-soft)] p-0"
                                style={{ gridTemplateColumns: `repeat(${countOptions.length}, minmax(0, 1fr))` }}
                            >
                                <span
                                    aria-hidden
                                    className="pointer-events-none absolute inset-y-[2px] rounded-full bg-white shadow-sm transition-[left] duration-300 ease-[cubic-bezier(.22,.61,.36,1)] dark:bg-white/20"
                                    style={{ left: `calc(${(activeCountIndex / countOptions.length) * 100}% + 2px)`, width: `calc(${100 / countOptions.length}% - 4px)` }}
                                />
                                {countOptions.map((option) => {
                                    const active = option.value === selectedCount;
                                    return (
                                        <button
                                            key={option.value}
                                            type="button"
                                            aria-pressed={active}
                                            className={cn(
                                                "relative z-10 h-10 rounded-full text-[13px] font-medium transition-colors",
                                                active ? "text-[var(--ink-1)]" : "text-[var(--ink-3)] hover:text-[var(--ink-1)]",
                                            )}
                                            onClick={() => onChangeGenerationPreference(activeCapability, { count: option.value })}
                                        >
                                            {option.value}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    }
                >
                    <Button type="text" className={creativeComposerToolButtonClass(countPickerOpen)} icon={<Layers className="size-4" />} aria-haspopup="menu" aria-expanded={countPickerOpen}>
                        <span className="text-[13px] font-medium">{selectedCount} {activeCapability === "video" ? "个" : "张"}</span>
                    </Button>
                </Popover>
            ) : null}
            {isVideoMode ? (
                <Popover
                    rootClassName="creative-popover"
                    trigger="click"
                    placement={placement}
                    autoAdjustOverflow={creativeComposerPopoverOverflow(placement)}
                    arrow={false}
                    open={durationPickerOpen}
                    onOpenChange={setDurationPickerOpen}
                    content={
                        <div className="w-[320px] px-1 py-2">
                            <p className="px-1 pb-3 text-sm font-semibold text-[var(--ink-1)]">选择视频生成时长</p>
                            <div className="flex items-center gap-3 px-1">
                                <div className="min-w-0 flex-1">
                                    <input
                                        type="range"
                                        aria-label="拖动视频时长"
                                        min={durationRange.values?.length ? 0 : durationRange.min}
                                        max={durationRange.values?.length ? durationRange.values.length - 1 : durationRange.max}
                                        step={1}
                                        value={durationIndex}
                                        className="w-full min-w-0 accent-[var(--brand-600)]"
                                        onChange={(event) => {
                                            const index = Number(event.target.value);
                                            const seconds = durationRange.values?.length ? durationRange.values[index] : durationRange.normalize(index);
                                            onChangeGenerationPreference("video", { seconds });
                                        }}
                                    />
                                    <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--ink-3)]">
                                        <span>{durationRange.values?.length ? durationRange.values[0] : durationRange.min}s</span>
                                        <span>{durationRange.values?.length ? durationRange.values[durationRange.values.length - 1] : durationRange.max}s</span>
                                    </div>
                                </div>
                                <div className="inline-flex h-10 items-center gap-1 rounded-xl bg-[var(--surface-inset)] px-3">
                                    <input
                                        type="number"
                                        aria-label="输入视频时长"
                                        min={durationRange.min}
                                        max={durationRange.max}
                                        value={currentDuration}
                                        className="w-10 bg-transparent text-center text-[14px] font-medium text-[var(--ink-1)] outline-none"
                                        onChange={(event) => {
                                            if (!event.target.value) return;
                                            onChangeGenerationPreference("video", { seconds: durationRange.normalize(Number(event.target.value)) });
                                        }}
                                    />
                                    <span className="text-[12px] text-[var(--ink-3)]">s</span>
                                </div>
                            </div>
                        </div>
                    }
                >
                    <Button type="text" className={creativeComposerToolButtonClass(durationPickerOpen)} icon={<Clock className="size-4" />} aria-haspopup="menu" aria-expanded={durationPickerOpen}>
                        <span className="text-[13px] font-medium">{currentDuration}s</span>
                    </Button>
                </Popover>
            ) : null}
        </>
    );
}

function ModelPlatformIcon({ model }: { model: CreativeModelOption }) {
    const identity = `${model.id} ${model.name}`.toLowerCase();
    if (/gemini|veo|imagen/.test(identity))
        return (
            <BrandIcon path="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" />
        );
    if (/seedance|doubao|bytedance/.test(identity))
        return <BrandIcon path="M19.8772 1.4685L24 2.5326v18.9426l-4.1228 1.0563V1.4685zm-13.3481 9.428l4.115 1.0641v8.9786l-4.115 1.0642v-11.107zM0 2.572l4.115 1.0642v16.7354L0 21.428V2.572zm17.4553 5.6205v11.107l-4.1228-1.0642V9.2568l4.1228-1.0642z" />;
    if (/wan|qwen|tongyi/.test(identity))
        return (
            <BrandIcon path="M3.996 4.517h5.291L8.01 6.324 4.153 7.506a1.668 1.668 0 0 0-1.165 1.601v5.786a1.668 1.668 0 0 0 1.165 1.6l3.857 1.183 1.277 1.807H3.996A3.996 3.996 0 0 1 0 15.487V8.513a3.996 3.996 0 0 1 3.996-3.996m16.008 0h-5.291l1.277 1.807 3.857 1.182c.715.227 1.17.889 1.165 1.601v5.786a1.668 1.668 0 0 1-1.165 1.6l-3.857 1.183-1.277 1.807h5.291A3.996 3.996 0 0 0 24 15.487V8.513a3.996 3.996 0 0 0-3.996-3.996m-4.007 8.345H8.002v-1.804h7.995Z" />
        );
    if (/kling|kuaishou/.test(identity))
        return (
            <BrandIcon path="M18.315 12.264c2.33 0 4.218 1.88 4.218 4.2V19.8c0 2.32-1.888 4.2-4.218 4.2h-6.202a4.218 4.218 0 0 1-4.023-2.938l-3.676 1.833a2.04 2.04 0 0 1-2.731-.903 2.015 2.015 0 0 1-.216-.907v-5.94a2.03 2.03 0 0 1 2.035-2.024 2.044 2.044 0 0 1 .919.218l3.673 1.85a4.218 4.218 0 0 1 4.02-2.925zm-.062 2.162h-6.078c-1.153 0-2.09.921-2.108 2.065v3.247c0 1.148.925 2.081 2.073 2.1h6.113c1.153 0 2.09-.922 2.109-2.065v-3.247a2.104 2.104 0 0 0-2.074-2.1zM4.18 15.72a.554.554 0 0 0-.555.542v3.734a.556.556 0 0 0 .798.496l.01-.004 3.463-1.756V17.51l-3.467-1.73a.557.557 0 0 0-.249-.06zM9.28 0a5.667 5.667 0 0 1 4.98 2.965 4.921 4.921 0 0 1 3.36-1.317c2.714 0 4.913 2.177 4.913 4.863 0 2.686-2.2 4.863-4.912 4.863a4.921 4.921 0 0 1-3.996-2.034 5.651 5.651 0 0 1-4.345 2.034c-3.131 0-5.67-2.546-5.67-5.687C3.61 2.546 6.149 0 9.28 0Zm8.34 3.926c-1.441 0-2.61 1.157-2.61 2.585s1.169 2.585 2.61 2.585c1.443 0 2.612-1.157 2.612-2.585s-1.169-2.585-2.611-2.585zM9.28 2.287a3.395 3.395 0 0 0-3.39 3.4c0 1.877 1.518 3.4 3.39 3.4a3.395 3.395 0 0 0 3.39-3.4c0-1.878-1.518-3.4-3.39-3.4z" />
        );
    return <Orbit className="size-3.5" />;
}

function BrandIcon({ path }: { path: string }) {
    return (
        <svg viewBox="0 0 24 24" className="size-3.5 fill-current" aria-hidden="true">
            <path d={path} />
        </svg>
    );
}
