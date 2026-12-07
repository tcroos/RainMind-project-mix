"use client";

import { useEffect, useRef, useState } from "react";
import { Brain, Check, ChevronRight, Circle, Clapperboard, Eye, FileText, Film, GitFork, HelpCircle, ImageIcon, LayoutGrid, ListChecks, LoaderCircle, MessageSquarePlus, Music, RotateCcw, ScanSearch, ShieldAlert, ShieldCheck, Sparkles, Wrench, XCircle } from "lucide-react";

import { AgentMarkdown } from "@/components/agent/agent-markdown";
import { imagePreviewUrl } from "@/lib/media-image-url";
import type { canvasThemes } from "@/lib/canvas-theme";
import { canvasAgentPlanItemLabel, canvasAgentPlanItemStatus, type CanvasAgentProcess, type CanvasAgentVideoWorkflow, type CanvasAgentProcessStep, type CanvasAgentTimelineItem } from "./canvas-agent-process";
import { AgentResultCards, type CanvasAgentResultCard } from "./canvas-agent-chat-ui";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];
type TaskItem = Extract<CanvasAgentTimelineItem, { kind: "task" }>;
type TextItem = Extract<CanvasAgentTimelineItem, { kind: "text" }>;
type ThinkingItem = Extract<CanvasAgentTimelineItem, { kind: "thinking" }>;

const BRAND = "#e2671f";

/**
 * Agent 一轮对话的时间线：思考（流式时展开、结束后自动收起）→ 对你说的话（打字效果）→ 工具卡（读取画布 / 查看图片…）
 * → 计划卡（条目随任务执行更新状态）→ 任务卡（生成中 → 完成 / 失败，结果卡就地展示）→ 收尾发言 + 下一步建议。
 * live：这条消息对应的 run 仍在本页运行（决定最后一项是否在「流式中」）。
 */
export function AgentTimeline({
    process,
    live,
    theme,
    resolveResultCard,
    onLocateNode,
    onSuggestion,
    onRetryTask,
}: {
    process: CanvasAgentProcess;
    live: boolean;
    theme: Theme;
    resolveResultCard?: (nodeId: string) => CanvasAgentResultCard | undefined;
    onLocateNode?: (nodeId: string) => void;
    onSuggestion?: (text: string) => void;
    /** 单独重试一个失败的任务（分路卡上的「重试此路」）；run 仍在运行时也可以重试图片 / 文本分路（视频分路要重新报价，等本轮结束）。 */
    onRetryTask?: (taskId: string) => void;
}) {
    const timeline = process.timeline || [];
    const steps = new Map(process.steps.map((step) => [step.key, step]));
    const lanes = laneGroups(timeline);
    return (
        <div data-agent-timeline className="flex min-w-0 flex-col gap-2.5">
            {timeline.map((item, index) => {
                const isLast = index === timeline.length - 1;
                const group = lanes.get(index);
                if (group === null) return null;
                if (group) return <TimelineLaneGroup key={`lanes:${item.key}`} items={group} live={live} theme={theme} resolveResultCard={resolveResultCard} onLocateNode={onLocateNode} onRetryTask={onRetryTask} />;
                const streaming = live && isLast;
                switch (item.kind) {
                    case "thinking":
                        return <TimelineThinking key={item.key} item={item} streaming={streaming && item.endedAt === undefined} theme={theme} />;
                    case "text":
                        return <TimelineText key={item.key} item={item} streaming={live && (!item.done || isLast)} theme={theme} onSuggestion={onSuggestion} />;
                    case "step": {
                        const step = steps.get(item.key);
                        return step ? <TimelineToolCard key={item.key} step={step} theme={theme} /> : null;
                    }
                    case "plan":
                        return <TimelinePlanCard key={item.key} process={process} theme={theme} />;
                    case "task":
                        return <TimelineTaskCard key={item.key} item={item} theme={theme} resolveResultCard={resolveResultCard} onLocateNode={onLocateNode} />;
                    case "note": {
                        /* 服务重启后续跑的备注用「重新开始」图标，其余备注用对勾 */
                        const resumed = item.key.startsWith("note:resumed");
                        const NoteIcon = resumed ? RotateCcw : Check;
                        return (
                            <div key={item.key} data-agent-timeline-note={resumed ? "resumed" : ""} className="flex items-center gap-1.5 text-[12px]" style={{ color: theme.node.muted }}>
                                <NoteIcon className="size-3.5 shrink-0" aria-hidden="true" />
                                <span className="min-w-0">{item.text}</span>
                            </div>
                        );
                    }
                    default:
                        return null;
                }
            })}
        </div>
    );
}

function TimelineThinking({ item, streaming, theme }: { item: ThinkingItem; streaming: boolean; theme: Theme }) {
    const [open, setOpen] = useState(streaming);
    const wasStreaming = useRef(streaming);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        // 流式时展开；结束的那一刻自动收起（用户之后手动展开不受影响）。
        if (streaming && !wasStreaming.current) setOpen(true);
        if (!streaming && wasStreaming.current) setOpen(false);
        wasStreaming.current = streaming;
    }, [streaming]);
    useEffect(() => {
        if (!streaming) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [streaming]);
    const end = streaming ? now : (item.endedAt ?? item.startedAt);
    const seconds = item.startedAt !== undefined && end !== undefined ? Math.max(1, Math.round((end - item.startedAt) / 1000)) : undefined;
    const scrollRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (streaming && open && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }, [item.text, streaming, open]);
    return (
        <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-agent-thinking data-active={streaming ? "true" : "false"} className="text-[12.5px] leading-5">
            <summary className="flex cursor-pointer select-none list-none items-center gap-1.5" style={{ color: theme.node.muted }}>
                {streaming ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : <Brain className="size-3.5 shrink-0" aria-hidden="true" />}
                <span className="shrink-0">{streaming ? `思考中${seconds ? ` · ${seconds} 秒` : ""}` : `已思考${seconds ? ` ${seconds} 秒` : ""}`}</span>
                <ChevronRight className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />
            </summary>
            <div ref={scrollRef} className="thin-scrollbar mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-2.5" style={{ color: theme.node.muted, borderColor: theme.node.stroke }}>
                {item.text}
            </div>
        </details>
    );
}

/** 打字效果：流式中的正文按字符逐步追上已到达的内容；历史消息直接整段显示。 */
export function useTypewriter(text: string, animate: boolean) {
    const [shown, setShown] = useState(() => (animate ? 0 : text.length));
    const animating = useRef(animate);
    if (animate) animating.current = true;
    useEffect(() => {
        if (!animating.current) {
            setShown(text.length);
            return;
        }
        if (shown >= text.length) {
            if (!animate) animating.current = false;
            return;
        }
        const remaining = text.length - shown;
        const step = Math.max(1, Math.ceil(remaining / 12));
        const timer = window.setTimeout(() => setShown((current) => Math.min(text.length, current + step)), 24);
        return () => window.clearTimeout(timer);
    }, [animate, shown, text.length]);
    return text.slice(0, Math.min(shown, text.length));
}

/**
 * 中文与数字 / 英文之间的空格去掉：浏览器会自动在中西文之间留出间距（text-autospace），
 * 模型原文自带的空格再叠上去会显得很宽；服务端落库的回复也是不带空格的写法。
 */
export function tightenCjkSpacing(text: string) {
    return text.replace(/([\p{Script=Han}，。！？：；、）」』])[ \t]+(?=[A-Za-z0-9])/gu, "$1").replace(/([A-Za-z0-9%])[ \t]+(?=[\p{Script=Han}（「『])/gu, "$1");
}

function TimelineText({ item, streaming, theme, onSuggestion }: { item: TextItem; streaming: boolean; theme: Theme; onSuggestion?: (text: string) => void }) {
    const visible = useTypewriter(tightenCjkSpacing(item.text), streaming);
    const typing = visible.length < tightenCjkSpacing(item.text).length || (streaming && !item.done);
    return (
        <div data-agent-text={item.source} className="min-w-0 text-[14.5px] leading-6" style={{ color: theme.node.text }}>
            <AgentMarkdown className="min-w-0 text-left">{visible || " "}</AgentMarkdown>
            {typing ? <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 animate-pulse rounded-full" style={{ background: BRAND }} aria-hidden="true" /> : null}
            {item.suggestions?.length && !typing ? (
                <div className="mt-2.5 flex flex-col items-start gap-1.5" data-agent-suggestions>
                    <div className="text-[12px]" style={{ color: theme.node.muted }}>
                        接下来可以
                    </div>
                    {item.suggestions.map((suggestion) => (
                        <button
                            key={suggestion}
                            type="button"
                            data-agent-suggestion
                            className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-left text-[12.5px] leading-5 transition hover:opacity-80"
                            style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }}
                            onClick={() => onSuggestion?.(suggestion)}
                        >
                            <MessageSquarePlus className="size-3.5 shrink-0" style={{ color: BRAND }} aria-hidden="true" />
                            <span className="min-w-0">{tightenCjkSpacing(suggestion)}</span>
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

const TOOL_LABELS: Record<string, { label: string; icon: typeof Eye }> = {
    read_canvas: { label: "读取画布", icon: ScanSearch },
    read_nodes: { label: "读取节点", icon: FileText },
    view_images: { label: "查看图片", icon: Eye },
    view_media: { label: "查看画面", icon: Eye },
    ask_user: { label: "提问", icon: HelpCircle },
    steer: { label: "你的补充", icon: MessageSquarePlus },
    arrange_nodes: { label: "整理排版", icon: LayoutGrid },
};

export function canvasAgentToolLabel(name: string) {
    return TOOL_LABELS[name]?.label || "调用工具";
}

function TimelineToolCard({ step, theme }: { step: CanvasAgentProcessStep; theme: Theme }) {
    const meta = TOOL_LABELS[step.name] || { label: "调用工具", icon: Wrench };
    const Icon = meta.icon;
    const failed = step.status === "failed";
    return (
        <details data-agent-tool-card={step.status} className="group/tool min-w-0 rounded-xl border text-[12.5px] leading-5" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
            <summary className="flex cursor-pointer select-none list-none items-center gap-2 px-3 py-2" style={{ color: theme.node.text }}>
                <span className="grid size-6 shrink-0 place-items-center rounded-md" style={{ background: theme.toolbar.activeBg, color: failed ? "#dc2626" : theme.node.muted }}>
                    <Icon className="size-3.5" aria-hidden="true" />
                </span>
                <span className="shrink-0 font-medium">{meta.label}</span>
                <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.muted }}>
                    {step.summary}
                </span>
                <StatusIcon status={step.status} />
            </summary>
            {step.result ? (
                <div className="border-t px-3 py-2" style={{ borderColor: theme.node.stroke, color: failed ? "#dc2626" : theme.node.muted }}>
                    {step.result}
                </div>
            ) : null}
        </details>
    );
}

function TimelinePlanCard({ process, theme }: { process: CanvasAgentProcess; theme: Theme }) {
    const items = process.planFinal ? process.planItems.filter((item) => item.kind !== "decision") : process.planItems;
    const workflow = process.videoWorkflow;
    if (!items.length && !workflow) return null;
    return (
        <div data-agent-plan-card={process.planFinal ? "final" : "draft"} className="min-w-0 rounded-xl border px-3 py-2.5 text-[13px] leading-5" style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }}>
            {workflow ? <VideoWorkflowStepper workflow={workflow} theme={theme} /> : null}
            {items.length ? (
                <>
                    <div className={`mb-1.5 flex items-center gap-1.5 text-[12px] font-medium ${workflow ? "mt-2.5 border-t pt-2.5" : ""}`} style={{ color: theme.node.muted, borderColor: theme.node.stroke }}>
                        <ListChecks className="size-3.5" aria-hidden="true" />
                        {process.planFinal ? (workflow?.currentLabel ? `本阶段计划 · ${workflow.currentLabel}` : "计划") : "正在制定计划…"}
                    </div>
                    <ol className="flex flex-col gap-1">
                        {items.map((item) => {
                            const status = process.planFinal ? canvasAgentPlanItemStatus(item, process.timeline) : undefined;
                            return (
                                <li key={`${item.kind}-${item.index}`} data-agent-plan-item={item.kind} data-status={status || "none"} className="flex min-w-0 items-start gap-2">
                                    <span className="mt-0.5 shrink-0">{status ? <StatusIcon status={status} /> : <Circle className="size-3.5 opacity-40" aria-hidden="true" />}</span>
                                    <span className="min-w-0 break-words" style={{ color: status === "pending" ? theme.node.muted : undefined }}>
                                        {canvasAgentPlanItemLabel(item)}
                                    </span>
                                </li>
                            );
                        })}
                    </ol>
                </>
            ) : null}
        </div>
    );
}

/** 视频引导创作的阶段条：已完成打勾、当前阶段高亮、跳过的划掉；下面一行说明当前在做什么。 */
export function VideoWorkflowStepper({ workflow, theme }: { workflow: CanvasAgentVideoWorkflow; theme: Theme }) {
    const done = workflow.stages.filter((stage) => stage.status === "done" || stage.status === "skipped").length;
    const finished = !workflow.stages.some((stage) => stage.status === "current" || stage.status === "pending");
    return (
        <div data-agent-video-workflow={workflow.current || "done"} className="min-w-0">
            <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium" style={{ color: theme.node.muted }}>
                <Clapperboard className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">视频创作进度{workflow.currentLabel && !finished ? ` · ${workflow.currentLabel}` : finished ? " · 已完成" : ""}</span>
                <span className="shrink-0 tabular-nums">
                    {done}/{workflow.stages.length}
                </span>
            </div>
            <ol className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5">
                {workflow.stages.map((stage, index) => {
                    const current = stage.status === "current";
                    const color = current ? BRAND : stage.status === "done" ? theme.node.text : theme.node.muted;
                    return (
                        <li key={stage.id} data-agent-video-stage={stage.id} data-status={stage.status} className="flex items-center gap-1">
                            <span
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] leading-4"
                                style={{ color, background: current ? "rgba(226,103,31,.1)" : stage.status === "done" ? theme.toolbar.activeBg : "transparent", textDecoration: stage.status === "skipped" ? "line-through" : undefined, fontWeight: current ? 600 : 400 }}
                            >
                                {stage.status === "done" ? <Check className="size-3 shrink-0 text-emerald-600" aria-hidden="true" /> : current ? <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden="true" /> : null}
                                {stage.label}
                            </span>
                            {index < workflow.stages.length - 1 ? <ChevronRight className="size-3 shrink-0 opacity-30" aria-hidden="true" /> : null}
                        </li>
                    );
                })}
            </ol>
            {workflow.autopilot || workflow.shotCount ? (
                <div className="mt-1.5 text-[11.5px]" style={{ color: theme.node.muted }}>
                    {[workflow.shotCount ? `分镜 ${workflow.shotCount} 镜 · 共 ${workflow.totalSeconds || 0} 秒` : "", workflow.autopilot ? "剩下的由 Agent 自主完成" : ""].filter(Boolean).join(" · ")}
                </div>
            ) : null}
        </div>
    );
}

const TASK_LABELS: Record<string, { label: string; icon: typeof ImageIcon }> = {
    image: { label: "生成图片", icon: ImageIcon },
    video: { label: "生成视频", icon: Film },
    text: { label: "撰写文本", icon: FileText },
    audio: { label: "生成音频", icon: Music },
};

function TimelineTaskCard({ item, theme, resolveResultCard, onLocateNode }: { item: TaskItem; theme: Theme; resolveResultCard?: (nodeId: string) => CanvasAgentResultCard | undefined; onLocateNode?: (nodeId: string) => void }) {
    const meta = TASK_LABELS[item.type || ""] || { label: "执行任务", icon: Sparkles };
    const Icon = meta.icon;
    const cards = resolveResultCard ? item.nodeIds.flatMap((nodeId) => resolveResultCard(nodeId) || []) : [];
    const progress = item.status === "running" && item.totalCount && item.totalCount > 1 ? ` · ${item.completedCount || 0}/${item.totalCount}` : "";
    return (
        <div data-agent-task-card={item.status} className="min-w-0 rounded-xl border px-3 py-2.5" style={{ borderColor: item.status === "failed" ? "rgba(220,38,38,.28)" : theme.node.stroke, background: theme.node.panel }}>
            <div className="flex min-w-0 items-center gap-2 text-[12.5px] leading-5" style={{ color: theme.node.text }}>
                <span className="grid size-6 shrink-0 place-items-center rounded-md" style={{ background: theme.toolbar.activeBg, color: item.status === "failed" ? "#dc2626" : BRAND }}>
                    <Icon className="size-3.5" aria-hidden="true" />
                </span>
                <span className="shrink-0 font-medium">{meta.label}</span>
                <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.muted }}>
                    {item.title}
                    {progress}
                </span>
                <StatusIcon status={item.status} />
            </div>
            {item.status === "failed" && item.error ? <div className="mt-1.5 text-[12px] leading-5 text-red-600">{item.error}</div> : null}
            {cards.length ? (
                <div className="mt-2">
                    <AgentResultCards cards={cards} theme={theme} onLocateNode={onLocateNode} header={false} />
                </div>
            ) : null}
        </div>
    );
}

/**
 * 并行分路分组：时间线里连续的、带 lane 的任务卡合成一组（一组 = 一批并行的镜头 / 批量图）。
 * 返回 index → 该组全部条目（组的第一项）或 null（组内其余项，不单独渲染）。
 */
export function laneGroups(timeline: CanvasAgentTimelineItem[]) {
    const groups = new Map<number, TaskItem[] | null>();
    let start = -1;
    timeline.forEach((item, index) => {
        if (item.kind === "task" && item.lane) {
            if (start >= 0) {
                (groups.get(start) as TaskItem[]).push(item);
                groups.set(index, null);
            } else {
                start = index;
                groups.set(index, [item]);
            }
            return;
        }
        start = -1;
    });
    return groups;
}

const LANE_PHASE_LABELS: Record<NonNullable<TaskItem["lane"]>["phase"], string> = { queued: "排队中", refine: "整理提示词", generate: "生成中", check: "看图自检", retry: "重试中", done: "完成", failed: "失败" };

/** 一路的当前阶段：任务状态优先（完成 / 失败），其次分路阶段。 */
export function laneDisplayPhase(item: TaskItem): NonNullable<TaskItem["lane"]>["phase"] {
    const phase = item.lane?.phase || "generate";
    if (item.status === "failed") return "failed";
    if (item.status === "done") return phase === "check" || phase === "retry" ? phase : "done";
    return phase === "done" || phase === "failed" ? "generate" : phase;
}

function TimelineLaneGroup({ items, live, theme, resolveResultCard, onLocateNode, onRetryTask }: { items: TaskItem[]; live: boolean; theme: Theme; resolveResultCard?: (nodeId: string) => CanvasAgentResultCard | undefined; onLocateNode?: (nodeId: string) => void; onRetryTask?: (taskId: string) => void }) {
    const first = items[0]!.lane!;
    const total = Math.max(first.total, items.length);
    const done = items.filter((item) => item.status === "done").length;
    const failed = items.filter((item) => item.status === "failed").length;
    const active = items.filter((item) => item.status === "running").length;
    // 每路都因同一个原因跳过自检（如当前模型不能看图）时只在组头说一次，不在每张卡里重复。
    const skippedReasons = new Set(items.map((item) => (item.selfCheck?.status === "skipped" ? item.selfCheck.reason || "" : "-")));
    const sharedSkip = skippedReasons.size === 1 ? Array.from(skippedReasons)[0] : "";
    const sharedSkipReason = sharedSkip && sharedSkip !== "-" ? sharedSkip : "";
    const sequential = first.concurrency <= 1;
    return (
        <div data-agent-lane-group={total} className="min-w-0 rounded-xl border px-2.5 py-2" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
            <div className="mb-1.5 flex min-w-0 items-center gap-1.5 px-0.5 text-[12px] font-medium" style={{ color: theme.node.muted }}>
                <GitFork className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">
                    {sequential ? `分 ${total} 步生成（后一步用到前一步的结果）` : `并行生成 ${total} 路 · 最多 ${first.concurrency} 路同时${active ? ` · ${active} 路进行中` : ""}`}
                </span>
                <span className="shrink-0 tabular-nums">
                    {done}/{total}
                    {failed ? <span className="ml-1 text-red-600">失败 {failed}</span> : null}
                </span>
            </div>
            {sharedSkipReason ? (
                <div className="mb-1.5 px-0.5 text-[11.5px] leading-[18px]" style={{ color: theme.node.muted }} data-agent-self-check="skipped" data-agent-lane-shared-skip>
                    {sharedSkipReason}
                </div>
            ) : null}
            <ol className="flex min-w-0 flex-col gap-1.5">
                {items.map((item) => (
                    <TimelineLaneCard key={item.key} item={item} live={live} theme={theme} resolveResultCard={resolveResultCard} onLocateNode={onLocateNode} onRetryTask={onRetryTask} hideSkipReason={Boolean(sharedSkipReason)} />
                ))}
            </ol>
        </div>
    );
}

function TimelineLaneCard({ item, live, theme, resolveResultCard, onLocateNode, onRetryTask, hideSkipReason }: { item: TaskItem; live: boolean; theme: Theme; resolveResultCard?: (nodeId: string) => CanvasAgentResultCard | undefined; onLocateNode?: (nodeId: string) => void; onRetryTask?: (taskId: string) => void; hideSkipReason?: boolean }) {
    const meta = TASK_LABELS[item.type || ""] || { label: "执行任务", icon: Sparkles };
    const Icon = meta.icon;
    const phase = laneDisplayPhase(item);
    const running = item.status === "running";
    const busy = phase === "refine" || phase === "generate" || phase === "check" || phase === "retry";
    const cards = resolveResultCard ? item.nodeIds.flatMap((nodeId) => resolveResultCard(nodeId) || []) : [];
    const check = item.selfCheck;
    const progress = running && item.totalCount && item.totalCount > 1 ? ` · ${item.completedCount || 0}/${item.totalCount}` : "";
    return (
        <li data-agent-lane={item.lane!.index} data-agent-lane-phase={phase} data-status={item.status} className="min-w-0 rounded-lg border px-2.5 py-2" style={{ borderColor: item.status === "failed" ? "rgba(220,38,38,.28)" : theme.node.stroke, background: theme.node.subtleSurface }}>
            <div className="flex min-w-0 items-center gap-2 text-[12.5px] leading-5" style={{ color: theme.node.text }}>
                <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded px-1 text-[11px] font-semibold tabular-nums" style={{ background: theme.node.panel, color: item.status === "failed" ? "#dc2626" : BRAND }}>
                    {item.lane!.index + 1}
                </span>
                <Icon className="size-3.5 shrink-0" style={{ color: theme.node.muted }} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium">
                    {item.title}
                    <span className="font-normal" style={{ color: theme.node.muted }}>
                        {progress}
                    </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] leading-5" style={{ color: phase === "failed" ? "#dc2626" : phase === "done" ? "#059669" : BRAND, background: theme.node.panel }} data-agent-lane-chip>
                    {busy ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : null}
                    {LANE_PHASE_LABELS[phase]}
                    {item.lane!.retries ? ` · 第 ${item.lane!.retries + 1} 次` : ""}
                </span>
            </div>
            {check && check.status !== "skipped" ? (
                <div className="mt-1 flex min-w-0 items-start gap-1 text-[11.5px] leading-[18px]" style={{ color: check.status === "passed" ? "#059669" : "#b45309" }} data-agent-self-check={check.status}>
                    {check.status === "passed" ? <ShieldCheck className="mt-px size-3.5 shrink-0" aria-hidden="true" /> : <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />}
                    <span className="min-w-0 break-words">{check.status === "passed" ? "看图自检通过" : `看图自检：${check.issues.join("；") || "与分镜不符"}`}</span>
                </div>
            ) : check?.status === "skipped" && check.reason && !hideSkipReason ? (
                <div className="mt-1 text-[11.5px] leading-[18px]" style={{ color: theme.node.muted }} data-agent-self-check="skipped">
                    {check.reason}
                </div>
            ) : null}
            {item.status === "failed" ? (
                <div className="mt-1 flex min-w-0 items-start gap-2">
                    <span className="min-w-0 flex-1 break-words text-[12px] leading-5 text-red-600">{item.error || "这一路没有生成成功"}</span>
                    {onRetryTask ? (
                        <button
                            type="button"
                            title={live ? (item.type === "video" ? "视频分路要重新报价，其他分路完成后再重试" : "单独重新生成这一路，不影响其他分路") : undefined}
                            disabled={live && item.type === "video"}
                            data-agent-lane-retry={item.taskId}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-red-950/30"
                            onClick={() => onRetryTask(item.taskId)}
                        >
                            <RotateCcw className="size-3.5" aria-hidden="true" />
                            重试此路
                        </button>
                    ) : null}
                </div>
            ) : null}
            {cards.length ? <LaneResults cards={cards} theme={theme} onLocateNode={onLocateNode} /> : null}
        </li>
    );
}

/** 分路卡里的产物：图片 / 视频用小缩略图（多路并排时不把时间线撑得很长），文本 / 音频沿用结果卡。 */
function LaneResults({ cards, theme, onLocateNode }: { cards: CanvasAgentResultCard[]; theme: Theme; onLocateNode?: (nodeId: string) => void }) {
    const media = cards.filter((card) => card.kind === "image" || card.kind === "video");
    const others = cards.filter((card) => card.kind !== "image" && card.kind !== "video");
    return (
        <div className="mt-1.5 flex min-w-0 flex-col gap-1.5">
            {media.length ? (
                <div className="flex min-w-0 flex-wrap gap-1.5" data-agent-lane-thumbs>
                    {media.map((card) => (
                        <button
                            key={card.nodeId}
                            type="button"
                            className="relative size-14 shrink-0 overflow-hidden rounded-md border focus-visible:outline focus-visible:outline-2"
                            style={{ borderColor: theme.node.stroke, background: theme.node.panel }}
                            onClick={() => onLocateNode?.(card.nodeId)}
                            aria-label={`在画布中定位：${card.title || "生成结果"}`}
                            data-agent-result-card={card.kind}
                        >
                            {card.status === "ready" && card.url ? (
                                card.kind === "video" ? (
                                    <video src={card.url} muted playsInline preload="metadata" className="size-full object-cover" aria-hidden="true" />
                                ) : (
                                    <img src={imagePreviewUrl(card.url, 160)} alt="" className="size-full object-cover" loading="lazy" draggable={false} />
                                )
                            ) : card.status === "error" ? (
                                <XCircle className="m-auto size-4 text-red-600" aria-hidden="true" />
                            ) : (
                                <LoaderCircle className="m-auto size-4 animate-spin" style={{ color: theme.node.muted }} aria-hidden="true" />
                            )}
                        </button>
                    ))}
                </div>
            ) : null}
            {others.length ? <AgentResultCards cards={others} theme={theme} onLocateNode={onLocateNode} header={false} /> : null}
        </div>
    );
}

function StatusIcon({ status }: { status: "running" | "done" | "failed" | "pending" }) {
    if (status === "running") return <LoaderCircle className="size-3.5 shrink-0 animate-spin" style={{ color: BRAND }} aria-label="进行中" />;
    if (status === "done") return <Check className="size-3.5 shrink-0 text-emerald-600" aria-label="已完成" />;
    if (status === "failed") return <XCircle className="size-3.5 shrink-0 text-red-600" aria-label="失败" />;
    return <Circle className="size-3.5 shrink-0 opacity-40" aria-label="等待中" />;
}
