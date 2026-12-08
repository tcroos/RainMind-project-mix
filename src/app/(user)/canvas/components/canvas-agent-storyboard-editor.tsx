"use client";

import { useRef, type CSSProperties } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";

import type { canvasThemes } from "@/lib/canvas-theme";
import { useAutoGrowTextarea } from "./canvas-agent-input";
import type { CanvasAgentStoryboardShot } from "./canvas-agent-process";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];
const BRAND = "#e2671f";
export const STORYBOARD_MAX_SHOTS = 12;
export const STORYBOARD_SHOT_SECONDS = { min: 1, max: 15 } as const;

/** 合计时长与预计积分：每镜按时长单独估价后相加；任何一镜估不出来时积分为 undefined（显示「按实际报价」）。 */
export function storyboardTotals(shots: readonly CanvasAgentStoryboardShot[], estimateShotPoints?: (seconds: number) => number | undefined) {
    const seconds = shots.reduce((sum, shot) => sum + (Number.isFinite(shot.seconds) ? shot.seconds : 0), 0);
    if (!estimateShotPoints) return { seconds, points: undefined };
    let points = 0;
    for (const shot of shots) {
        const value = estimateShotPoints(shot.seconds);
        if (value === undefined || !Number.isFinite(value)) return { seconds, points: undefined };
        points += value;
    }
    return { seconds, points: Number(points.toFixed(2)) };
}

export function clampShotSeconds(value: number) {
    if (!Number.isFinite(value)) return 5;
    return Math.min(STORYBOARD_SHOT_SECONDS.max, Math.max(STORYBOARD_SHOT_SECONDS.min, Math.round(value)));
}

export function updateStoryboardShot(shots: readonly CanvasAgentStoryboardShot[], index: number, patch: Partial<CanvasAgentStoryboardShot>) {
    return shots.map((shot, current) => (current === index ? { ...shot, ...patch, ...(patch.seconds !== undefined ? { seconds: clampShotSeconds(patch.seconds) } : {}) } : shot));
}

export function removeStoryboardShot(shots: readonly CanvasAgentStoryboardShot[], index: number) {
    return shots.length <= 1 ? [...shots] : shots.filter((_, current) => current !== index);
}

/** 在 index 之后插入一镜（默认沿用上一镜的景别与时长）；已到上限时不变。 */
export function addStoryboardShot(shots: readonly CanvasAgentStoryboardShot[], index = shots.length - 1) {
    if (shots.length >= STORYBOARD_MAX_SHOTS) return [...shots];
    const base = shots[index];
    const shot: CanvasAgentStoryboardShot = { title: `新镜头`, content: "", seconds: base?.seconds || 5, ...(base?.shotSize ? { shotSize: base.shotSize } : {}) };
    return [...shots.slice(0, index + 1), shot, ...shots.slice(index + 1)];
}

/**
 * 可编辑分镜表：每镜可改标题 / 画面 / 景别 / 运镜 / 台词 / 时长，可删除、在任意镜后插入；底部实时显示镜数、总时长和预计积分。
 */
export function CanvasAgentStoryboardEditor({
    shots,
    theme,
    disabled,
    estimateShotPoints,
    onChange,
}: {
    shots: CanvasAgentStoryboardShot[];
    theme: Theme;
    disabled?: boolean;
    estimateShotPoints?: (seconds: number) => number | undefined;
    onChange: (shots: CanvasAgentStoryboardShot[]) => void;
}) {
    const totals = storyboardTotals(shots, estimateShotPoints);
    const fieldStyle = { borderColor: theme.node.stroke, color: theme.node.text };
    const field = "canvas-agent-inline-input min-w-0 rounded-md border bg-transparent px-2 py-0.5 text-[12px] outline-none disabled:opacity-60";
    return (
        <div data-canvas-agent-storyboard className="mt-2 min-w-0">
            <ol className="flex flex-col gap-2">
                {shots.map((shot, index) => (
                    <li key={index} data-canvas-agent-storyboard-shot={index + 1} className="min-w-0 rounded-lg border px-2.5 py-2" style={{ borderColor: theme.node.stroke, background: theme.toolbar.panel }}>
                        <div className="flex min-w-0 items-center gap-1.5">
                            <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded px-1 text-[11px] font-semibold tabular-nums text-white" style={{ background: BRAND }}>
                                {index + 1}
                            </span>
                            <input aria-label={`镜头 ${index + 1} 标题`} disabled={disabled} value={shot.title} maxLength={40} className={`${field} flex-1 font-medium`} style={fieldStyle} onChange={(event) => onChange(updateStoryboardShot(shots, index, { title: event.target.value }))} />
                            <div className="flex shrink-0 items-center rounded-md border" style={{ borderColor: theme.node.stroke }}>
                                <button type="button" disabled={disabled || shot.seconds <= STORYBOARD_SHOT_SECONDS.min} aria-label="缩短 1 秒" className="grid size-6 place-items-center disabled:opacity-30" style={{ color: theme.node.muted }} onClick={() => onChange(updateStoryboardShot(shots, index, { seconds: shot.seconds - 1 }))}>
                                    <Minus className="size-3" />
                                </button>
                                <input
                                    aria-label={`镜头 ${index + 1} 时长（秒）`}
                                    data-canvas-agent-storyboard-seconds={index + 1}
                                    disabled={disabled}
                                    inputMode="numeric"
                                    value={String(shot.seconds)}
                                    className="w-7 bg-transparent text-center text-[12px] tabular-nums outline-none"
                                    style={{ color: theme.node.text }}
                                    onChange={(event) => {
                                        const value = Number(event.target.value.replace(/[^\d]/gu, ""));
                                        if (value) onChange(updateStoryboardShot(shots, index, { seconds: value }));
                                    }}
                                />
                                <span className="pr-1 text-[11px]" style={{ color: theme.node.muted }}>
                                    秒
                                </span>
                                <button type="button" disabled={disabled || shot.seconds >= STORYBOARD_SHOT_SECONDS.max} aria-label="延长 1 秒" className="grid size-6 place-items-center disabled:opacity-30" style={{ color: theme.node.muted }} onClick={() => onChange(updateStoryboardShot(shots, index, { seconds: shot.seconds + 1 }))}>
                                    <Plus className="size-3" />
                                </button>
                            </div>
                            <button type="button" disabled={disabled || shots.length <= 1} aria-label={`删除镜头 ${index + 1}`} data-canvas-agent-storyboard-remove={index + 1} className="grid size-6 shrink-0 place-items-center rounded-md transition hover:bg-black/5 hover:text-[#dc2626] disabled:opacity-30 dark:hover:bg-white/10" style={{ color: theme.node.muted }} onClick={() => onChange(removeStoryboardShot(shots, index))}>
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                        <StoryboardContentField label={`镜头 ${index + 1} 画面`} disabled={disabled} value={shot.content} className={`${field} mt-1.5 block w-full resize-none leading-[18px]`} style={fieldStyle} onChange={(content) => onChange(updateStoryboardShot(shots, index, { content }))} />
                        <div className="mt-1.5 grid grid-cols-[minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.4fr)] gap-1.5">
                            <input aria-label={`镜头 ${index + 1} 景别`} disabled={disabled} value={shot.shotSize || ""} maxLength={20} placeholder="景别" className={field} style={fieldStyle} onChange={(event) => onChange(updateStoryboardShot(shots, index, { shotSize: event.target.value }))} />
                            <input aria-label={`镜头 ${index + 1} 运镜`} disabled={disabled} value={shot.camera || ""} maxLength={40} placeholder="运镜" className={field} style={fieldStyle} onChange={(event) => onChange(updateStoryboardShot(shots, index, { camera: event.target.value }))} />
                            <input aria-label={`镜头 ${index + 1} 台词`} disabled={disabled} value={shot.dialogue || ""} maxLength={200} placeholder="台词 / 旁白" className={field} style={fieldStyle} onChange={(event) => onChange(updateStoryboardShot(shots, index, { dialogue: event.target.value }))} />
                        </div>
                    </li>
                ))}
            </ol>
            <div className="mt-2 flex min-w-0 items-center gap-2 text-[12px]">
                <button
                    type="button"
                    disabled={disabled || shots.length >= STORYBOARD_MAX_SHOTS}
                    data-canvas-agent-storyboard-add
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 transition hover:opacity-80 disabled:opacity-40"
                    style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                    onClick={() => onChange(addStoryboardShot(shots))}
                >
                    <Plus className="size-3" aria-hidden="true" />
                    添加镜头
                </button>
                <span data-canvas-agent-storyboard-total className="min-w-0 flex-1 truncate text-right tabular-nums" style={{ color: theme.node.muted }}>
                    共 {shots.length} 镜 · 合计 <b style={{ color: theme.node.text }}>{totals.seconds}</b> 秒{totals.points !== undefined ? ` · 预计约 ${totals.points} 积分` : ""}
                </span>
            </div>
        </div>
    );
}

/** 画面内容：随内容增长（两行起，最多约六行后滚动）。 */
function StoryboardContentField({ label, value, disabled, className, style, onChange }: { label: string; value: string; disabled?: boolean; className: string; style: CSSProperties; onChange: (value: string) => void }) {
    const ref = useRef<HTMLTextAreaElement>(null);
    useAutoGrowTextarea(ref, value, 40, 112);
    return <textarea ref={ref} aria-label={label} disabled={disabled} value={value} rows={2} maxLength={400} placeholder="画面内容" className={className} style={style} onChange={(event) => onChange(event.target.value)} />;
}

