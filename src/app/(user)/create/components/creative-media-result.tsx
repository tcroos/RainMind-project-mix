"use client";

import { Clapperboard, Download, FileAudio2, Film, PenLine } from "lucide-react";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { AgentMediaPreview } from "@/components/agent/agent-media-preview";
import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { cn } from "@/lib/utils";

import { creativeAssetLayout } from "./creative-asset-layout";
import { CreativeResultSwitcher, useSelectedCreativeResult } from "./creative-result-switcher";

const ACTIONS_MIN_WIDTH = 352;

export function CreativeMediaResult({ assets, fallbackRatio, renderActions, size = "default" }: { assets: CreativeAsset[]; fallbackRatio?: string; renderActions?: (activeAsset: CreativeAsset) => ReactNode; size?: "default" | "large" }) {
    const results = useMemo(() => assets.filter((asset) => asset.status === "ready" && asset.type !== "text" && assetUrl(asset)), [assets]);
    const { selectedResult: activeAsset, selectedIndex, selectResult } = useSelectedCreativeResult(results);
    const [loadedDimensions, setLoadedDimensions] = useState<Record<string, { width: number; height: number }>>({});
    if (!activeAsset) return null;

    /* 生成模式一次出多张图时，全部平铺展示（与生成中的骨架同布局），不再用「一张主图 + 缩略图切换」 */
    if (size === "large" && results.length > 1 && results.every((asset) => asset.type === "image")) {
        const ratio = parseCreativeRatio(fallbackRatio) || ratioFromDimensions(results[0]);
        const count = Math.min(results.length, 4);
        return (
            <div data-testid="creative-media-result" data-results-count={results.length} className="w-full min-w-0">
                <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}>
                    {results.slice(0, count).map((asset, index) => {
                        const url = assetUrl(asset);
                        if (!url) return null;
                        return (
                            <figure key={asset.id} className="relative overflow-hidden bg-[var(--surface-inset)]" style={{ aspectRatio: ratio }}>
                                <AgentMediaPreview type="image" url={url} title={asset.title || `生成结果 ${index + 1}`} className="size-full" fit="cover" />
                            </figure>
                        );
                    })}
                </div>
                {renderActions ? <div className="mt-2">{renderActions(results[0])}</div> : null}
            </div>
        );
    }

    const sourceDimensions = validDimensions(activeAsset) || loadedDimensions[activeAsset.id] || {};
    const variant = activeAsset.type === "video" ? (size === "large" ? "video-result-large" : "video-result") : size === "large" ? "image-result-large" : "image-result";
    const layout = creativeAssetLayout(sourceDimensions, { variant, ratio: fallbackRatio });
    const mediaWidth = activeAsset.type === "audio" ? `${ACTIONS_MIN_WIDTH}px` : String(layout?.container.width || `${ACTIONS_MIN_WIDTH}px`);
    const url = assetUrl(activeAsset);
    const resultStyle = { "--creative-result-media-width": mediaWidth } as CSSProperties;

    return (
        <div
            data-testid="creative-media-result"
            data-results-count={results.length}
            className={cn("grid w-fit max-w-full grid-cols-[minmax(0,1fr)] items-start", results.length > 1 && "sm:grid-cols-[var(--creative-result-media-width)_auto] sm:gap-x-3")}
            style={resultStyle}
        >
            {activeAsset.type === "audio" ? (
                <figure className="col-start-1 row-start-1 w-[352px] max-w-full rounded-xl border border-[#e7e9ee] bg-white p-4 dark:border-[#303640] dark:bg-[#181b20]">
                    <AgentMediaPreview type="audio" url={url} title={activeAsset.title || "生成音频"} />
                </figure>
            ) : (
                <figure
                    data-testid="creative-primary-result"
                    data-rendered-width={layout?.width}
                    data-rendered-height={layout?.height}
                    style={layout?.container}
                    className="relative col-start-1 row-start-1 max-w-full flex-none overflow-hidden rounded-xl border border-[#e4e7ec] bg-[#f8f9fb] shadow-[0_4px_18px_rgba(15,23,42,0.035)] dark:border-[#303640] dark:bg-[#15181c] dark:shadow-black/15"
                >
                    <AgentMediaPreview
                        type={activeAsset.type}
                        url={url}
                        title={activeAsset.title || (activeAsset.type === "video" ? "生成视频" : "生成图片")}
                        className="size-full"
                        fit="contain"
                        onDimensions={(width, height) => {
                            if (width <= 0 || height <= 0 || validDimensions(activeAsset)) return;
                            setLoadedDimensions((current) => (current[activeAsset.id]?.width === width && current[activeAsset.id]?.height === height ? current : { ...current, [activeAsset.id]: { width, height } }));
                        }}
                    />
                    {/* 悬停直接给常用下一步：引用继续改、做成视频、下载；由创作页监听事件执行 */}
                    {activeAsset.type === "image" ? (
                        <div data-testid="creative-result-hover-actions" className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center gap-1.5 bg-gradient-to-t from-black/55 to-transparent p-3 pt-10 opacity-0 transition-opacity duration-200 [figure:hover_&]:pointer-events-auto [figure:hover_&]:opacity-100">
                            <ResultHoverButton icon={<PenLine className="size-3.5" />} label="继续修改" onClick={() => emitResultAction("edit", activeAsset.id)} />
                            <ResultHoverButton icon={<Clapperboard className="size-3.5" />} label="做成视频" onClick={() => emitResultAction("video", activeAsset.id)} />
                            <a href={url} download target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-full bg-white/90 px-3 text-[12px] font-medium text-[#18181b] backdrop-blur-sm transition hover:bg-white">
                                <Download className="size-3.5" /> 下载
                            </a>
                        </div>
                    ) : null}
                </figure>
            )}

            {renderActions ? <div className="col-start-1 row-start-2">{renderActions(activeAsset)}</div> : null}

            <CreativeResultSwitcher
                results={results}
                selectedIndex={selectedIndex}
                width={mediaWidth}
                height={layout?.height || 240}
                className="col-start-1 row-start-3 sm:col-start-2 sm:row-start-1"
                renderThumbnail={(asset, index) => {
                    const previewUrl = assetUrl(asset);
                    if (asset.type === "image") return <img src={imagePreviewUrl(previewUrl, 240)} alt={asset.title || `生成结果 ${index + 1}`} loading="lazy" className="size-full object-cover" />;
                    if (asset.type === "video") {
                        const coverUrl = typeof asset.metadata.coverUrl === "string" ? asset.metadata.coverUrl.trim() : "";
                        return coverUrl ? (
                            <img src={imagePreviewUrl(coverUrl, 240)} alt={asset.title || `生成视频 ${index + 1}`} loading="lazy" className="size-full object-cover" />
                        ) : (
                            <span className="grid size-full place-items-center text-[#667085] dark:text-[#a4adb8]" aria-label={asset.title || `生成视频 ${index + 1}`}>
                                <Film className="size-5" />
                            </span>
                        );
                    }
                    return <span className="grid size-full place-items-center text-[#667085] dark:text-[#a4adb8]">{asset.type === "audio" ? <FileAudio2 className="size-5" /> : <Film className="size-5" />}</span>;
                }}
                onSelect={selectResult}
            />
        </div>
    );
}

function validDimensions(asset: Pick<CreativeAsset, "width" | "height">) {
    const width = Number(asset.width);
    const height = Number(asset.height);
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : undefined;
}

function parseCreativeRatio(value: string | undefined) {
    const match = /^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)$/i.exec(value || "");
    return match ? Number(match[1]) / Number(match[2]) : undefined;
}

function ratioFromDimensions(asset: Pick<CreativeAsset, "width" | "height">) {
    const dims = validDimensions(asset);
    return dims ? dims.width / dims.height : 1;
}

function assetUrl(asset: CreativeAsset) {
    return asset.serverUrl || asset.remoteUrl || "";
}


export const CREATIVE_RESULT_ACTION_EVENT = "creative:result-action";
export type CreativeResultAction = "edit" | "video";

function emitResultAction(action: CreativeResultAction, assetId: string) {
    window.dispatchEvent(new CustomEvent(CREATIVE_RESULT_ACTION_EVENT, { detail: { action, assetId } }));
}

function ResultHoverButton({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick} className="inline-flex h-8 items-center gap-1 rounded-full bg-white/90 px-3 text-[12px] font-medium text-[#18181b] backdrop-blur-sm transition hover:bg-white">
            {icon}
            {label}
        </button>
    );
}
