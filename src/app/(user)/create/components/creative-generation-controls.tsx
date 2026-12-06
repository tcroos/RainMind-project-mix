"use client";

import { Button, Popover } from "antd";
import { Box, Check, Circle, CircleDot, Clock, Combine, Frame, GalleryHorizontal, Layers, Orbit } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { imageTierMatchesModel, normalizeImageTiers } from "@/lib/image-tier-config";
import { normalizeVideoTiers } from "@/lib/video-tier-config";
import { imageModelFamily } from "@/lib/image-model-family";
import { videoModelFamily } from "@/lib/video-model-family";
import { modelUserNote, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import type { CreativeGenerationMode, CreativeGenerationPreferences } from "@/lib/creative-runtime-contract";
import { cn } from "@/lib/utils";

import { creativeComposerPopoverOverflow, type CreativeComposerPopoverPlacement } from "@/components/creative-composer-popover";
import { creativeComposerToolButtonClass } from "@/components/creative-composer-styles";
import { CreativeGenerationPreferences as GenerationPreferencesControl, generationCountSelectionOptions, generationDurationRange, mediaCapabilityLabel, RatioPreviewGlyph, videoReferenceModeOptions, type MediaCapability } from "@/components/create-generation-preferences";
import { creativeSelectedModelProfile, type CreativeModelCapabilityOption } from "@/lib/creative-model-capabilities";

export const OPEN_MODEL_PICKER_EVENT = "creative:open-model-picker";

/* Lobe Icons 静态图标 CDN（国内用 npmmirror 镜像）；模型标识 -> 图标名 */
const LOBE_ICON_CDN = "https://registry.npmmirror.com/@lobehub/icons-static-svg/1.107.0/files/icons";
const MODEL_ICON_RULES: ReadonlyArray<[RegExp, string]> = [
    [/gpt-image|\bgpt\b|openai|sora|dall-e/i, "openai"],
    [/nano-banana|gemini|imagen|veo|google/i, "gemini"],
    [/claude|anthropic/i, "claude"],
    [/deepseek/i, "deepseek"],
    // Seedance 用字节跳动图标；必须先于 doubao 匹配（id 形如 doubao-seedance-*）
    [/seedance/i, "bytedance"],
    // Seedream = 即梦，字节图片线
    [/seedream|jimeng|即梦/i, "jimeng"],
    [/doubao|bytedance/i, "doubao"],
    [/wan|qwen|tongyi|wanx/i, "qwen"],
    [/minimax|hailuo|海螺/i, "minimax"],
    [/kling|kuaishou|可灵/i, "kling"],
    [/midjourney/i, "midjourney"],
    [/flux/i, "flux"],
    [/stable|diffusion|sdxl/i, "stability"],
    [/ideogram/i, "ideogram"],
    [/runway/i, "runway"],
    [/luma/i, "luma"],
    [/pika/i, "pika"],
    [/nvidia/i, "nvidia"],
    [/huggingface/i, "huggingface"],
    [/replicate/i, "replicate"],
    [/meta|llama/i, "meta"],
    [/mistral/i, "mistral"],
    [/grok|xai/i, "xai"],
];
function lobeIconFor(model: { id: string; name: string; capability?: string }): string {
    const identity = `${model.id} ${model.name}`;
    const hit = MODEL_ICON_RULES.find(([pattern]) => pattern.test(identity));
    return hit ? hit[1] : "";
}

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
    onSelectModel,
    onCapabilityChange,
    onChangeGenerationPreference,
}: {
    models: CreativeModelOption[];
    selectedModels: CreativeModelOption[];
    creationMode: "agent" | CreativeGenerationMode;
    generationPreferences: CreativeGenerationPreferences;
    capabilityProfileOverride?: CreativeModelCapabilityOption["capabilityProfile"];
    placement: CreativeComposerPopoverPlacement;
    onSelectModel: (model: CreativeModelOption) => void;
    onCapabilityChange: (capability: MediaCapability) => void;
    onChangeGenerationPreference: (capability: MediaCapability, patch: Record<string, string | number | boolean>) => void;
}) {
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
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
    const modelSummary = selectedModels[0]?.name || "选择模型";
    const availableImageTiers = useMemo(() => imageTiers.filter((tier) => tier.enabled), [imageTiers]);
    const tierOptions = useMemo(() => availableImageTiers.map((tier) => ({ id: tier.id, label: tier.label })), [availableImageTiers]);
    const activeImageTierId = tierOptions.some((tier) => tier.id === selectedImageTier) ? selectedImageTier : tierOptions[0]?.id;
    const imageTierLabels = useMemo<Record<string, string>>(() => Object.fromEntries(availableImageTiers.map((tier) => [tier.id, tier.label])), [availableImageTiers]);
    /* 视频模型分组：优先用后台逻辑模型的 group / tier，其次按模型家族推断，
     * 保证 tier 为空的模型（如 seedance-2.5、wan3.0）也能落到某个分组，不被过滤掉。 */
    const videoGroupOf = useCallback(
        (model: CreativeModelOption): string => {
            const logical = config.logicalModels.find((item) => item.id.toLowerCase() === model.id.toLowerCase());
            if (logical?.group?.trim()) return logical.group.trim();
            if (model.tier) return model.tier;
            const family = videoModelFamily(model.id || model.name);
            if (!family) return "other";
            if (/seedance/i.test(family.id)) return "stable";
            if (/minimax/i.test(family.id)) return "official";
            if (/wan|kling|hailuo/i.test(family.id)) return "stable";
            return "other";
        },
        [config],
    );
    const videoGroupSummaries = useMemo(() => {
        const base = models.filter((model) => model.capability === "video");
        const groups = new Map<string, number>();
        for (const model of base) {
            const key = videoGroupOf(model);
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
            return base;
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
                onOpenChange={setModelPickerOpen}
                styles={{ container: { padding: 12, borderRadius: 16 } }}
                content={
                    <div className="hide-scrollbar min-w-0 max-h-[calc(100vh-96px)] w-[380px] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain">
                        <div className="mb-2.5 flex flex-wrap gap-1.5">
                            {modelCapabilities.length > 1
                                ? modelCapabilities.map((capability) => (
                                      <button
                                          key={capability}
                                          type="button"
                                          className={cn(
                                              "h-7 rounded-lg px-2.5 text-[11px] font-medium transition",
                                              activeCapability === capability ? "bg-[var(--surface-soft)] text-[var(--ink-1)]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                                              "h-7 rounded-lg px-2.5 text-[11px] font-medium transition",
                                              tier.id === activeImageTierId ? "bg-[var(--surface-soft)] text-[var(--ink-1)]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                                              "h-7 rounded-lg px-2.5 text-[11px] font-medium transition",
                                              tier.id === activeVideoTierId ? "bg-[var(--surface-soft)] text-[var(--ink-1)]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                        <div className="hide-scrollbar max-h-72 space-y-0.5 overflow-y-auto overscroll-contain" role="radiogroup" aria-label="选择生成模型">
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
                                            selected ? "bg-[var(--surface-soft)] text-[var(--ink-1)]" : "text-[var(--ink-2)] hover:bg-[var(--surface-soft)]/60",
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
                                        <span className="grid size-6 shrink-0 place-items-center text-[var(--ink-2)]">
                                            <ModelPlatformIcon model={model} />
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[12px] font-medium">{model.name}</span>
                                            {note ? <span className="mt-0.5 block truncate text-[11px] text-[#9aa3ad] dark:text-[#7f8996]" title={note}>{note}</span> : null}
                                        </span>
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
            <GenerationPreferencesControl
                capability={activeCapability}
                capabilities={preferenceCapabilities}
                preferences={generationPreferences}
                capabilityProfile={capabilityProfile}
                triggerLabel={creationMode === "agent" ? "生成参数" : activeTriggerLabel}
                triggerIcon={creationMode === "agent" ? undefined : <RatioPreviewGlyph value={activeSizeValue} />}
                showCount={creationMode === "agent"}
                hideVideoReference={isVideoMode}
                hideVideoDuration={isVideoMode}
                panelClassName={creationMode === "agent" ? undefined : "!w-[440px]"}
                placement={placement}
                onCapabilityChange={(capability) => {
                    setPreferredCapability(capability);
                    onCapabilityChange(capability);
                }}
                onChange={(patch) => onChangeGenerationPreference(activeCapability, patch as Record<string, string | number | boolean>)}
            />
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
    const icon = lobeIconFor(model);
    if (!icon) return <Orbit className="size-3.5" />;
    // Lobe 静态 SVG 是单色 currentColor 版本不生效（外部 SVG 无法继承 currentColor），
    // 用 CSS mask 方式让图标跟随文字色，自动适配深色模式。
    return (
        <span
            aria-hidden="true"
            className="inline-block size-3.5 shrink-0 bg-current"
            style={{
                maskImage: `url(${LOBE_ICON_CDN}/${icon}.svg)`,
                WebkitMaskImage: `url(${LOBE_ICON_CDN}/${icon}.svg)`,
                maskRepeat: "no-repeat",
                WebkitMaskRepeat: "no-repeat",
                maskPosition: "center",
                WebkitMaskPosition: "center",
                maskSize: "contain",
                WebkitMaskSize: "contain",
            }}
        />
    );
}
