"use client";

import { Button, Popover } from "antd";
import { Box, Check, Circle, CircleDot, Clock, Combine, Frame, GalleryHorizontal, Layers, Orbit } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
type ModelHealthMap = Record<string, { successRate: number; avgLatencyMs: number; hourlyRates: number[] }>;

import { imageTierMatchesModel, normalizeImageTiers } from "@/lib/image-tier-config";
import { normalizeVideoTiers, videoTierMatchesModel } from "@/lib/video-tier-config";
import { imageModelFamily } from "@/lib/image-model-family";
import { videoModelFamily } from "@/lib/video-model-family";
import { modelUserNote, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import type { CreativeGenerationMode, CreativeGenerationPreferences } from "@/lib/creative-runtime-contract";
import { cn } from "@/lib/utils";

import { creativeComposerPopoverOverflow, type CreativeComposerPopoverPlacement } from "@/components/creative-composer-popover";
import { creativeComposerToolButtonClass } from "@/components/creative-composer-styles";
import { CreativeGenerationPreferences as GenerationPreferencesControl, CreativeModeIcon, generationCountSelectionOptions, generationDurationRange, generationResolutionOptions, resolveVideoQualitySelection, mediaCapabilityLabel, RatioPreviewGlyph, videoReferenceModeOptions, type MediaCapability } from "@/components/create-generation-preferences";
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
    const tierStripRef = useRef<HTMLDivElement | null>(null);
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
    const [selectedVideoTier, setSelectedVideoTier] = useState<string | undefined>(() => {
        if (typeof window === "undefined") return undefined;
        try {
            return window.localStorage.getItem("vozeb-pro:create-video-tier") || undefined;
        } catch {
            return undefined;
        }
    });
    const config = useConfigStore((state) => state.config);
    const configImageTiers = config.imageTiers;
    const configVideoTiers = config.videoTiers;
    const imageTiers = useMemo(() => normalizeImageTiers(configImageTiers), [configImageTiers]);
    const videoTiers = useMemo(() => normalizeVideoTiers(configVideoTiers).filter((tier) => tier.enabled), [configVideoTiers]);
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
    const videoOptions = generationResolutionOptions("video", capabilityProfile);
    const videoSelection = resolveVideoQualitySelection(generationPreferences.video?.quality, videoOptions);
    const activeResolutionLabel = isVideoMode
        ? videoOptions.find(option => option.value === videoSelection)?.shortLabel || "智能"
        : (generationPreferences.image?.resolution || capabilityProfile?.imageOptions?.resolutions?.[0] || "智能").toUpperCase();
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
    const [modelHealth, setModelHealth] = useState<ModelHealthMap>({});
    useEffect(() => {
        let active = true;
        fetch("/api/models/health")
            .then((res) => (res.ok ? res.json() : null))
            .then((payload) => {
                if (active && payload?.data?.health) setModelHealth(payload.data.health as ModelHealthMap);
            })
            .catch(() => {});
        return () => {
            active = false;
        };
    }, []);
    const availableImageTiers = useMemo(() => imageTiers.filter((tier) => tier.enabled), [imageTiers]);
    const tierOptions = useMemo(() => availableImageTiers.map((tier) => ({ id: tier.id, label: tier.label })), [availableImageTiers]);
    const activeImageTierId = tierOptions.some((tier) => tier.id === selectedImageTier) ? selectedImageTier : tierOptions[0]?.id;
    const imageTierLabels = useMemo<Record<string, string>>(() => Object.fromEntries(availableImageTiers.map((tier) => [tier.id, tier.label])), [availableImageTiers]);
    /* 视频模型顶部分类：只按「价格档位」（official/stable/value-*）分类，与画布一致；
     * 模型系列(group)不再混进顶部 tab，避免「官方原生」里出现 Seedance 模型的混乱。 */
    const videoGroupOf = useCallback(
        (model: CreativeModelOption): string | null => {
            // 顶部只按「价格档位」分类，与画布一致；模型系列(group)只在档位内部展示，不混进顶部 tab
            const modelTier = model.tier || config.logicalModels.find((item) => item.id.toLowerCase() === model.id.toLowerCase())?.tier;
            if (!modelTier) return null; // tier 未配置的模型不属于任何档位，不显示
            const exact = videoTiers.find((tier) => tier.id === modelTier);
            if (exact) return exact.id;
            for (const tier of videoTiers) {
                if (videoTierMatchesModel(tier, { tier: modelTier })) return tier.id;
            }
            return null;
        },
        [config, videoTiers],
    );
    const videoGroupSummaries = useMemo(() => {
        const base = models.filter((model) => model.capability === "video");
        const groups = new Map<string, number>();
        for (const model of base) {
            const key = videoGroupOf(model);
            if (!key) continue;
            groups.set(key, (groups.get(key) || 0) + 1);
        }
        // 按 videoTiers 的 order 排，未配置的组排最后
        const order = new Map(videoTiers.map((tier, index) => [tier.id, tier.order ?? index * 10]));
        return Array.from(groups.entries())
            .filter(([key]) => key !== "other" || groups.size === 1)
            .sort((a, b) => (order.get(a[0]) ?? 9999) - (order.get(b[0]) ?? 9999))
            .map(([key, count]) => {
                const configured = videoTiers.find((tier) => tier.id === key);
                return { id: key, label: configured?.label || (key === "other" ? "其他模型" : key), count };
            });
    }, [models, videoTiers, videoGroupOf]);
    const videoTierOptions = videoGroupSummaries;
    const activeVideoTierId = videoTierOptions.some((tier) => tier.id === selectedVideoTier) ? selectedVideoTier : videoTierOptions[0]?.id;
    const visibleModels = useMemo(() => {
        const base = models.filter((model) => model.capability === activeCapability);
        if (activeCapability === "image" && activeImageTierId) return base.filter((model) => model.tier === activeImageTierId);
        if (activeCapability === "video") {
            const active = activeVideoTierId || videoGroupSummaries[0]?.id;
            if (active) return base.filter((model) => videoGroupOf(model) === active);
            return base.filter((model) => videoGroupOf(model) !== null);
        }
        return base;
    }, [models, activeCapability, activeImageTierId, activeVideoTierId, videoGroupSummaries, videoGroupOf]);

    return (
        <>
            <Popover
                rootClassName="creative-popover"
                trigger="click"
                placement={placement}
                autoAdjustOverflow={creativeComposerPopoverOverflow(placement)}
                arrow={false}
                open={modelPickerOpen}
                onOpenChange={(open) => {
                    setModelPickerOpen(open);
                    if (open && tierStripRef.current) tierStripRef.current.scrollLeft = 0;
                }}
                styles={{ container: { padding: 12, borderRadius: 16 } }}
                content={
                    <div className="hide-scrollbar min-w-0 max-h-[calc(100vh-96px)] w-[480px] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain">
                        {creationMode === "agent" ? <p className="mb-2 px-1 text-[11px] leading-4 text-[#8b949f] dark:text-[#7f8996]">Agent 仍会先规划再生成；这里选的模型只决定用什么生成。</p> : null}
                        <div ref={tierStripRef} className="hide-scrollbar mb-2.5 flex flex-nowrap gap-2 overflow-x-auto">
                            {modelCapabilities.length === 2 ? (
                                /* 两档能力（图片/视频）：与首页「生成/Agent」一致的胶囊滑块 */
                                <div role="radiogroup" aria-label="生成类型" data-testid="creative-capability-segmented" className="relative inline-grid h-8 shrink-0 grid-cols-2 items-center rounded-full bg-[var(--surface-soft)] p-0">
                                    <span
                                        aria-hidden
                                        className="pointer-events-none absolute inset-y-[2px] w-[calc(50%-4px)] rounded-full bg-white shadow-sm transition-[left] duration-300 ease-[cubic-bezier(.22,.61,.36,1)] dark:bg-[#3b3b3c]"
                                        style={{ left: activeCapability === modelCapabilities[1] ? "calc(50% + 2px)" : "2px" }}
                                    />
                                    {modelCapabilities.map((capability) => {
                                        const selected = activeCapability === capability;
                                        return (
                                            <button
                                                key={capability}
                                                type="button"
                                                role="radio"
                                                aria-checked={selected}
                                                onClick={() => setPreferredCapability(capability)}
                                                className={cn(
                                                    "relative z-10 inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors",
                                                    selected ? "text-[var(--ink-1)]" : "text-[var(--ink-3)] hover:text-[var(--ink-1)]",
                                                )}
                                            >
                                                <CreativeModeIcon mode={capability} />
                                                {mediaCapabilityLabel(capability)}
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : modelCapabilities.length > 1
                                ? modelCapabilities.map((capability) => (
                                      <button
                                          key={capability}
                                          type="button"
                                          className={cn(
                                              "h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition",
                                              activeCapability === capability ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
                                          )}
                                          onClick={() => setPreferredCapability(capability)}
                                          aria-pressed={activeCapability === capability}
                                      >
                                          {mediaCapabilityLabel(capability)}
                                      </button>
                                  ))
                                : null}
                            {activeCapability === "image"
                                ? tierOptions.map((tier) => (
                                      <button
                                          key={tier.id}
                                          type="button"
                                          aria-pressed={tier.id === activeImageTierId}
                                          className={cn(
                                              "h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition",
                                              tier.id === activeImageTierId ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                                  ))
                                : null}
                            {activeCapability === "video"
                                ? videoTierOptions.map((tier) => (
                                      <button
                                          key={tier.id}
                                          type="button"
                                          aria-pressed={tier.id === activeVideoTierId}
                                          className={cn(
                                              "h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition",
                                              tier.id === activeVideoTierId ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
                                          )}
                                          onClick={() => {
                                              setSelectedVideoTier(tier.id);
                                              try {
                                                  window.localStorage.setItem("vozeb-pro:create-video-tier", tier.id);
                                              } catch {
                                                  // localStorage can be unavailable in restricted contexts.
                                              }
                                          }}
                                      >
                                          {tier.label}
                                      </button>
                                  ))
                                : null}
                        </div>
                        <div className="hide-scrollbar max-h-96 space-y-1 overflow-y-auto overscroll-contain" role="radiogroup" aria-label="选择生成模型">
                            {!visibleModels.length ? (
                                <p className="px-2 py-5 text-center text-xs text-[#8b949f] dark:text-[#7f8996]">
                                    {activeCapability === "image" && activeImageTierId
                                        ? `「${imageTierLabels[activeImageTierId] || activeImageTierId}」暂无可用模型${isAdmin ? "，可在后台 → 逻辑模型把图片模型挂到该档位" : "，换个档位试试"}`
                                        : `当前未配置可用的${mediaCapabilityLabel(activeCapability)}模型`}
                                </p>
                            ) : null}
                            {visibleModels.map((model) => {
                                const selected = selectedModels[0]?.id === model.id;
                                const note = modelUserNote(config, model.id).trim();
                                return (
                                    <label
                                        key={model.id}
                                        className={cn(
                                            "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition",
                                            selected ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                                            aria-label={`${model.name}${note ? `，${note}` : ""}`}
                                        />
                                        <span className="grid size-7 shrink-0 place-items-center text-[var(--ink-2)]">
                                            <ModelPlatformIcon model={model} />
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[13px] font-medium">{model.name}</span>
                                            {note ? <span className="mt-0.5 block truncate text-[12px] text-[#9aa3ad] dark:text-[#7f8996]" title={note}>{note}</span> : null}
                                        </span>
                                        <ModelHealthBadge health={modelHealth[model.id.toLowerCase()]} />
                                        {selected ? <Check className="size-3.5 shrink-0 text-[#405c6a] dark:text-[#a8c8dc]" /> : null}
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
                                        !selectedPlannerModelId ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                                                selected ? "bg-[var(--surface-soft)] text-[var(--ink-1)] dark:bg-[#3b3b3c]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
    // 字节系统一用 ByteDance 图标（Seedance / 豆包 / Seedream 即梦 都是字节产品）
    if (/seedance|doubao|seedream|jimeng|即梦|bytedance/.test(identity))
        return <BrandIcon path="M19.8772 1.4685L24 2.5326v18.9426l-4.1228 1.0563V1.4685zm-13.3481 9.428l4.115 1.0641v8.9786l-4.115 1.0642v-11.107zM0 2.572l4.115 1.0642v16.7354L0 21.428V2.572zm17.4553 5.6205v11.107l-4.1228-1.0642V9.2568l4.1228-1.0642z" />;
    // MiniMax / 海螺
    if (/minimax|hailuo|海螺/i.test(identity))
        return <BrandIcon path="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" />;
    // OpenAI / GPT Image / Sora
    if (/gpt-image|openai|\bgpt\b|sora|dall-e/i.test(identity))
        return <BrandIcon path="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />;
    // Google Gemini / Veo / Imagen / Nano Banana
    if (/gemini|veo|imagen|nano-banana|google/i.test(identity))
        return <BrandIcon path="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" />;
    // 阿里 Wan / Qwen / 通义
    if (/wan|qwen|tongyi|wanx/i.test(identity))
        return <BrandIcon path="M3.996 4.517h5.291L8.01 6.324 4.153 7.506a1.668 1.668 0 0 0-1.165 1.601v5.786a1.668 1.668 0 0 0 1.165 1.6l3.857 1.183 1.277 1.807H3.996A3.996 3.996 0 0 1 0 15.487V8.513a3.996 3.996 0 0 1 3.996-3.996m16.008 0h-5.291l1.277 1.807 3.857 1.182c.715.227 1.17.889 1.165 1.601v5.786a1.668 1.668 0 0 1-1.165 1.6l-3.857 1.183-1.277 1.807h5.291A3.996 3.996 0 0 0 24 15.487V8.513a3.996 3.996 0 0 0-3.996-3.996m-4.007 8.345H8.002v-1.804h7.995Z" />;
    // 快手 Kling / 可灵
    if (/kling|kuaishou|可灵/i.test(identity))
        return <BrandIcon path="M18.315 12.264c2.33 0 4.218 1.88 4.218 4.2V19.8c0 2.32-1.888 4.2-4.218 4.2h-6.202a4.218 4.218 0 0 1-4.023-2.938l-3.676 1.833a2.04 2.04 0 0 1-2.731-.903 2.015 2.015 0 0 1-.216-.907v-5.94a2.03 2.03 0 0 1 2.035-2.024 2.044 2.044 0 0 1 .919.218l3.673 1.85a4.218 4.218 0 0 1 4.02-2.925zm-.062 2.162h-6.078c-1.153 0-2.09.921-2.108 2.065v3.247c0 1.148.925 2.081 2.073 2.1h6.113c1.153 0 2.09-.922 2.109-2.065v-3.247a2.104 2.104 0 0 0-2.074-2.1zM4.18 15.72a.554.554 0 0 0-.555.542v3.734a.556.556 0 0 0 .798.496l.01-.004 3.463-1.756V17.51l-3.467-1.73a.557.557 0 0 0-.249-.06zM9.28 0a5.667 5.667 0 0 1 4.98 2.965 4.921 4.921 0 0 1 3.36-1.317c2.714 0 4.913 2.177 4.913 4.863 0 2.686-2.2 4.863-4.912 4.863a4.921 4.921 0 0 1-3.996-2.034 5.651 5.651 0 0 1-4.345 2.034c-3.131 0-5.67-2.546-5.67-5.687C3.61 2.546 6.149 0 9.28 0Zm8.34 3.926c-1.441 0-2.61 1.157-2.61 2.585s1.169 2.585 2.61 2.585c1.443 0 2.612-1.157 2.612-2.585s-1.169-2.585-2.611-2.585zM9.28 2.287a3.395 3.395 0 0 0-3.39 3.4c0 1.877 1.518 3.4 3.39 3.4a3.395 3.395 0 0 0 3.39-3.4c0-1.878-1.518-3.4-3.39-3.4z" />;
    // Midjourney
    if (/midjourney/i.test(identity))
        return <BrandIcon path="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 3.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zm0 3a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" />;
    // Stable Diffusion / Flux
    if (/stable|diffusion|flux|sdxl/i.test(identity))
        return <BrandIcon path="M12 1.5 2.5 6.9v10.2L12 22.5l9.5-5.4V6.9L12 1.5zm0 3.2 6 3.4-6 3.4-6-3.4 6-3.4zm-6.5 6.1 5.5 3.1v6.1l-5.5-3.1v-6.1zm13 0v6.1L13 16.9v-6.1l5.5-3.1z" />;
    // Runway / Pika / Luma / 海螺
    if (/runway|pika|luma|hailuo|海螺/i.test(identity))
        return <BrandIcon path="M4 4h16v4H8v3h9v4H8v5H4V4z" />;
    return <Orbit className="size-3.5" />;
}

function BrandIcon({ path }: { path: string }) {
    return (
        <svg viewBox="0 0 24 24" className="size-3.5 fill-current" aria-hidden="true">
            <path d={path} />
        </svg>
    );
}


/* 模型状态胶囊：状态文字 / 成功率+12根柱子 / 耗时 —— 数据来自 new-api，规则：>=95正常绿 / 85~95拥挤黄 / <85异常红 */
function ModelHealthBadge({ health }: { health?: ModelHealthMap[string] }) {
    if (!health || !health.hourlyRates?.length) return null;
    const rate = health.successRate;
    const label = rate >= 95 ? "正常" : rate >= 85 ? "拥挤" : "异常";
    const barFor = (r: number) => (r >= 95 ? "bg-emerald-500" : r >= 85 ? "bg-amber-500" : "bg-red-500");
    const rateText = `${rate.toFixed(2)}%`;
    const sec = health.avgLatencyMs > 0 ? `${(health.avgLatencyMs / 1000).toFixed(2)}s` : "—";
    return (
        <span
            className="ml-1.5 inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--surface-soft)] px-1.5 py-0.5"
            title={`${label} · 成功率 ${rateText} · 平均耗时 ${sec}`}
        >
            <span className="whitespace-nowrap font-mono text-[12px] leading-none tabular-nums text-[var(--ink-1)]">{label} {rateText}</span>
            <span className="flex h-3 w-12 items-center gap-px" role="img" aria-label="成功率">
                {health.hourlyRates.map((r, i) => (
                    <span key={i} className={`h-3 w-[3px] shrink-0 rounded-[1px] ${barFor(r)}`} aria-hidden="true" />
                ))}
            </span>
            <span className="whitespace-nowrap font-mono text-[12px] leading-none tabular-nums text-[var(--ink-1)]">{sec}</span>
        </span>
    );
}
