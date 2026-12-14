"use client";

import { TransferPreview } from "@/components/transfer-preview";
import { ChevronUp, Clapperboard, Download, Layers, Maximize2, PenLine, Sparkles, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import { downloadAgentMedia } from "@/components/agent/agent-media-download";
import { CreativeImageLightbox, type LightboxItem } from "@/components/agent/creative-image-lightbox";
import type { CreativeAsset, CreativeGenerationPreferences, CreativeMessage } from "@/lib/creative-runtime-contract";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { cn } from "@/lib/utils";
import type { CreativeAgentRun } from "@/services/api/creative";

import { creativeWaitingSkeleton, formatCreativeWaitingTime } from "./creative-generation-waiting";
import {
    CREATIVE_GRID_GAP,
    STACK_BACK_CARD_TRANSFORMS,
    STACK_HOVER_SPREAD,
    STACK_MAX_BACK_CARDS,
    STACK_PADDING,
    buildCreativeStackSlots,
    creativeExpandedGrid,
    creativeExpandedGridWidth,
    creativeStackAreaWidth,
    creativeStackBoxSize,
    creativeGenerationStage,
    creativeGenerationStageLabel,
    creativeRoundExpectedCount,
    creativeSinglePendingSize,
    emitCreativeResultAction,
    estimateCreativeProgress,
    type CreativeGenerationStage,
    type CreativeStackSlot,
} from "./creative-result-stack-model";
import styles from "./creative-result-stack.module.css";
import { creativeRunMode } from "./creative-run-presentation";

export type CreativeStackRunningInfo = {
    /** 本轮开始时间（毫秒） */
    startedAt: number;
    /** 预计总耗时（秒），来自同模型历史或默认值 */
    expectedSeconds: number;
    estimateSource: "history" | "default";
    runStatus?: CreativeAgentRun["status"];
    progressText?: string;
};

/* 图堆、网格用同一档预览图，展开/收起时直接命中缓存，不会出现灰块再加载 */
const STACK_IMAGE_WIDTH = 720;
const EXPAND_MS = 420;
const COLLAPSE_MS = 340;
/* 按离图堆中心的远近错开，越远越晚，四周对称地飞出 / 收拢 */
const RING_STAGGER_MS = 36;
const FLIP_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** 收起动画用的「残影」：网格里每一格在收起前的位置（相对 root），收起后从这里收拢到图堆 */
type CollapseGhost = { slot: CreativeStackSlot; left: number; top: number; width: number; height: number };

/**
 * 一轮 ≥2 张：默认折叠成微信式卡片堆（首图完整 + 后面最多 3 张错位露边 + 首图右下角「展开 N」角标），
 * 图堆在「展开后网格所占宽度」的区域里水平居中；点击图堆或角标展开为按比例自适应的网格，
 * 展开时各格从图堆中心向四周对称飞出，收起时反向收拢。生成中时同一组件渲染占位堆。
 */
export function CreativeResultStack({
    slots,
    expanded,
    onExpandedChange,
    running,
    renderActions,
}: {
    slots: CreativeStackSlot[];
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    running?: CreativeStackRunningInfo;
    renderActions?: (activeAsset?: CreativeAsset) => ReactNode;
}) {
    const gridId = useId();
    const now = useNow(Boolean(running));
    const progress = useRunningProgress(running, now);
    const readySlots = useMemo(() => slots.filter((slot): slot is Extract<CreativeStackSlot, { kind: "ready" }> => slot.kind === "ready"), [slots]);
    const pendingCount = slots.filter((slot) => slot.kind === "pending").length;
    const failedCount = slots.filter((slot) => slot.kind === "failed").length;
    const total = slots.length;
    const [previewIndex, setPreviewIndex] = useState<number | null>(null);

    const rootRef = useRef<HTMLDivElement>(null);
    const frontRef = useRef<HTMLButtonElement>(null);
    const collapseRef = useRef<HTMLButtonElement>(null);
    const backRefs = useRef<Array<HTMLDivElement | null>>([]);
    const tileRefs = useRef<Array<HTMLDivElement | null>>([]);
    const ghostRefs = useRef<Array<HTMLDivElement | null>>([]);
    const flip = useRef<{ direction: "expand" | "collapse"; from?: DOMRect; focus: boolean } | null>(null);
    const [ghosts, setGhosts] = useState<CollapseGhost[]>([]);

    const toggle = useCallback(
        (next: boolean, focus = true) => {
            if (next === expanded) return;
            const reduced = prefersReducedMotion();
            if (next) {
                flip.current = { direction: "expand", from: frontRef.current?.getBoundingClientRect(), focus };
                setGhosts([]);
            } else {
                flip.current = { direction: "collapse", focus };
                const rootRect = rootRef.current?.getBoundingClientRect();
                setGhosts(
                    reduced || !rootRect
                        ? []
                        : slots.flatMap((slot, index) => {
                              const rect = tileRefs.current[index]?.getBoundingClientRect();
                              return rect && rect.width ? [{ slot, left: rect.left - rootRect.left, top: rect.top - rootRect.top, width: rect.width, height: rect.height }] : [];
                          }),
                );
            }
            onExpandedChange(next);
        },
        [expanded, onExpandedChange, slots],
    );

    /*
     * 展开：每格都从居中图堆的首图位置出发，按离中心远近错开，向四周对称飞到网格位置。
     * 收起：网格各格的残影从原位置收拢到首图位置并淡出，图堆在残影落定时显现。
     * 系统要求减少动效时直接切换。
     */
    useLayoutEffect(() => {
        const pending = flip.current;
        if (!pending) return;
        flip.current = null;
        if (pending.focus) (pending.direction === "expand" ? collapseRef.current : frontRef.current)?.focus({ preventScroll: true });
        if (prefersReducedMotion()) return;
        if (pending.direction === "expand") {
            const from = pending.from;
            if (!from) return;
            const tiles = tileRefs.current.filter((element): element is HTMLDivElement => Boolean(element));
            const rings = ringOrder(tiles.map((element) => element.getBoundingClientRect()), from);
            tiles.forEach((element, index) => {
                animateFrom(element, from, { duration: EXPAND_MS, delay: rings[index]! * RING_STAGGER_MS, fade: index > 0, lift: index === 0 });
            });
            return;
        }
        const front = frontRef.current;
        const rootRect = rootRef.current?.getBoundingClientRect();
        if (!front || !rootRect) return;
        const to = front.getBoundingClientRect();
        const ghostElements = ghostRefs.current.filter((element): element is HTMLDivElement => Boolean(element));
        const rings = ringOrder(
            ghostElements.map((element) => element.getBoundingClientRect()),
            to,
        );
        const maxRing = Math.max(0, ...rings);
        const animations = ghostElements.map((element, index) => animateTo(element, to, { duration: COLLAPSE_MS, delay: (maxRing - rings[index]!) * RING_STAGGER_MS, fadeOut: index > 0 }));
        const total = COLLAPSE_MS + maxRing * RING_STAGGER_MS;
        const reveal = [{ opacity: 0 }, { opacity: 0, offset: 0.78 }, { opacity: 1 }];
        [front, ...backRefs.current].forEach((element) => element?.animate?.(reveal, { duration: total, easing: "linear" }));
        let cancelled = false;
        void Promise.all(animations.map((animation) => animation?.finished.catch(() => undefined))).then(() => {
            if (!cancelled) setGhosts([]);
        });
        return () => {
            cancelled = true;
        };
    }, [expanded]);

    const openPreview = (slot: CreativeStackSlot) => {
        const index = readySlots.findIndex((item) => item.key === slot.key);
        if (index >= 0) setPreviewIndex(index);
    };

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape" && expanded && previewIndex === null) {
            event.stopPropagation();
            toggle(false);
        }
    };

    const summary = stackSummary({ total, readyCount: readySlots.length, pendingCount, failedCount });
    const front = slots[0];
    if (!front) return null;
    const layoutRatio = front.ratio;
    ghostRefs.current.length = ghosts.length;

    return (
        <div
            data-testid="creative-result-stack"
            data-state={expanded ? "expanded" : "collapsed"}
            data-count={total}
            data-ready-count={readySlots.length}
            data-pending-count={pendingCount}
            data-failed-count={failedCount}
            ref={rootRef}
            className={styles.root}
            onKeyDown={onKeyDown}
        >
            {expanded ? (
                <ExpandedGrid
                    gridId={gridId}
                    slots={slots}
                    layoutRatio={layoutRatio}
                    summary={summary}
                    progress={progress}
                    collapseRef={collapseRef}
                    tileRefs={tileRefs}
                    onCollapse={() => toggle(false)}
                    onPreview={openPreview}
                />
            ) : (
                <CollapsedStack
                    gridId={gridId}
                    slots={slots}
                    areaWidth={creativeStackAreaWidth(layoutRatio, total)}
                    summary={summary}
                    progress={progress}
                    frontRef={frontRef}
                    backRefs={backRefs}
                    onExpand={() => toggle(true)}
                    onPreview={openPreview}
                />
            )}
            {ghosts.length && !expanded ? (
                <div aria-hidden className={styles.ghostLayer} data-testid="creative-stack-ghosts">
                    {ghosts.map((ghost, index) => (
                        <div
                            key={ghost.slot.key}
                            ref={(element) => {
                                ghostRefs.current[index] = element;
                            }}
                            className={styles.ghost}
                            style={{ left: ghost.left, top: ghost.top, width: ghost.width, height: ghost.height, zIndex: ghosts.length - index }}
                        >
                            <SlotContent slot={ghost.slot} progress={progress} decorative />
                        </div>
                    ))}
                </div>
            ) : null}
            {renderActions ? <div className="mt-2">{renderActions(readySlots[0]?.asset)}</div> : null}
            {readySlots.length && previewIndex !== null ? (
                <CreativeImageLightbox
                    items={readySlots.map((slot, index): LightboxItem => ({
                        url: slot.url,
                        previewUrl: imagePreviewUrl(slot.url, STACK_IMAGE_WIDTH),
                        title: slot.asset.title || `生成结果 ${index + 1}`,
                        width: slot.asset.width,
                        height: slot.asset.height,
                        bytes: slot.asset.bytes,
                        model: typeof slot.asset.metadata?.model === "string" ? slot.asset.metadata.model : undefined,
                        createdAt: slot.asset.createdAt,
                        prompt: slot.asset.title,
                        mimeType: slot.asset.mimeType,
                    }))}
                    initialIndex={previewIndex}
                    onClose={() => setPreviewIndex(null)}
                />
            ) : null}
        </div>
    );
}

/**
 * 生图/生视频（gen 模式）生成中：
 * - 1 张：与目标比例一致的大占位卡；
 * - 多张：占位卡片堆 +「N 张生成中」，可展开成网格；已完成的那几张原地替换成图片（淡入）。
 * 每张占位都有流光 + 呼吸动画、阶段（排队中/生成中/即将完成）、已用时间和估算进度（停在 95% 等结果）。
 */
export function CreativeGenerationRunning({
    run,
    message,
    fallbackPreferences,
    outputAssets = [],
    expanded,
    onExpandedChange,
    expectedSeconds,
    estimateSource,
}: {
    run?: CreativeAgentRun;
    message: Pick<CreativeMessage, "content" | "createdAt">;
    fallbackPreferences?: CreativeGenerationPreferences;
    outputAssets?: CreativeAsset[];
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    expectedSeconds: number;
    estimateSource: "history" | "default";
}) {
    const mode = creativeRunMode(run) || fallbackPreferences?.mode;
    const skeleton = creativeWaitingSkeleton(run, mode, fallbackPreferences);
    const fallbackCount = mode === "video" ? fallbackPreferences?.video?.count : fallbackPreferences?.image?.count;
    const count = mode === "image" || mode === "video" ? creativeRoundExpectedCount(run, mode, fallbackCount) : 1;
    const ratioText = run?.tasks.find((task) => task.type === mode)?.ratio || (mode === "video" ? run?.generationPreferences?.video?.size || fallbackPreferences?.video?.size : run?.generationPreferences?.image?.size || fallbackPreferences?.image?.size);
    const running: CreativeStackRunningInfo = { startedAt: run?.createdAt || message.createdAt, expectedSeconds, estimateSource, runStatus: run?.status, progressText: message.content };
    /* 视频结果另有播放器展示，这里只画占位；图片已完成的直接放进槽位 */
    const slots = buildCreativeStackSlots({ assets: mode === "image" ? outputAssets : [], run, fallbackRatio: ratioText, running: true, expectedCount: count });
    if (slots.length <= 1) {
        const finishing = slots[0]?.kind === "ready";
        return <CreativeSinglePendingCard runId={finishing ? undefined : run?.id} ratio={slots[0]?.ratio || skeleton.ratio} running={finishing ? { ...running, progressText: "正在整理结果" } : running} />;
    }
    return (
        <div data-testid="creative-generation-waiting" className="mb-1 w-full min-w-0">
            <CreativeResultStack slots={slots} expanded={expanded} onExpandedChange={onExpandedChange} running={running} />
        </div>
    );
}

/** 单张生成中：与单张结果同量级的占位卡 */
export function CreativeSinglePendingCard({ ratio, running, runId }: { runId?: string; ratio: number; running: CreativeStackRunningInfo }) {
    const now = useNow(true);
    const progress = useRunningProgress(running, now);
    const size = creativeSinglePendingSize(ratio);
    return (
        <div data-testid="creative-generation-waiting" className={styles.root}>
            <div data-testid="creative-single-pending" className={cn(styles.card, "relative")} style={{ position: "relative", width: `min(${size.width}px, 100%)`, aspectRatio: `${size.width} / ${size.height}` }}>
                <TransferPreview taskId={runId}>{progress ? <PendingContent progress={progress} label="本张" /> : null}</TransferPreview>
            </div>
        </div>
    );
}

type RunningProgress = { stage: CreativeGenerationStage; estimate: number; elapsedSeconds: number; estimated: boolean; estimateSource: "history" | "default" } | null;

function CollapsedStack({
    gridId,
    slots,
    areaWidth,
    summary,
    progress,
    frontRef,
    backRefs,
    onExpand,
    onPreview,
}: {
    gridId: string;
    slots: CreativeStackSlot[];
    /** 展开后网格的宽度：图堆在这个宽度里水平居中 */
    areaWidth: number;
    summary: StackSummary;
    progress: RunningProgress;
    frontRef: React.RefObject<HTMLButtonElement | null>;
    backRefs: React.RefObject<Array<HTMLDivElement | null>>;
    onExpand: () => void;
    onPreview: (slot: CreativeStackSlot) => void;
}) {
    const front = slots[0]!;
    const { card, width, height } = creativeStackBoxSize(front.ratio);
    const backs = slots.slice(1, 1 + STACK_MAX_BACK_CARDS);
    /* 用百分比定位，图堆按容器等比缩小（窄屏不溢出），露边留白随之缩放 */
    const insetX = (STACK_PADDING.x / width) * 100;
    const insetY = (STACK_PADDING.y / height) * 100;
    const cardBox: CSSProperties = { left: `${insetX}%`, top: `${insetY}%`, width: `${(card.width / width) * 100}%`, height: `${(card.height / height) * 100}%` };
    backRefs.current.length = backs.length;

    return (
        <div className={styles.collapsedArea} style={{ width: `min(100%, ${Math.max(areaWidth, width)}px)` }} data-testid="creative-result-stack-collapsed" data-area-width={areaWidth}>
            <div
                className={styles.stack}
                data-testid="creative-stack-box"
                style={
                    {
                        width: `min(100%, ${width}px)`,
                        aspectRatio: `${width} / ${height}`,
                        margin: `-${STACK_PADDING.y - 4}px auto`,
                        ["--stack-hover-spread" as string]: STACK_HOVER_SPREAD,
                    } as CSSProperties
                }
            >
                {backs
                    .map((slot, index) => ({ slot, index }))
                    .reverse()
                    .map(({ slot, index }) => {
                        const transform = STACK_BACK_CARD_TRANSFORMS[index]!;
                        return (
                            <div
                                key={slot.key}
                                ref={(element) => {
                                    backRefs.current[index] = element;
                                }}
                                aria-hidden
                                data-testid="creative-stack-back-card"
                                className={cn(styles.card, styles.backCard)}
                                style={{ ...cardBox, zIndex: 1, ["--x" as string]: transform.x, ["--y" as string]: transform.y, ["--r" as string]: transform.rotate, ["--s" as string]: transform.scale } as CSSProperties}
                            >
                                <SlotContent slot={slot} progress={progress} decorative />
                            </div>
                        );
                    })}
                <button
                    ref={frontRef}
                    type="button"
                    data-testid="creative-stack-front"
                    className={cn(styles.card, styles.frontCard)}
                    style={{ ...cardBox, zIndex: 2 }}
                    aria-expanded={false}
                    aria-controls={gridId}
                    aria-label={`${summary.ariaLabel}，点击展开全部`}
                    onClick={onExpand}
                >
                    <SlotContent slot={front} progress={progress} reserveBadge />
                </button>
                <button
                    type="button"
                    data-testid="creative-stack-expand"
                    className={styles.badge}
                    style={{ right: `calc(${insetX}% + 8px)`, bottom: `calc(${insetY}% + 8px)` }}
                    aria-expanded={false}
                    aria-controls={gridId}
                    aria-label={`展开全部 ${summary.total} 张`}
                    onClick={onExpand}
                >
                    <Layers className="size-3.5" aria-hidden />
                    <span>{summary.badgeLabel}</span>
                    {summary.badgeMeta ? <span className={styles.badgeMeta}>{summary.badgeMeta}</span> : null}
                    {summary.failedLabel ? <span className={styles.badgeDanger}>{summary.failedLabel}</span> : null}
                </button>
                {front.kind === "ready" ? (
                    <div className={styles.frontActions} style={{ right: `calc(${insetX}% + 8px)`, top: `calc(${insetY}% + 8px)` }}>
                        <IconButton label="查看大图" onClick={() => onPreview(front)}>
                            <Maximize2 className="size-3.5" />
                        </IconButton>
                        <IconButton label="下载这张" onClick={() => downloadSlot(front)}>
                            <Download className="size-3.5" />
                        </IconButton>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function ExpandedGrid({
    gridId,
    slots,
    layoutRatio,
    summary,
    progress,
    collapseRef,
    tileRefs,
    onCollapse,
    onPreview,
}: {
    gridId: string;
    slots: CreativeStackSlot[];
    layoutRatio: number;
    summary: StackSummary;
    progress: RunningProgress;
    collapseRef: React.RefObject<HTMLButtonElement | null>;
    tileRefs: React.RefObject<Array<HTMLDivElement | null>>;
    onCollapse: () => void;
    onPreview: (slot: CreativeStackSlot) => void;
}) {
    const grid = creativeExpandedGrid(layoutRatio, slots.length);
    const gridWidth = creativeExpandedGridWidth(layoutRatio, slots.length);
    tileRefs.current.length = slots.length;
    return (
        <div data-testid="creative-result-stack-expanded" data-columns={grid.columns} data-orientation={grid.orientation}>
            <div className={styles.expandedHeader}>
                <button ref={collapseRef} type="button" data-testid="creative-stack-collapse" className={styles.collapseButton} aria-expanded aria-controls={gridId} onClick={onCollapse}>
                    <ChevronUp className="size-3.5" aria-hidden />
                    收起
                </button>
                <span aria-live="polite">{summary.headerLabel}</span>
            </div>
            <div id={gridId} role="list" aria-label="本批次生成结果" className={styles.grid} style={{ gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`, width: `min(100%, ${gridWidth}px)`, gap: CREATIVE_GRID_GAP }}>
                {slots.map((slot, index) => (
                    <div
                        key={slot.key}
                        ref={(element) => {
                            tileRefs.current[index] = element;
                        }}
                        role="listitem"
                        data-testid="creative-stack-tile"
                        data-kind={slot.kind}
                        className={styles.tile}
                        style={{ aspectRatio: String(layoutRatio) }}
                    >
                        {slot.kind === "ready" ? (
                            <>
                                <button type="button" className={styles.tileButton} aria-label={`查看大图：第 ${index + 1} 张`} onClick={() => onPreview(slot)}>
                                    <ReadyImage slot={slot} width={STACK_IMAGE_WIDTH} alt={slot.asset.title || `生成结果 ${index + 1}`} />
                                </button>
                                <span className={styles.tileIndex} aria-hidden>
                                    {index + 1}
                                </span>
                                <div className={styles.tileActions}>
                                    <IconButton label="继续修改" onClick={() => emitCreativeResultAction("edit", slot.asset.id)}>
                                        <PenLine className="size-3.5" />
                                    </IconButton>
                                    <IconButton label="做成视频" onClick={() => emitCreativeResultAction("video", slot.asset.id)}>
                                        <Clapperboard className="size-3.5" />
                                    </IconButton>
                                    <IconButton label="下载" onClick={() => downloadSlot(slot)}>
                                        <Download className="size-3.5" />
                                    </IconButton>
                                </div>
                            </>
                        ) : (
                            <SlotContent slot={slot} progress={progress} compact index={index} />
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

function SlotContent({ slot, progress, decorative = false, compact = false, index, reserveBadge = false }: { slot: CreativeStackSlot; progress: RunningProgress; decorative?: boolean; compact?: boolean; index?: number; reserveBadge?: boolean }) {
    if (slot.kind === "ready") return <ReadyImage slot={slot} width={STACK_IMAGE_WIDTH} alt={decorative ? "" : slot.asset.title || "生成结果"} />;
    if (slot.kind === "failed") {
        return (
            <div className={styles.failed} role={decorative ? undefined : "img"} aria-label={decorative ? undefined : `${index !== undefined ? `第 ${index + 1} 张` : "这张"}生成失败`} title={slot.error || "生成失败"} data-testid="creative-stack-failed">
                <span className={styles.failedIcon}>
                    <TriangleAlert className="size-4" aria-hidden />
                </span>
                {decorative ? null : <span>生成失败</span>}
                {!decorative && !compact && slot.error ? <span className={styles.failedHint}>{slot.error}</span> : null}
            </div>
        );
    }
    if (!progress) return <div className={styles.pending} />;
    return <TransferPreview taskId={slot.runId} index={slot.previewIndex}><PendingContent progress={progress} decorative={decorative} compact={compact} reserveBadge={reserveBadge} label={index !== undefined ? `第 ${index + 1} 张` : "本批次"} /></TransferPreview>;
}

function PendingContent({ progress, decorative = false, compact = false, reserveBadge = false, label }: { progress: NonNullable<RunningProgress>; decorative?: boolean; compact?: boolean; reserveBadge?: boolean; label: string }) {
    const percent = Math.round(progress.estimate * 100);
    const stageLabel = creativeGenerationStageLabel(progress.stage);
    const elapsed = formatCreativeWaitingTime(progress.elapsedSeconds);
    const estimateHint = progress.estimateSource === "history" ? "按该模型近期平均耗时估算" : "按常见耗时估算";
    return (
        <div
            className={cn(styles.pending, compact && styles.pendingCompact, reserveBadge && styles.pendingWithBadge)}
            data-testid={decorative ? undefined : "creative-pending-card"}
            data-stage={progress.stage}
            data-estimate={percent}
            {...(decorative
                ? { "aria-hidden": true }
                : { role: "progressbar", "aria-label": `${label}${stageLabel}`, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": percent, "aria-valuetext": `${stageLabel}，估算进度 ${percent}%，已用 ${elapsed}` })}
        >
            <div aria-hidden className={styles.pendingFlow} />
            <div aria-hidden className={styles.pendingShimmer} />
            {decorative ? null : (
                <>
                    {compact ? null : <Sparkles aria-hidden className={styles.pendingIcon} />}
                    <span className={styles.pendingStage}>
                        <span className={styles.pendingDot} data-stage={progress.stage} />
                        {stageLabel}
                    </span>
                    <div className={styles.pendingFooter}>
                        <div className={styles.pendingMeta}>
                            <span data-testid="creative-pending-elapsed">已用 {elapsed}</span>
                            <span title={`${estimateHint}，结果回来前停在 95%`} data-testid="creative-pending-percent">
                                估算 {percent}%
                            </span>
                        </div>
                        <div className={styles.pendingTrack}>
                            <div className={styles.pendingFill} style={{ width: `${percent}%` }} />
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}

/* 本页已加载过的预览图：图堆 ↔ 网格切换、收起残影时重新挂载的 <img> 直接显示，不再「先透明再淡入」 */
const loadedPreviewUrls = new Set<string>();

function ReadyImage({ slot, width, alt }: { slot: Extract<CreativeStackSlot, { kind: "ready" }>; width: number; alt: string }) {
    const src = imagePreviewUrl(slot.url, width);
    const ref = useRef<HTMLImageElement>(null);
    const [loaded, setLoaded] = useState(() => loadedPreviewUrls.has(src));
    const markLoaded = () => {
        loadedPreviewUrls.add(src);
        setLoaded(true);
    };
    useIsomorphicLayoutEffect(() => {
        if (!loaded && ref.current?.complete && ref.current.naturalWidth > 0) markLoaded();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时检查一次缓存
    }, []);
    // eslint-disable-next-line @next/next/no-img-element -- 生成结果来自用户媒体与模型产物，走自家预览接口，不走 next/image 白名单
    return <img ref={ref} src={src} alt={alt} loading={loaded ? "eager" : "lazy"} decoding="async" className={styles.media} data-loaded={loaded} onLoad={markLoaded} onError={() => setLoaded(true)} />;
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            className={styles.iconButton}
            aria-label={label}
            title={label}
            onClick={(event) => {
                event.stopPropagation();
                onClick();
            }}
        >
            {children}
        </button>
    );
}

type StackSummary = { total: number; badgeLabel: string; badgeMeta: string; failedLabel: string; headerLabel: string; ariaLabel: string };

export function stackSummary({ total, readyCount, pendingCount, failedCount }: { total: number; readyCount: number; pendingCount: number; failedCount: number }): StackSummary {
    const failedLabel = failedCount ? `${failedCount} 张失败` : "";
    if (pendingCount) {
        return {
            total,
            /* 角标：「N 张生成中 · k/N」，k 是真实已到达的张数 */
            badgeLabel: `${total} 张生成中`,
            badgeMeta: `${readyCount}/${total}`,
            failedLabel,
            headerLabel: `共 ${total} 张 · ${pendingCount} 张生成中${readyCount ? ` · 已完成 ${readyCount}` : ""}${failedCount ? ` · ${failedCount} 张失败` : ""}`,
            ariaLabel: `${total} 张结果，${pendingCount} 张生成中${readyCount ? `，已完成 ${readyCount} 张` : ""}`,
        };
    }
    return {
        total,
        badgeLabel: `展开 ${total}`,
        badgeMeta: "",
        failedLabel,
        headerLabel: `共 ${total} 张${failedCount ? ` · ${readyCount} 张成功 · ${failedCount} 张失败` : ""}`,
        ariaLabel: `${total} 张结果${failedCount ? `，其中 ${failedCount} 张失败` : ""}`,
    };
}

function useNow(active: boolean) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [active]);
    return now;
}

function useRunningProgress(running: CreativeStackRunningInfo | undefined, now: number): RunningProgress {
    if (!running) return null;
    const elapsedSeconds = Math.max(0, Math.floor((now - running.startedAt) / 1000));
    const estimate = estimateCreativeProgress((now - running.startedAt) / 1000, running.expectedSeconds);
    const stage = creativeGenerationStage({ runStatus: running.runStatus, progressText: running.progressText, estimate });
    /* 排队阶段不让估算进度往前跑，避免「排队中 60%」这种自相矛盾 */
    return { stage, estimate: stage === "queued" ? Math.min(estimate, 0.08) : estimate, elapsedSeconds, estimated: true, estimateSource: running.estimateSource };
}

function downloadSlot(slot: Extract<CreativeStackSlot, { kind: "ready" }>) {
    downloadAgentMedia([{ type: "image", url: slot.url, title: slot.asset.title || "生成图片", mimeType: slot.asset.mimeType }]);
}

function prefersReducedMotion() {
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** 每个矩形离 origin 中心的远近名次（同距离同名次），用来让动画从中心向四周对称错开 */
function ringOrder(rects: DOMRect[], origin: DOMRect) {
    const cx = origin.left + origin.width / 2;
    const cy = origin.top + origin.height / 2;
    const distances = rects.map((rect) => Math.round(Math.hypot(rect.left + rect.width / 2 - cx, rect.top + rect.height / 2 - cy) / 24));
    const unique = [...new Set(distances)].sort((left, right) => left - right);
    return distances.map((distance) => unique.indexOf(distance));
}

function rectTransform(from: DOMRect, to: DOMRect) {
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    return `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`;
}

/** FLIP：元素已在终点，从 from 的位置/大小动画回来 */
function animateFrom(element: HTMLElement, from: DOMRect, { duration, delay, fade, lift }: { duration: number; delay: number; fade: boolean; lift?: boolean }) {
    if (typeof element.animate !== "function") return;
    const to = element.getBoundingClientRect();
    if (!to.width || !to.height) return;
    if (lift) {
        element.style.zIndex = "3";
    }
    const animation = element.animate(
        [
            { transform: rectTransform(from, to), opacity: fade ? 0 : 1 },
            ...(fade ? [{ opacity: 1, offset: 0.35 }] : []),
            { transform: "none", opacity: 1 },
        ],
        { duration, delay, easing: FLIP_EASING, fill: "backwards" },
    );
    if (lift) {
        void animation.finished
            .catch(() => undefined)
            .then(() => {
                element.style.zIndex = "";
            });
    }
}

/** 残影从当前位置收拢到 to（首图位置） */
function animateTo(element: HTMLElement, to: DOMRect, { duration, delay, fadeOut }: { duration: number; delay: number; fadeOut: boolean }) {
    if (typeof element.animate !== "function") return undefined;
    const from = element.getBoundingClientRect();
    if (!from.width || !from.height) return undefined;
    return element.animate(
        [
            { transform: "none", opacity: 1 },
            ...(fadeOut ? [{ opacity: 1, offset: 0.55 }] : []),
            { transform: rectTransform(to, from), opacity: fadeOut ? 0 : 1 },
        ],
        { duration, delay, easing: FLIP_EASING, fill: "both" },
    );
}
