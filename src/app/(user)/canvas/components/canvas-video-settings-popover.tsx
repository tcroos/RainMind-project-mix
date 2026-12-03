"use client";

import { SlidersHorizontal } from "lucide-react";

import { PreferencePanel, generationPreferenceSummary, type CreativeGenerationPreferencePatch } from "@/components/creative-generation-preferences";
import { useCreativeComposerPopoverPlacement, type CreativeComposerPopoverPlacement } from "@/components/creative-composer-popover";
import { canvasThemes } from "@/lib/canvas-theme";
import type { CreativeGenerationPreferences as GenerationPreferences } from "@/lib/creative-runtime-contract";
import { boolConfig } from "@/lib/seedance-video";
import type { AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

import type { CanvasNodeMetadata } from "../types";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";
import { canvasVideoReferenceModeLabel, normalizeCanvasVideoReferenceMode } from "../utils/canvas-video-references";
import { canvasModelCapabilityProfile } from "../utils/canvas-model-capabilities";
import { canvasVideoSizeRatio } from "../utils/canvas-node-config";
import { CanvasVideoReferenceSettings } from "./canvas-video-reference-settings";
import { CanvasSettingsPopoverShell, type CanvasSettingsPopoverPlacement } from "./canvas-settings-popover-shell";

type CanvasVideoSettingsPopoverProps = {
    config: AiConfig;
    metadata?: CanvasNodeMetadata;
    references: CanvasResourceReference[];
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onMetadataChange: (patch: Partial<CanvasNodeMetadata>) => void;
    buttonClassName?: string;
    placement?: CreativeComposerPopoverPlacement;
    externalReference?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export function CanvasVideoSettingsPopover({ config, metadata, references, onConfigChange, onMetadataChange, buttonClassName, placement = "bottomLeft", externalReference = false, open, onOpenChange }: CanvasVideoSettingsPopoverProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const responsivePlacement = useCreativeComposerPopoverPlacement(placement);
    const preferences: GenerationPreferences = {
        mode: "video",
        video: {
            size: canvasVideoSizeRatio(config.size || "auto"),
            quality: config.vquality || "auto",
            seconds: positiveInteger(config.videoSeconds, 5),
            generateAudio: boolConfig(config.videoGenerateAudio, true),
            watermark: boolConfig(config.videoWatermark, false),
            referenceMode: normalizeCanvasVideoReferenceMode(metadata?.videoReferenceMode),
        },
    };
    const summary = canvasVideoPreferenceSummary(preferences);
    const fullSummary = generationPreferenceSummary("video", preferences);
    const referenceLabel = canvasVideoReferenceModeLabel(metadata?.videoReferenceMode);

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
            syncKey={preferences.video?.size}
            buttonAriaLabel={`视频设置：${referenceLabel} · ${fullSummary}`}
        >
            {() => (
                <PreferencePanel
                    capability="video"
                    preferences={preferences}
                    capabilityProfile={canvasModelCapabilityProfile(config)}
                    compact={false}
                    showCount={false}
                    hideVideoReference={externalReference}
                    videoReferenceContent={<CanvasVideoReferenceSettings metadata={metadata} references={references} theme={theme} compact onChange={onMetadataChange} />}
                    onChange={(patch) => applyVideoPreferencePatch(patch, onConfigChange)}
                />
            )}
        </CanvasSettingsPopoverShell>
    );
}

export function canvasVideoPreferenceSummary(preferences: GenerationPreferences) {
    const video = preferences.video;
    const size = !video?.size || video.size === "auto" ? "智能" : canvasVideoSizeRatio(video.size);
    const quality = !video?.quality || video.quality === "auto" ? "智能" : `${video.quality.replace(/p$/i, "")}P`;
    return `${size} · ${quality}`;
}

function applyVideoPreferencePatch(patch: CreativeGenerationPreferencePatch, onChange: (key: keyof AiConfig, value: string) => void) {
    if (patch.size !== undefined) onChange("size", patch.size);
    if (patch.quality !== undefined) onChange("vquality", patch.quality);
    if (patch.seconds !== undefined) onChange("videoSeconds", String(patch.seconds));
    if (patch.generateAudio !== undefined) onChange("videoGenerateAudio", String(patch.generateAudio));
    if (patch.watermark !== undefined) onChange("videoWatermark", String(patch.watermark));
}

function positiveInteger(value: unknown, fallback: number) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
