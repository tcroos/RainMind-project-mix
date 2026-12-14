"use client";

import { SlidersHorizontal } from "lucide-react";

import { PreferencePanel, generationPreferenceSummary, type CreativeGenerationPreferencePatch } from "@/components/creative-generation-preferences";
import type { CreativeGenerationPreferences as GenerationPreferences } from "@/lib/creative-runtime-contract";
import type { AiConfig } from "@/stores/use-config-store";
import { useCreativeComposerPopoverPlacement, type CreativeComposerPopoverPlacement } from "@/components/creative-composer-popover";
import { canvasModelCapabilityProfile } from "../utils/canvas-model-capabilities";
import { CanvasSettingsPopoverShell, type CanvasSettingsPopoverPlacement } from "./canvas-settings-popover-shell";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    placement?: CreativeComposerPopoverPlacement;
    fixedSizeLabel?: string;
    open?: boolean;
};

export function CanvasImageSettingsPopover({ config, onConfigChange, onOpenChange, buttonClassName, placement = "bottomLeft", fixedSizeLabel, open }: CanvasImageSettingsPopoverProps) {
    const responsivePlacement = useCreativeComposerPopoverPlacement(placement);
    const preferences: GenerationPreferences = {
        mode: "image",
        image: {
            size: config.size || "auto",
            sizeMode: config.imageSizeMode,
            resolution: config.imageResolution,
            quality: imageQuality(config.quality),
            style: config.imageStyle,
            outputFormat: config.imageOutputFormat,
            background: config.imageBackground,
            moderation: config.imageModeration,
            responseFormat: config.imageResponseFormat,
            count: positiveInteger(config.count),
        },
    };
    const profile = canvasModelCapabilityProfile(config);
    const summary = profile?.imageOptions?.sizeModes?.includes("ratio") && profile.imageOptions.resolutions?.length && !fixedSizeLabel
        ? [compactSizeLabel(config.size || "auto"), (config.imageResolution || profile.imageOptions.resolutions[0]).toUpperCase(), (positiveInteger(config.count) || 1) + " 张"].join(" · ")
        : canvasImagePreferenceSummary(preferences, fixedSizeLabel);
    const fullSummary = fixedSizeLabel ? `${fixedSizeLabel} · ${imageQualityLabel(preferences.image?.quality)} · ${preferences.image?.count || 1}张` : generationPreferenceSummary("image", preferences);

    const shellPlacement = (responsivePlacement as CanvasSettingsPopoverPlacement) || "topLeft";
    return (
        <CanvasSettingsPopoverShell
            label={summary}
            icon={<SlidersHorizontal className="size-4" />}
            buttonClassName={buttonClassName}
            defaultButtonClassName="canvas-composer-settings !h-8 !min-w-0 !max-w-full !flex-none !justify-start !rounded-lg !px-3"
            placement={shellPlacement}
            open={open}
            onOpenChange={onOpenChange}
            syncKey={preferences.image?.size}
            buttonAriaLabel={`图片设置：${fullSummary}`}
        >
            {() => (
                <PreferencePanel
                    capability="image"
                    preferences={preferences}
                    capabilityProfile={profile}
                    fixedSizeLabel={fixedSizeLabel}
                    compact={false}
                    showCount
                    onChange={(patch) => applyImagePreferencePatch(patch, onConfigChange)}
                />
            )}
        </CanvasSettingsPopoverShell>
    );
}

export function canvasImagePreferenceSummary(preferences: GenerationPreferences, fixedSizeLabel?: string) {
    const image = preferences.image;
    if (image?.sizeMode) {
        const size = image.sizeMode === "auto" ? "自动" : image.sizeMode === "custom" ? compactSizeLabel(image.size) : `${image.resolution || "1K"} · ${compactSizeLabel(image.size)}`;
        return `${size} · ${image.quality || "自动"}${(image.count || 1) > 1 ? ` · ${image.count}张` : ""}`;
    }
    const size = fixedSizeLabel || compactSizeLabel(image?.size);
    if (!fixedSizeLabel && /^\d+x\d+$/i.test(image?.size || "")) return size;
    const quality = ({ auto: "智能", high: "高", medium: "中", low: "低" } as Record<string, string>)[image?.quality || "auto"] || image?.quality || "智能";
    const count = image?.count || 1;
    return `${size} · ${quality}${count > 1 ? ` · ${count}张` : ""}`;
}

function applyImagePreferencePatch(patch: CreativeGenerationPreferencePatch, onChange: (key: keyof AiConfig, value: string) => void) {
    if (patch.size !== undefined) onChange("size", patch.size);
    if (patch.sizeMode !== undefined) onChange("imageSizeMode", patch.sizeMode);
    if (patch.resolution !== undefined) onChange("imageResolution", patch.resolution);
    if (patch.quality !== undefined) onChange("quality", patch.quality);
    if (patch.style !== undefined) onChange("imageStyle", patch.style);
    if (patch.outputFormat !== undefined) onChange("imageOutputFormat", patch.outputFormat);
    if (patch.background !== undefined) onChange("imageBackground", patch.background);
    if (patch.moderation !== undefined) onChange("imageModeration", patch.moderation);
    if (patch.responseFormat !== undefined) onChange("imageResponseFormat", patch.responseFormat);
    if (patch.count !== undefined) onChange("count", String(patch.count));
}

function imageQuality(value?: string): NonNullable<GenerationPreferences["image"]>["quality"] {
    return value?.trim() || "auto";
}

function imageQualityLabel(value?: string) {
    return ({ auto: "智能画质", high: "高画质", medium: "中画质", low: "低画质" } as Record<string, string>)[value || "auto"] || value;
}

function positiveInteger(value: unknown) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}

function compactSizeLabel(value?: string) {
    return !value || value === "auto" ? "智能" : value.replace("x", "×");
}
