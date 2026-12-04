import type { CreativeAgentRun } from "@/services/api/creative";

export type CreativeRunVideoQuote = NonNullable<CreativeAgentRun["videoQuotes"]>[number];
export type CreativeRunPlanTask = CreativeAgentRun["tasks"][number];

const TASK_TYPE_LABELS: Record<NonNullable<CreativeRunPlanTask["type"]>, string> = { image: "图片", video: "视频", audio: "音频", text: "文本" };

/**
 * 报价确认卡。
 * - 只传 quotes：旧形态，只列视频逐条报价（创作页/短剧仍这样用）。
 * - 另传 tasks（可选）：先列完整计划（每项类型/数量/积分），视频逐条报价作为明细放在下面；
 *   taskPoints 给非视频项的预计积分（按模型定价算），没有就显示「按实际」。
 * - previousTotalPoints（可选）：确认时报价变了，卡片显示「原 X → 现 Y」，按钮改成「按新报价确认」。
 */
export function CreativeRunQuoteConfirmation({
    quotes,
    totalPoints,
    tasks,
    taskPoints,
    previousTotalPoints,
    error,
    confirming = false,
    cancelling = false,
    onConfirm,
    onCancel,
}: {
    quotes: CreativeRunVideoQuote[];
    totalPoints: number;
    tasks?: CreativeRunPlanTask[];
    taskPoints?: Record<string, number | undefined>;
    previousTotalPoints?: number;
    error?: string;
    confirming?: boolean;
    cancelling?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const planTasks = tasks?.length ? tasks : undefined;
    const showReference = quotes.some((quote) => quote.referenceSeconds > 0);
    const planRows = planTasks?.map((task) => {
        const taskQuotes = quotes.filter((quote) => quote.taskId === task.id);
        const points = taskQuotes.length ? taskQuotes.reduce((sum, quote) => sum + quote.points, 0) : taskPoints?.[task.id];
        return { task, count: Math.max(1, taskQuotes.length || Math.floor(Number(task.count) || 1)), points, needsQuote: taskQuotes.length > 0 };
    });
    const estimatedExtra = planRows?.reduce((sum, row) => (row.needsQuote ? sum : sum + (row.points || 0)), 0) || 0;
    const hasUnknownPoints = Boolean(planRows?.some((row) => row.points === undefined));
    const grandTotal = Number((totalPoints + estimatedExtra).toFixed(2));
    const quoteChanged = previousTotalPoints !== undefined && Math.abs(previousTotalPoints - totalPoints) > 0.001;
    const ariaLabel = planTasks ? "创作计划与报价" : "视频任务报价";
    return (
        <section className="mt-3 min-w-0 max-w-2xl border-y border-border py-3" data-agent-video-quote-confirmation aria-label={ariaLabel}>
            <div className="mb-2 flex min-w-0 items-baseline justify-between gap-3">
                <h3 className="min-w-0 truncate text-sm font-semibold">{planTasks ? "确认创作计划" : "确认视频任务报价"}</h3>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{planTasks ? planTasks.length : quotes.length} 项</span>
            </div>
            {planRows ? (
                <ol className="mb-3 space-y-1.5 text-xs" aria-label="完整创作计划" data-agent-plan-tasks>
                    {planRows.map(({ task, count, points, needsQuote }, index) => (
                        <li key={task.id} className="flex min-w-0 items-center gap-2" data-agent-plan-task={task.type || "task"}>
                            <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{index + 1}</span>
                            <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] leading-4">{TASK_TYPE_LABELS[task.type || "text"] || "任务"}</span>
                            <span className="min-w-0 flex-1 truncate font-medium" title={task.title}>
                                {task.title}
                            </span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">× {count}</span>
                            <span className="w-20 shrink-0 text-right tabular-nums" title={needsQuote ? "需确认报价" : "按模型定价预估"}>
                                {points === undefined ? "按实际" : `${needsQuote ? "" : "约 "}${formatPoints(points)} 积分`}
                            </span>
                        </li>
                    ))}
                </ol>
            ) : null}
            {quotes.length ? (
                <div className="max-w-full overflow-x-auto">
                    {planRows ? <p className="mb-1 text-[11px] text-muted-foreground">需确认报价的视频明细</p> : null}
                    <table className={`w-full ${showReference ? "min-w-[520px]" : "min-w-[440px]"} border-collapse text-left text-xs`} aria-label="逐任务视频报价">
                        <thead className="text-muted-foreground">
                            <tr className="border-b border-border">
                                <th scope="col" className="px-2 py-2 font-medium">任务</th>
                                <th scope="col" className="px-2 py-2 font-medium">模型</th>
                                <th scope="col" className="px-2 py-2 text-right font-medium">输出</th>
                                {showReference ? <th scope="col" className="px-2 py-2 text-right font-medium">参考</th> : null}
                                <th scope="col" className="px-2 py-2 text-right font-medium">计费</th>
                                <th scope="col" className="px-2 py-2 text-right font-medium">积分</th>
                            </tr>
                        </thead>
                        <tbody>
                            {quotes.map((quote) => (
                                <tr key={quote.targetId} className="border-b border-border/70 last:border-0">
                                    <th scope="row" className="max-w-40 truncate px-2 py-2 font-medium" title={quote.title}>{quote.title}{quotes.filter((item) => item.taskId === quote.taskId).length > 1 ? ` · ${quote.copyIndex}` : ""}</th>
                                    <td className="max-w-32 truncate px-2 py-2 text-muted-foreground" title={quote.model}>{quote.model}</td>
                                    <td className="px-2 py-2 text-right tabular-nums">{formatSeconds(quote.outputSeconds)}</td>
                                    {showReference ? <td className="px-2 py-2 text-right tabular-nums">{formatSeconds(quote.referenceSeconds)}</td> : null}
                                    <td className="px-2 py-2 text-right tabular-nums">{formatSeconds(quote.totalSeconds)}</td>
                                    <td className="px-2 py-2 text-right font-medium tabular-nums">{formatPoints(quote.points)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
            {quoteChanged ? (
                <p className="mt-2 text-xs tabular-nums text-amber-700 dark:text-amber-400" role="status" data-agent-quote-changed>
                    报价已更新：视频报价由 <s>{formatPoints(previousTotalPoints!)}</s> 积分变为 <strong>{formatPoints(totalPoints)}</strong> 积分，请核对后再确认。
                </p>
            ) : null}
            <div className="mt-3 flex min-w-0 flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-semibold tabular-nums">
                    {planRows && (estimatedExtra > 0 || hasUnknownPoints) ? `预计合计 ${formatPoints(grandTotal)} 积分` : `合计 ${formatPoints(planRows ? grandTotal : totalPoints)} 积分`}
                </p>
                <div className="flex shrink-0 gap-2">
                    <button type="button" className="h-8 rounded-md border border-border px-3 text-xs font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50" disabled={confirming || cancelling} onClick={onCancel}>
                        {cancelling ? "正在取消" : "取消任务"}
                    </button>
                    <button type="button" className="h-8 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50" disabled={confirming || cancelling || !quotes.length} onClick={onConfirm}>
                        {confirming ? "正在确认" : quoteChanged ? "按新报价确认" : planRows ? "确认计划并开始" : "确认报价并开始"}
                    </button>
                </div>
            </div>
            {error ? <p role="alert" className="mt-2 text-xs text-destructive">{error}</p> : null}
        </section>
    );
}

function formatSeconds(value: number) {
    return `${Number.isInteger(value) ? value : value.toFixed(2)} 秒`;
}

function formatPoints(value: number) {
    return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(value);
}
