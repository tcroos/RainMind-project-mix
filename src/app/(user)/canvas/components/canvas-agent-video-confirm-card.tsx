"use client";

import { useMemo } from "react";
import { Coins, Film, LoaderCircle } from "lucide-react";

import type { canvasThemes } from "@/lib/canvas-theme";
import type { CreativeAgentModelOption } from "@/components/agent/creative-agent-controls";
import type { CreativeAgentRun } from "@/services/api/creative";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];
type RunTask = CreativeAgentRun["tasks"][number];
export type CanvasAgentVideoRequote = { taskId: string; model?: string; seconds?: number; ratio?: string; quality?: string };

const DEFAULT_SECONDS = [4, 5, 6, 8, 10, 12, 15];
const DEFAULT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const DEFAULT_RESOLUTIONS = ["480p", "720p", "1080p"];

/** 某个视频模型可选的时长 / 画幅 / 清晰度；模型没有声明时给常用默认值，并把当前值并进去（保证当前值可选）。 */
export function canvasAgentVideoOptions(model: CreativeAgentModelOption | undefined, task: Pick<RunTask, "seconds" | "ratio" | "quality">) {
    const profile = model?.capabilityProfile;
    const min = profile?.minDurationSeconds;
    const max = profile?.maxDurationSeconds;
    let seconds = profile?.durationSeconds?.length ? [...profile.durationSeconds] : DEFAULT_SECONDS.filter((value) => (min === undefined || value >= min) && (max === undefined || value <= max));
    if (!seconds.length && min !== undefined) seconds = [min];
    const ratios = profile?.aspectRatios?.length ? [...profile.aspectRatios] : DEFAULT_RATIOS;
    const resolutions = profile?.resolutions?.length ? [...profile.resolutions] : DEFAULT_RESOLUTIONS;
    const withCurrent = <T,>(list: T[], value: T | undefined) => (value !== undefined && value !== null && value !== "" && !list.includes(value) ? [value, ...list] : list);
    return {
        seconds: Array.from(new Set(withCurrent(seconds, task.seconds))).sort((left, right) => left - right),
        ratios: withCurrent(ratios.filter((value) => value !== "auto"), task.ratio),
        resolutions: withCurrent(resolutions.filter((value) => value !== "auto"), task.quality),
    };
}

/**
 * 视频确认卡：每个待生成的视频任务可改模型 / 时长 / 画幅 / 清晰度（改动即重新报价），显示每项与合计积分；
 * 确认后 run 自动继续执行，取消则结束本次任务。图片 / 文本任务不在这里确认。
 */
export function CanvasAgentVideoConfirmCard({
    run,
    models,
    theme,
    taskPoints,
    previousTotalPoints,
    requotingTaskId,
    confirming,
    cancelling,
    error,
    onRequote,
    onConfirm,
    onCancel,
}: {
    run: CreativeAgentRun;
    models: CreativeAgentModelOption[];
    theme: Theme;
    taskPoints?: Record<string, number | undefined>;
    previousTotalPoints?: number;
    requotingTaskId?: string;
    confirming?: boolean;
    cancelling?: boolean;
    error?: string;
    onRequote: (patch: CanvasAgentVideoRequote) => void;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const videoModels = useMemo(() => models.filter((model) => model.capability === "video"), [models]);
    const quotes = run.videoQuotes || [];
    const videoTasks = run.tasks.filter((task) => task.type === "video" && quotes.some((quote) => quote.taskId === task.id));
    const otherTasks = run.tasks.filter((task) => !videoTasks.includes(task));
    const videoTotal = run.videoQuoteTotalPoints || 0;
    const otherTotal = otherTasks.reduce((sum, task) => sum + (taskPoints?.[task.id] || 0), 0);
    const total = Number((videoTotal + otherTotal).toFixed(2));
    /* 本次预算：已花的规划积分 + 本卡合计超出预算时提示（报价改了会跟着重算） */
    const budgetLimit = run.budget?.limitPoints;
    const estimatedWithPlanning = Number((total + (run.usage?.textPoints || 0)).toFixed(2));
    const overBudget = Boolean(budgetLimit && estimatedWithPlanning > budgetLimit);
    const changed = previousTotalPoints !== undefined && Math.abs(previousTotalPoints - videoTotal) > 0.001;
    const busy = Boolean(confirming || cancelling || requotingTaskId);
    const selectStyle = { borderColor: theme.node.stroke, background: theme.toolbar.panel, color: theme.node.text };
    return (
        <section data-agent-video-confirm className="min-w-0 rounded-xl border px-3 py-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }} aria-label="确认视频生成参数">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                <Film className="size-4" style={{ color: "#e2671f" }} aria-hidden="true" />
                确认视频参数
                <span className="ml-auto text-[11.5px] font-normal" style={{ color: theme.node.muted }}>
                    视频会消耗较多积分，确认后开始生成
                </span>
            </div>
            <div className="mt-2.5 flex flex-col gap-2.5">
                {videoTasks.map((task) => {
                    const model = videoModels.find((item) => item.id === task.model);
                    const options = canvasAgentVideoOptions(model, task);
                    const taskQuotes = quotes.filter((quote) => quote.taskId === task.id);
                    const points = taskQuotes.reduce((sum, quote) => sum + quote.points, 0);
                    const requoting = requotingTaskId === task.id;
                    const modelChoices = videoModels.some((item) => item.id === task.model) || !task.model ? videoModels : [{ id: task.model, name: task.model, capability: "video" as const }, ...videoModels];
                    return (
                        <div key={task.id} data-agent-video-confirm-task={task.id} className="rounded-lg border px-2.5 py-2" style={{ borderColor: theme.node.stroke }}>
                            <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
                                <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
                                {taskQuotes.length > 1 ? <span style={{ color: theme.node.muted }}>×{taskQuotes.length}</span> : null}
                                <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" style={{ color: theme.node.muted }}>
                                    {requoting ? <LoaderCircle className="size-3.5 animate-spin" aria-label="重新报价中" /> : <Coins className="size-3.5" aria-hidden="true" />}
                                    {Number(points.toFixed(2))}
                                </span>
                            </div>
                            <div className="mt-2 grid grid-cols-2 gap-1.5 text-[12px]">
                                <label className="col-span-2 flex min-w-0 items-center gap-1.5">
                                    <span className="w-9 shrink-0" style={{ color: theme.node.muted }}>
                                        模型
                                    </span>
                                    <select aria-label="视频模型" className="h-7 min-w-0 flex-1 rounded-md border px-1.5 outline-none" style={selectStyle} disabled={busy || modelChoices.length < 2} value={task.model || ""} onChange={(event) => onRequote({ taskId: task.id, model: event.target.value })}>
                                        {modelChoices.map((item) => (
                                            <option key={item.id} value={item.id}>
                                                {item.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <ParamSelect label="时长" ariaLabel="视频时长" value={task.seconds ? String(task.seconds) : ""} options={options.seconds.map((value) => ({ value: String(value), label: `${value} 秒` }))} disabled={busy} style={selectStyle} muted={theme.node.muted} onChange={(value) => onRequote({ taskId: task.id, seconds: Number(value) })} />
                                <ParamSelect label="画幅" ariaLabel="画幅比例" value={task.ratio || ""} options={options.ratios.map((value) => ({ value, label: value }))} disabled={busy} style={selectStyle} muted={theme.node.muted} onChange={(value) => onRequote({ taskId: task.id, ratio: value })} />
                                <ParamSelect label="清晰度" ariaLabel="清晰度" value={task.quality || ""} options={options.resolutions.map((value) => ({ value, label: value.toUpperCase() }))} disabled={busy} style={selectStyle} muted={theme.node.muted} onChange={(value) => onRequote({ taskId: task.id, quality: value })} />
                            </div>
                        </div>
                    );
                })}
                {otherTasks.length ? (
                    <div className="text-[12px]" style={{ color: theme.node.muted }}>
                        另有 {otherTasks.length} 项图片 / 文本任务将自动执行{otherTotal ? `（约 ${Number(otherTotal.toFixed(2))} 积分）` : ""}
                    </div>
                ) : null}
            </div>
            <div className="mt-3 flex items-center gap-2">
                <div className="min-w-0 flex-1 text-[12.5px]">
                    合计{" "}
                    {changed ? (
                        <span className="mr-1 line-through" style={{ color: theme.node.muted }}>
                            {previousTotalPoints}
                        </span>
                    ) : null}
                    <span className="font-semibold tabular-nums">{total}</span> 积分
                </div>
                <button type="button" className="h-8 rounded-lg px-3 text-[12.5px] transition hover:opacity-75 disabled:opacity-50" style={{ color: theme.node.muted }} disabled={busy} onClick={onCancel}>
                    {cancelling ? "正在取消…" : "取消"}
                </button>
                <button type="button" data-agent-video-confirm-submit className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[12.5px] font-medium text-white transition hover:opacity-90 disabled:opacity-50" style={{ background: "#e2671f" }} disabled={busy || !videoTasks.length} onClick={onConfirm}>
                    {confirming ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    {changed ? "按新报价确认" : "确认并生成"}
                </button>
            </div>
            {overBudget ? (
                <div data-agent-video-over-budget className="mt-2 text-[12px] leading-5" style={{ color: "#b45309" }}>
                    预计共 {estimatedWithPlanning} 积分（含规划），超出本次预算 {budgetLimit} 积分；确认即按此报价继续。
                </div>
            ) : null}
            {error ? <div className="mt-2 text-[12px] text-red-600">{error}</div> : null}
        </section>
    );
}

function ParamSelect({
    label,
    ariaLabel,
    value,
    options,
    disabled,
    style,
    muted,
    onChange,
}: {
    label: string;
    ariaLabel: string;
    value: string;
    options: Array<{ value: string; label: string }>;
    disabled?: boolean;
    style: React.CSSProperties;
    muted: string;
    onChange: (value: string) => void;
}) {
    const choices = value && !options.some((option) => option.value === value) ? [{ value, label: value }, ...options] : options;
    return (
        <label className="flex min-w-0 items-center gap-1.5">
            <span className="w-9 shrink-0" style={{ color: muted }}>
                {label}
            </span>
            <select aria-label={ariaLabel} className="h-7 min-w-0 flex-1 rounded-md border px-1.5 outline-none" style={style} disabled={disabled || choices.length < 2} value={value} onChange={(event) => onChange(event.target.value)}>
                {value ? null : <option value="">默认</option>}
                {choices.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </select>
        </label>
    );
}
