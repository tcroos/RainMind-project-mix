"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import { Button, Popover, Tooltip } from "antd";
import { ArrowUp, Check, CheckCircle2, Circle, CircleAlert, Copy, Crosshair, Download, FileText, ImagePlus, LoaderCircle, Music, Pause, Play, RotateCcw, Square, Wrench, X, XCircle } from "lucide-react";

import { AgentMessageActions } from "@/components/agent/agent-message-actions";
import { AgentMarkdown } from "@/components/agent/agent-markdown";
import { AgentMediaPreview } from "@/components/agent/agent-media-preview";
import { SiteLogo } from "@/components/layout/site-logo";
import { canvasThemes } from "@/lib/canvas-theme";
import { clipboardImageFiles } from "@/lib/clipboard-image-files";
import { droppedFiles, leftDropTarget, preventFileDragEvent } from "@/lib/file-drop";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { MODEL_ADMIN_HREF, MODEL_ADMIN_LINK_LABEL, isModelUnavailableMessage, userFacingModelMessage } from "@/lib/model-availability";
import { userAvatarFallback } from "@/lib/user-avatar";
import { DEFAULT_SITE_TITLE, resolveSiteTitle } from "@/lib/site-brand";
import { usePublicSessionStore } from "@/stores/use-public-session-store";
import type { LocalUser } from "@/stores/use-user-store";
import {
    canvasAgentMentionAtCursor,
    canvasAgentMentionCandidates,
    canvasAgentMentionDeletionAtKey,
    canvasAgentMentionSegments,
    canvasAgentReferenceAliases,
    remapCanvasAgentReferences,
    replaceCanvasAgentMention,
    type CanvasAgentMentionAsset,
} from "./canvas-agent-mention";
import { CanvasAgentMentionPicker, CanvasAgentMentionPreview } from "./canvas-agent-mention-picker";
import { canvasAgentProgressSteps, type CanvasAgentRunStage } from "./canvas-agent-progress";
import type { CanvasAssistantDecision, CanvasAssistantReviewSuggestion } from "../types";
import { canvasAgentPlanItemLabel, canvasAgentThinkingSeconds, type CanvasAgentProcess } from "./canvas-agent-process";
import { AgentTimeline } from "./canvas-agent-timeline";
import { useAgentInputComposition, useAutoGrowTextarea } from "./canvas-agent-input";

export type CanvasAgentChatAttachment = {
    id: string;
    name: string;
    url: string;
    type?: "image" | "video";
    label?: string;
    status?: "uploading" | "ready" | "failed";
    error?: string;
};
export type CanvasAgentChatMessage = {
    id: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: unknown;
    attachments?: CanvasAgentChatAttachment[];
    decisions?: CanvasAssistantDecision[];
    review?: CanvasAssistantReviewSuggestion;
    process?: CanvasAgentProcess;
    /** 这条消息对应的 run 仍在本页运行：时间线最后一项按「流式中」展示 */
    processLive?: boolean;
    /** 规划模型写给用户的回复 */
    reply?: string;
    /** 这条消息对应的 Agent run（分路卡单独重试用） */
    runId?: string;
};

export type CanvasAgentResultMedia = { url: string; type: "image" | "video"; title?: string };
/** 对话里的结果卡：一项产物（画布上的一个结果节点） */
export type CanvasAgentResultCard = { nodeId: string; kind: "image" | "video" | "audio" | "text"; title?: string; url?: string; content?: string; status: "ready" | "loading" | "error" };

/** 服务端收尾模板（「已完成 N 个创作任务。」+ 文本结果原文）：有结果卡时由卡片承载，正文不再重复。 */
const COMPLETION_TEMPLATE = /^已完成 (\d+) 个创作任务。/u;
export function canvasAgentCompletionCount(text: string) {
    const match = COMPLETION_TEMPLATE.exec(text.trim());
    return match ? Number(match[1]) : undefined;
}

/** 视频引导创作的自动续跑消息（「继续视频创作：进入「X」」）：不是用户亲手发的，对话里显示成阶段分隔线。 */
const WORKFLOW_CONTINUE = /^继续视频创作：进入「([^」]{1,20})」$/u;
export function canvasAgentWorkflowContinueStage(text: string) {
    return WORKFLOW_CONTINUE.exec(text.trim())?.[1];
}

/**
 * 同一阶段的分隔线只显示一次：重画某张图、阶段内先反问再继续时，续跑消息会再发一次「进入「X」」，
 * 和上一条分隔线是同一阶段，再画一条只会让人以为又换了阶段。
 */
/** 失败说明是否已在时间线里出现过（回复/复盘句、失败任务卡的原因、失败工具卡的结果，互相包含即算）：出现过就不再另起一段红字，失败只显示一次。 */
export function canvasAgentFailureShownInTimeline(message: string, process: Pick<CanvasAgentProcess, "timeline" | "steps">) {
    const compact = (value: string) => value.replace(/[\s。.！!]+/gu, "");
    const target = compact(message);
    if (!target) return false;
    const shown = [
        ...(process.timeline || []).flatMap((entry) => (entry.kind === "text" ? [entry.text] : entry.kind === "task" && entry.status === "failed" && entry.error ? [entry.error] : [])),
        ...(process.steps || []).flatMap((step) => (step.status === "failed" ? [step.result || "", step.summary || ""] : [])),
    ]
        .map(compact)
        .filter((value) => value.length >= 6);
    return shown.some((value) => value.includes(target) || target.includes(value));
}

export function dropRepeatedStageDividers<T extends { role: string; text: string }>(messages: T[]) {
    let lastStage = "";
    return messages.filter((message) => {
        const stage = message.role === "user" ? canvasAgentWorkflowContinueStage(message.text) : undefined;
        if (!stage) return true;
        if (stage === lastStage) return false;
        lastStage = stage;
        return true;
    });
}

export function AgentStageDivider({ label, theme }: { label: string; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    return (
        <div data-agent-stage-divider className="flex items-center gap-3 py-1 text-[11px] leading-4" style={{ color: theme.node.muted }} role="separator" aria-label={`进入「${label}」`}>
            <span className="h-px flex-1" style={{ background: theme.node.stroke }} />
            <span className="shrink-0 tracking-wide">进入「{label}」</span>
            <span className="h-px flex-1" style={{ background: theme.node.stroke }} />
        </div>
    );
}

export function AgentChatMessage({
    item,
    theme,
    user,
    onRejectTool,
    onApproveTool,
    onLocateNode,
    onRetryTask,
    onEditMessage,
    resolveResultMedia,
    resolveResultCard,
    onSuggestion,
}: {
    item: CanvasAgentChatMessage;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    user: LocalUser | null;
    onRejectTool?: (id: string) => void;
    onApproveTool?: (id: string) => void;
    onLocateNode?: (nodeId: string) => void;
    onRetryTask?: (runId: string, taskId?: string) => void;
    onEditMessage?: (text: string) => void;
    /** 结果节点的预览（图片/视频地址）；有预览的结果显示缩略图，点击定位到画布节点 */
    resolveResultMedia?: (nodeId: string) => CanvasAgentResultMedia | undefined;
    /** 结果卡（所有类型、含生成中/失败）；提供时取代缩略图那一排 */
    resolveResultCard?: (nodeId: string) => CanvasAgentResultCard | undefined;
    /** 点击收尾发言下的「下一步建议」 */
    onSuggestion?: (text: string) => void;
}) {
    const isUser = item.role === "user";
    const isSystem = item.role === "system";
    /* 没有可用模型：重试没有意义，换成说明 + 管理员入口；颜色用提示黄而不是报错红 */
    const modelUnavailable = item.role === "error" && isModelUnavailableMessage(item.text);
    const color = modelUnavailable ? "#a16207" : item.role === "error" ? "#dc2626" : item.role === "tool" ? "#2563eb" : theme.node.text;
    if (isSystem) {
        return (
            <div className="flex justify-center text-xs">
                <div className="max-w-[88%] px-3 py-1.5 text-center" style={{ color: theme.node.muted }}>
                    {item.text}
                    {item.meta ? <span className="ml-2 opacity-60">{item.meta}</span> : null}
                </div>
            </div>
        );
    }
    if (item.role === "tool") {
        if (objectField(item.detail, "status") === "pending") return <AgentPendingToolCard summary={item.text} detail={item.detail} theme={theme} onReject={() => onRejectTool?.(item.id)} onApprove={() => onApproveTool?.(item.id)} />;
        return (
            <div className="flex items-start gap-3">
                <AgentAvatar theme={theme} />
                <AgentToolCard title={item.title || "工具调用"} text={item.text} detail={item.detail} theme={theme} />
            </div>
        );
    }
    const workflowStage = isUser ? canvasAgentWorkflowContinueStage(item.text) : undefined;
    if (workflowStage) return <AgentStageDivider label={workflowStage} theme={theme} />;
    if (isUser) {
        return (
            <div className="canvas-agent-message group/message flex min-w-0 flex-col items-end gap-1.5">
                {item.attachments?.length ? <AgentMessageAttachments attachments={item.attachments} align="end" /> : null}
                <div className="canvas-agent-user-bubble max-w-[82%] whitespace-pre-wrap break-words px-4 py-2.5 text-left text-[14px] leading-6" style={{ color }}>
                    {item.text}
                </div>
                <div className="flex items-center gap-2 pr-1 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                    {item.meta ? <span className="opacity-70">{item.meta}</span> : null}
                    <AgentMessageActions text={item.text} onEdit={onEditMessage} align="end" className="text-current" style={{ color: theme.node.muted }} />
                </div>
            </div>
        );
    }
    /* 有时间线的消息（新版 Agent）：思考、对话、工具、计划、任务结果都按时间顺序在时间线里，正文只补时间线里没有的内容（如失败说明） */
    if (item.process?.timeline?.length && (item.role === "assistant" || item.role === "error")) {
        const compact = (value: string) => value.replace(/\s+/gu, "");
        const timelineTexts = item.process.timeline.flatMap((entry) => (entry.kind === "text" ? [entry.text.trim()] : []));
        const hasTasks = item.process.timeline.some((entry) => entry.kind === "task");
        const extra = item.text.trim();
        const isError = item.role === "error";

        /* 运行中正文会被逐条进度句覆盖（任务卡已表达），只在结束后或出错时补显示 */
        const showExtra = Boolean(extra) && (isError || !item.processLive) && !timelineTexts.some((entry) => compact(entry) === compact(extra)) && !(hasTasks && canvasAgentCompletionCount(extra) !== undefined) && compact(extra) !== compact(item.reply || "") && !(isError && canvasAgentFailureShownInTimeline(extra, item.process));
        const retryRunId = messageRetryRunId(item.detail);
        return (
            <div className="canvas-agent-message group/message flex min-w-0 items-start justify-start">
                <div className="min-w-0 w-full max-w-[96%] text-left text-[14.5px] leading-6" style={{ color }}>
                    <AgentTimeline
                        process={item.process}
                        live={Boolean(item.processLive)}
                        theme={theme}
                        resolveResultCard={resolveResultCard}
                        onLocateNode={onLocateNode}
                        onSuggestion={onSuggestion}
                        onRetryTask={onRetryTask && (item.runId || retryRunId) ? (taskId) => onRetryTask(String(item.runId || retryRunId), taskId) : undefined}
                    />
                    {showExtra ? (
                        <div className="mt-2 min-w-0" style={{ color: isError ? color : theme.node.text }} data-agent-extra={isError ? "error" : "text"}>
                            {isError && item.title ? <div className="text-[13px] font-medium">{item.title}</div> : null}
                            <AgentMarkdown className="min-w-0 text-left">{modelUnavailable ? userFacingModelMessage(extra) : extra}</AgentMarkdown>
                        </div>
                    ) : null}
                    {isError && retryRunId && !modelUnavailable ? (
                        <button
                            type="button"
                            className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-red-600 transition hover:opacity-70"
                            onClick={() => onRetryTask?.(String(retryRunId), objectField(item.detail, "taskId") ? String(objectField(item.detail, "taskId")) : undefined)}
                        >
                            <RotateCcw className="size-3.5" />
                            {objectField(item.detail, "taskId") ? "只重试此任务" : "重试"}
                        </button>
                    ) : null}
                    <AgentPlanNotes decisions={item.decisions} review={item.review} muted={theme.node.muted} />
                    {item.meta ? <div className="mt-1 text-[11px] opacity-45">{item.meta}</div> : null}
                    <AgentMessageActions text={[...timelineTexts.slice(-1), showExtra ? extra : ""].filter(Boolean).join("\n\n") || item.text} align="start" className="text-current" style={{ color: theme.node.muted }} />
                </div>
            </div>
        );
    }
    const resultCards = resolveResultCard ? objectStringArray(item.detail, "nodeIds").flatMap((nodeId) => resolveResultCard(nodeId) || []) : [];
    const completionCount = canvasAgentCompletionCount(item.text);
    /* 有结果卡时收尾模板由卡片承载；正文只留模型回复 */
    const bodyText = resultCards.length && completionCount !== undefined ? "" : item.text;
    const allResultNodeIds = resultCards.length || objectField(item.detail, "taskType") === "text" ? [] : objectStringArray(item.detail, "nodeIds");
    const resultThumbs = allResultNodeIds.flatMap((nodeId) => {
        const media = resolveResultMedia?.(nodeId);
        return media ? [{ nodeId, ...media }] : [];
    });
    /* 有缩略图的结果放到正文下方一排；还没有预览（生成中/文本）的仍用定位按钮 */
    const resultNodeIds = allResultNodeIds.filter((nodeId) => !resultThumbs.some((thumb) => thumb.nodeId === nodeId));
    return (
        <div className="canvas-agent-message group/message flex min-w-0 items-start justify-start">
            <div className="min-w-0 max-w-[92%] text-left text-[14.5px] leading-6" style={{ color }}>
                {item.process ? <AgentProcessPanel process={item.process} theme={theme} /> : null}
                {item.reply ? (
                    <div className="mb-2 min-w-0" data-agent-reply>
                        <AgentMarkdown className="min-w-0 text-left">{item.reply}</AgentMarkdown>
                    </div>
                ) : null}
                <div className="flex min-w-0 items-start gap-1">
                    {bodyText.trim() || (!item.process && !item.reply) ? (
                        <AgentMarkdown className="min-w-0 flex-1 text-left">{modelUnavailable ? userFacingModelMessage(bodyText) : bodyText}</AgentMarkdown>
                    ) : (
                        <div className="flex-1" />
                    )}
                    {resultNodeIds.length ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                            {resultNodeIds.map((nodeId, index, nodeIds) => {
                                const locateLabel = nodeIds.length > 1 ? `定位结果 ${index + 1}` : "定位到画布结果";
                                return (
                                    <Tooltip key={nodeId} title={locateLabel} placement="top" mouseEnterDelay={0.2}>
                                        <button type="button" className="mt-0.5 grid size-7 place-items-center opacity-55 transition hover:opacity-100 focus-visible:opacity-100" onClick={() => onLocateNode?.(nodeId)} aria-label={locateLabel}>
                                            <Crosshair className="size-4" />
                                        </button>
                                    </Tooltip>
                                );
                            })}
                        </div>
                    ) : null}
                </div>
                {resultCards.length ? <AgentResultCards cards={resultCards} completed={completionCount} theme={theme} onLocateNode={onLocateNode} /> : null}
                <AgentPlanNotes decisions={item.decisions} review={item.review} muted={theme.node.muted} />
                {resultThumbs.length ? (
                    <div className="mt-2 flex flex-wrap gap-1.5" data-agent-result-thumbs>
                        {resultThumbs.map((thumb, index) => {
                            const label = resultThumbs.length > 1 ? `定位结果 ${index + 1}：${thumb.title || "生成结果"}` : `定位到画布结果：${thumb.title || "生成结果"}`;
                            return (
                                <Tooltip key={thumb.nodeId} title="在画布中定位" placement="top" mouseEnterDelay={0.2}>
                                    <button
                                        type="button"
                                        data-agent-result-thumb={thumb.nodeId}
                                        className="relative size-14 overflow-hidden rounded-md border transition hover:opacity-85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
                                        style={{ borderColor: theme.node.stroke }}
                                        onClick={() => onLocateNode?.(thumb.nodeId)}
                                        aria-label={label}
                                    >
                                        {thumb.type === "video" ? (
                                            <video src={thumb.url} muted playsInline preload="metadata" className="size-full object-cover" aria-hidden="true" />
                                        ) : (
                                            <img src={imagePreviewUrl(thumb.url, 256)} alt="" className="size-full object-cover" loading="lazy" draggable={false} />
                                        )}
                                    </button>
                                </Tooltip>
                            );
                        })}
                    </div>
                ) : null}
                {modelUnavailable ? (
                    user?.role === "admin" ? (
                        <a href={MODEL_ADMIN_HREF} target="_blank" rel="noreferrer" data-testid="canvas-agent-model-admin-link" className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium hover:underline" style={{ color: "var(--brand-600, #ea580c)" }}>
                            {MODEL_ADMIN_LINK_LABEL}
                        </a>
                    ) : null
                ) : objectField(item.detail, "runId") ? (
                    <button
                        type="button"
                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-red-600 transition hover:opacity-70"
                        onClick={() => onRetryTask?.(String(objectField(item.detail, "runId")), objectField(item.detail, "taskId") ? String(objectField(item.detail, "taskId")) : undefined)}
                    >
                        <RotateCcw className="size-3.5" />
                        {objectField(item.detail, "taskId") ? "只重试此任务" : "重试"}
                    </button>
                ) : null}
                {item.attachments?.length ? <AgentMessageAttachments attachments={item.attachments} /> : null}
                {item.meta ? <div className="mt-1 text-[11px] opacity-45">{item.meta}</div> : null}
                <AgentMessageActions
                    text={item.text}
                    downloads={item.attachments?.map((attachment) => ({ type: attachment.type || "image", url: attachment.url, title: attachment.name }))}
                    align="start"
                    className="text-current"
                    style={{ color: theme.node.muted }}
                />
            </div>
        </div>
    );
}

/**
 * Agent 消息的过程区：思考（流式中展开、结束后自动折叠并显示用时）、读取画布等步骤（一行一条）、计划条目逐条出现。
 * 只展示服务端事件里真实存在的内容：模型没有返回思考时不显示思考区。颜色全部取画布主题（深浅色一致）。
 */
export function AgentProcessPanel({ process, theme }: { process: CanvasAgentProcess; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    /* 思考原文默认收起（规划模型常用英文思考、夹带内部字段，展开刷屏反而干扰）；收起时摘要行只露最近一句，想看可展开 */
    const [open, setOpen] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const thinking = Boolean(process.thinking);
    useEffect(() => {
        if (!process.active || !thinking) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [process.active, thinking]);
    const seconds = canvasAgentThinkingSeconds(process, now);
    const muted = theme.node.muted;
    /* 正式计划里的决策另有「方案要点」折叠展示，这里只列产物与画布操作 */
    const planItems = process.planFinal ? process.planItems.filter((item) => item.kind !== "decision") : process.planItems;
    return (
        <div data-agent-process className="mb-2 flex flex-col gap-1.5 text-[12.5px] leading-5">
            {process.thinking ? (
                <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-agent-thinking data-active={process.active ? "true" : "false"}>
                    <summary className="flex cursor-pointer select-none items-center gap-1.5" style={{ color: muted }}>
                        {process.active ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : null}
                        <span className="shrink-0">{process.active ? `思考中${seconds ? ` · ${seconds} 秒` : ""}` : `已思考${seconds ? ` ${seconds} 秒` : ""}`}</span>
                        {process.active && !open ? (
                            <span className="min-w-0 truncate opacity-70" data-agent-thinking-preview>
                                {canvasAgentThinkingPreview(process.thinking)}
                            </span>
                        ) : null}
                    </summary>
                    <div className="thin-scrollbar mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-2.5" style={{ color: muted, borderColor: theme.node.stroke }}>
                        {process.thinking}
                    </div>
                </details>
            ) : null}
            {process.steps.length ? (
                <div className="flex flex-col gap-1" data-agent-process-steps>
                    {process.steps.map((step) => (
                        <div key={step.key} className="flex min-w-0 items-center gap-1.5" data-agent-process-step={step.status} style={{ color: step.status === "failed" ? "#dc2626" : muted }}>
                            {step.status === "running" ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : step.status === "done" ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : <XCircle className="size-3.5 shrink-0" aria-hidden="true" />}
                            <span className="min-w-0 truncate">
                                {step.summary}
                                {step.result ? <span className="opacity-70"> · {step.result}</span> : null}
                            </span>
                        </div>
                    ))}
                </div>
            ) : null}
            {planItems.length ? (
                <div data-agent-plan-items={process.planFinal ? "final" : "draft"}>
                    <div style={{ color: muted }}>{process.planFinal ? "计划" : process.active ? "正在生成计划…" : "计划草稿"}</div>
                    <ol className="mt-0.5 list-decimal space-y-0.5 pl-5" style={{ color: theme.node.text }}>
                        {planItems.map((item) => (
                            <li key={`${item.kind}-${item.index}`} data-agent-plan-item={item.kind} className="break-words">
                                {canvasAgentPlanItemLabel(item)}
                            </li>
                        ))}
                    </ol>
                </div>
            ) : null}
        </div>
    );
}

/** 计划回执下的折叠区：决策摘要默认收起；复盘建议默认展开（用户为复盘付了费，结论要看得到） */
export function AgentPlanNotes({ decisions, review, muted }: { decisions?: CanvasAssistantDecision[]; review?: CanvasAssistantReviewSuggestion; muted: string }) {
    if (!decisions?.length && !review) return null;
    return (
        <div className="mt-1.5 flex flex-col gap-1.5 text-[12.5px] leading-5">
            {decisions?.length ? (
                <details data-agent-decisions>
                    <summary className="cursor-pointer select-none" style={{ color: muted }}>
                        方案要点（{decisions.length}）
                    </summary>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {decisions.map((decision, index) => (
                            <li key={`${decision.label}-${index}`}>
                                <span className="font-medium">{decision.label}</span>：{decision.value}
                                {decision.reason ? <span style={{ color: muted }}>（{decision.reason}）</span> : null}
                            </li>
                        ))}
                    </ul>
                </details>
            ) : null}
            {review ? (
                <details open data-agent-review>
                    <summary className="cursor-pointer select-none" style={{ color: muted }}>
                        复盘建议
                    </summary>
                    {review.summary ? <div className="mt-1">{review.summary}</div> : null}
                    {review.issues.length ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            {review.issues.map((issue, index) => (
                                <li key={index}>{issue.message}</li>
                            ))}
                        </ul>
                    ) : null}
                </details>
            ) : null}
        </div>
    );
}

function AgentPendingToolCard({ summary, detail, theme, onReject, onApprove }: { summary: string; detail?: unknown; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onReject?: () => void; onApprove?: () => void }) {
    return (
        <div className="flex items-start gap-3">
            <AgentAvatar theme={theme} />
            <div className="min-w-0 flex-1 rounded-xl border p-4" style={{ borderColor: theme.node.stroke, background: "transparent", color: theme.node.text }}>
                <details>
                    <summary className="cursor-pointer list-none">
                        <div className="flex items-start gap-3">
                            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border" style={{ borderColor: "rgba(217,119,6,.24)", color: "#d97706", background: "rgba(217,119,6,.04)" }}>
                                <CircleAlert className="size-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-5">
                                    <span>确认工具调用</span>
                                    <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium" style={{ borderColor: "rgba(217,119,6,.22)", color: "#d97706", background: "rgba(217,119,6,.04)" }}>
                                        等待确认
                                    </span>
                                    {detail ? (
                                        <span className="ml-auto text-xs font-normal" style={{ color: theme.node.muted }}>
                                            详情
                                        </span>
                                    ) : null}
                                </div>
                                <div className="mt-2 text-sm leading-6" style={{ color: theme.node.text }}>
                                    {summary}
                                </div>
                            </div>
                        </div>
                    </summary>
                    {detail ? <AgentDetailBlock detail={detail} theme={theme} /> : null}
                </details>
                {onReject || onApprove ? (
                    <div className="mt-4 grid grid-cols-2 gap-2">
                        <Button danger className="!h-9" icon={<XCircle className="size-4" />} onClick={() => onReject?.()}>
                            拒绝执行
                        </Button>
                        <Button className="!h-9" icon={<CheckCircle2 className="size-4" />} style={{ borderColor: "rgba(22,163,74,.42)", color: "#16a34a", background: "transparent" }} onClick={() => onApprove?.()}>
                            批准执行
                        </Button>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function AgentToolCard({ title, text, detail, theme }: { title: string; text: string; detail?: unknown; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const state = toolCardState(title, text, detail);
    return (
        <details className="min-w-0 flex-1 rounded-xl border px-4 py-3.5 text-left" style={{ borderColor: theme.node.stroke, background: "transparent", color: theme.node.text }}>
            <summary className="cursor-pointer list-none">
                <div className="flex items-start gap-3">
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border" style={{ borderColor: state.softBorder, color: state.color, background: state.softBg }}>
                        {state.icon}
                    </span>
                    <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-5">
                            <span className="min-w-0 truncate">{title}</span>
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium" style={{ borderColor: state.softBorder, color: state.color, background: state.softBg }}>
                                {state.label}
                            </span>
                            {detail ? (
                                <span className="ml-auto text-xs font-normal" style={{ color: theme.node.muted }}>
                                    详情
                                </span>
                            ) : null}
                        </div>
                        <div className="mt-2 text-sm leading-6" style={{ color: state.isError ? state.color : theme.node.muted }}>
                            {text}
                        </div>
                    </div>
                </div>
            </summary>
            {detail ? <AgentDetailBlock detail={detail} theme={theme} /> : null}
        </details>
    );
}

export function AgentWorkingMessage({ theme, stage }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes]; stage: CanvasAgentRunStage }) {
    const steps = canvasAgentProgressSteps(stage);
    return (
        <div className="flex items-start gap-3" aria-live="polite">
            <AgentAvatar theme={theme} />
            <div className="min-w-0 w-[340px] max-w-[86%] rounded-xl border p-4" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                <div className="text-sm font-semibold">{stage.text}</div>
                <div className="mt-3 space-y-2">
                    {steps.map((step) => (
                        <div key={step.key} className="flex items-center gap-2 text-xs" style={{ color: step.status === "pending" ? theme.node.muted : theme.node.text, opacity: step.status === "pending" ? 0.58 : 1 }}>
                            {step.status === "completed" ? <Check className="size-3.5 shrink-0 text-emerald-500" /> : null}
                            {step.status === "running" ? <LoaderCircle className="size-3.5 shrink-0 animate-spin text-sky-500" /> : null}
                            {step.status === "paused" ? <Pause className="size-3.5 shrink-0 text-amber-500" /> : null}
                            {step.status === "pending" ? <Circle className="size-3.5 shrink-0" /> : null}
                            <span>{step.label}</span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

const EMPTY_MENTION_ASSETS: CanvasAgentMentionAsset[] = [];
const EMPTY_REFERENCE_IDS: string[] = [];

export function AgentChatComposer({
    prompt,
    attachments = [],
    mentionAssets = EMPTY_MENTION_ASSETS,
    selectedReferenceIds = EMPTY_REFERENCE_IDS,
    disabled,
    sending,
    placeholder,
    theme,
    onPromptChange,
    onSubmit,
    onAddFiles,
    onRemoveAttachment,
    onRetryAttachment,
    onSelectReference,
    onRemoveReference,
    beforeInput,
    left,
    running,
    stopping,
    onStop,
}: {
    prompt: string;
    attachments?: CanvasAgentChatAttachment[];
    mentionAssets?: CanvasAgentMentionAsset[];
    selectedReferenceIds?: string[];
    disabled?: boolean;
    sending?: boolean;
    placeholder: string;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onPromptChange: (value: string) => void;
    onSubmit: () => void;
    onAddFiles?: (files: FileList | File[] | null) => void | Promise<void>;
    onRemoveAttachment?: (id: string) => void;
    onRetryAttachment?: (id: string) => void;
    onSelectReference?: (id: string) => void;
    onRemoveReference?: (id: string) => void;
    beforeInput?: ReactNode;
    left?: ReactNode;
    /** 本对话有 run 在跑：发送键在输入为空（或这一阶段不能插话）时变成停止键 */
    running?: boolean;
    stopping?: boolean;
    onStop?: () => void;
}) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const caretRef = useRef(0);
    const mentionBlurTimeoutRef = useRef<number | null>(null);
    const mentionHighlightRef = useRef<HTMLDivElement>(null);
    const [isDragActive, setIsDragActive] = useState(false);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);
    const uploading = attachments.some((item) => item.status === "uploading");
    const hasFailedUpload = attachments.some((item) => item.status === "failed");
    const canSubmit = !disabled && !sending && !uploading && !hasFailedUpload && Boolean(prompt.trim() || attachments.length);
    /* 运行中：没写东西或这一阶段不能插话时，发送键就是停止键；写了补充要求时仍是发送（插话） */
    const showStop = Boolean(running && onStop && (sending || !prompt.trim()));
    /* 运行中的插话只发文字：这时不接收新的参考图 */
    const attachLocked = Boolean(sending || running || disabled);
    const composition = useAgentInputComposition();
    useAutoGrowTextarea(textareaRef, prompt, COMPOSER_MIN_HEIGHT, COMPOSER_MAX_HEIGHT);
    const mentionCandidates = useMemo(() => canvasAgentMentionCandidates(mentionAssets, mentionQuery || ""), [mentionAssets, mentionQuery]);
    const mentionAssetsById = useMemo(() => new Map(mentionAssets.map((asset) => [asset.id, asset])), [mentionAssets]);
    const referenceAliases = useMemo(() => canvasAgentReferenceAliases(mentionAssets, selectedReferenceIds), [mentionAssets, selectedReferenceIds]);
    const mentionSegments = useMemo(() => canvasAgentMentionSegments(prompt, referenceAliases), [prompt, referenceAliases]);
    const hasMentionReferences = mentionSegments.some((segment) => segment.referenced);
    useEffect(
        () => () => {
            if (mentionBlurTimeoutRef.current !== null) window.clearTimeout(mentionBlurTimeoutRef.current);
        },
        [],
    );
    const closeMention = () => {
        if (mentionBlurTimeoutRef.current !== null) window.clearTimeout(mentionBlurTimeoutRef.current);
        mentionBlurTimeoutRef.current = null;
        setMentionQuery(null);
    };
    const updateComposerValue = (value: string, cursor: number) => {
        caretRef.current = cursor;
        onPromptChange(value);
        setMentionQuery(canvasAgentMentionAtCursor(value, cursor)?.query ?? null);
    };
    const updateMentionCursor = (value: string, cursor: number) => {
        caretRef.current = cursor;
        setMentionQuery(canvasAgentMentionAtCursor(value, cursor)?.query ?? null);
    };
    const focusComposerAt = (cursor: number) => {
        window.requestAnimationFrame(() => {
            textareaRef.current?.focus();
            textareaRef.current?.setSelectionRange(cursor, cursor);
        });
    };
    const selectMentionAsset = (asset: CanvasAgentMentionAsset) => {
        const nextReferenceIds = selectedReferenceIds.includes(asset.id) ? selectedReferenceIds : [...selectedReferenceIds, asset.id];
        const alias = canvasAgentReferenceAliases(mentionAssets, nextReferenceIds).get(asset.id);
        if (!alias) return;
        const result = replaceCanvasAgentMention(prompt, caretRef.current, alias);
        onSelectReference?.(asset.id);
        onPromptChange(result.value);
        closeMention();
        focusComposerAt(result.cursor);
    };
    const removeMentionReference = (nodeId: string, cursor: number) => {
        const nextReferenceIds = selectedReferenceIds.filter((id) => id !== nodeId);
        const nextPrompt = remapCanvasAgentReferences(prompt, mentionAssets, selectedReferenceIds, nextReferenceIds);
        onPromptChange(nextPrompt);
        onRemoveReference?.(nodeId);
        closeMention();
        focusComposerAt(Math.min(cursor, nextPrompt.length));
    };
    const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!onAddFiles || attachLocked || !preventFileDragEvent(event)) return;
        setIsDragActive(true);
    };
    const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!onAddFiles || !preventFileDragEvent(event) || !leftDropTarget(event)) return;
        setIsDragActive(false);
    };
    const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
        if (!onAddFiles || attachLocked || !preventFileDragEvent(event)) return;
        setIsDragActive(false);
        const images = droppedFiles(event, (file) => file.type.startsWith("image/"));
        if (!images.length) return;
        void onAddFiles(images);
    };
    const attachLabel = uploading ? "正在上传图片" : attachLocked && running ? "这一轮结束后再添加参考图" : attachments.length ? "继续添加参考图" : "添加参考图（也可粘贴或拖入）";
    return (
        <div data-canvas-agent-composer className="px-3 pb-3 pt-1.5" onWheelCapture={(event) => event.stopPropagation()}>
            <div
                data-drag-active={isDragActive ? "true" : undefined}
                data-running={running ? "true" : undefined}
                className="canvas-agent-composer-card relative rounded-[20px] border px-3 pb-2 pt-2.5"
                style={{ background: theme.toolbar.panel, borderColor: isDragActive ? BRAND_COLOR : theme.node.stroke }}
                onDragEnter={handleDragOver}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onMouseDown={(event) => {
                    /* 点卡片空白处（不是按钮 / 缩略图）把焦点交给输入框，整张卡都像一个输入框 */
                    if (event.target === event.currentTarget) {
                        event.preventDefault();
                        textareaRef.current?.focus();
                    }
                }}
            >
                {beforeInput}
                {onAddFiles ? (
                    <input
                        ref={fileInputRef}
                        hidden
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={(event) => {
                            void onAddFiles(event.target.files);
                            event.target.value = "";
                        }}
                    />
                ) : null}
                <div className="flex min-w-0 flex-col gap-2" data-canvas-agent-input-row>
                    {attachments.length ? (
                        <div className="hide-scrollbar flex w-full items-start gap-2 overflow-x-auto overflow-y-hidden px-0.5 pt-1" aria-label="本轮参考素材" aria-live="polite">
                            {attachments.map((item) => (
                                <div
                                    key={item.id}
                                    data-canvas-agent-attachment={item.status || "ready"}
                                    className="group relative size-12 shrink-0 overflow-visible rounded-xl border"
                                    style={{ borderColor: item.status === "failed" ? theme.node.danger : theme.node.stroke, background: theme.node.fill }}
                                    title={item.error || item.name}
                                >
                                    <div className="size-full overflow-hidden rounded-[11px]">
                                        {item.type === "video" ? (
                                            <>
                                                <video src={item.url} muted playsInline preload="metadata" aria-label={item.name} className="pointer-events-none size-full object-cover" />
                                                <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/10 text-white">
                                                    <Play className="size-3.5 fill-current" />
                                                </span>
                                            </>
                                        ) : (
                                            <img src={imagePreviewUrl(item.url, 256)} alt={item.name} className="size-full object-cover" />
                                        )}
                                    </div>
                                    {item.label ? <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1 py-0.5 text-[9px] font-medium leading-none text-white">{item.label}</span> : null}
                                    {item.status === "uploading" ? (
                                        <span className="absolute inset-0 grid place-items-center rounded-[11px] bg-black/50 text-white" role="status" aria-label={`${item.name} 上传中`}>
                                            <LoaderCircle className="size-4 animate-spin" />
                                        </span>
                                    ) : null}
                                    {item.status === "failed" && onRetryAttachment ? (
                                        <button
                                            type="button"
                                            className="absolute inset-0 grid place-items-center rounded-[11px] bg-black/55 text-white transition hover:bg-black/65"
                                            onClick={() => onRetryAttachment(item.id)}
                                            aria-label={`重试上传图片：${item.name}`}
                                        >
                                            <RotateCcw className="size-4" />
                                        </button>
                                    ) : null}
                                    {onRemoveAttachment && item.status !== "uploading" ? (
                                        <button
                                            type="button"
                                            className="group/remove absolute -right-1.5 -top-1.5 z-10 flex size-7 items-start justify-end rounded-full bg-transparent p-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
                                            style={
                                                {
                                                    "--remove-surface": theme.node.removeSurface,
                                                    "--remove-border": theme.node.removeBorder,
                                                    "--remove-text": theme.node.removeText,
                                                    "--remove-hover-surface": theme.node.dangerSurface,
                                                    "--remove-hover-border": theme.node.dangerBorder,
                                                    "--remove-hover-text": theme.node.danger,
                                                    outlineColor: theme.node.dangerBorder,
                                                } as React.CSSProperties
                                            }
                                            onClick={() => onRemoveAttachment(item.id)}
                                            aria-label={`移除参考素材：${item.name}`}
                                        >
                                            <span className="grid size-[18px] place-items-center rounded-full border border-[var(--remove-border)] bg-[var(--remove-surface)] text-[var(--remove-text)] opacity-95 shadow-[0_1px_5px_rgba(15,23,42,.14)] backdrop-blur-md transition-[background-color,border-color,color,box-shadow,opacity,transform] duration-150 group-hover/remove:scale-105 group-hover/remove:border-[var(--remove-hover-border)] group-hover/remove:bg-[var(--remove-hover-surface)] group-hover/remove:text-[var(--remove-hover-text)] group-hover/remove:opacity-100 group-focus-visible/remove:border-[var(--remove-hover-border)] group-focus-visible/remove:bg-[var(--remove-hover-surface)] group-focus-visible/remove:text-[var(--remove-hover-text)] group-focus-visible/remove:opacity-100">
                                                <X className="size-2.5" strokeWidth={2.25} aria-hidden="true" />
                                            </span>
                                        </button>
                                    ) : null}
                                </div>
                            ))}
                        </div>
                    ) : null}
                    <Popover
                        trigger={[]}
                        placement="topLeft"
                        arrow={false}
                        open={mentionQuery !== null}
                        onOpenChange={(open) => {
                            if (!open) closeMention();
                        }}
                        styles={{ container: { padding: 0, borderRadius: 12, overflow: "hidden", background: theme.node.panel, border: `1px solid ${theme.toolbar.border}` } }}
                        content={<CanvasAgentMentionPicker assets={mentionCandidates} selectedNodeIds={selectedReferenceIds} theme={theme} onSelect={selectMentionAsset} />}
                    >
                        <div className="relative min-w-0 w-full">
                            {hasMentionReferences ? <CanvasAgentMentionPreview segments={mentionSegments} assetsById={mentionAssetsById} previewRef={mentionHighlightRef} scrollTop={textareaRef.current?.scrollTop || 0} theme={theme} /> : null}
                            <textarea
                                ref={textareaRef}
                                rows={1}
                                value={prompt}
                                disabled={disabled}
                                aria-label="给 Agent 的消息"
                                data-canvas-agent-textarea
                                enterKeyHint="send"
                                onCompositionStart={composition.onCompositionStart}
                                onCompositionEnd={composition.onCompositionEnd}
                                onFocus={() => {
                                    if (mentionBlurTimeoutRef.current !== null) window.clearTimeout(mentionBlurTimeoutRef.current);
                                    mentionBlurTimeoutRef.current = null;
                                }}
                                onBlur={() => {
                                    if (mentionBlurTimeoutRef.current !== null) window.clearTimeout(mentionBlurTimeoutRef.current);
                                    mentionBlurTimeoutRef.current = window.setTimeout(() => {
                                        mentionBlurTimeoutRef.current = null;
                                        setMentionQuery(null);
                                    }, 120);
                                }}
                                onChange={(event) => updateComposerValue(event.target.value, event.target.selectionStart)}
                                onClick={(event) => updateMentionCursor(event.currentTarget.value, event.currentTarget.selectionStart)}
                                onKeyUp={(event) => {
                                    if (["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) return;
                                    updateMentionCursor(event.currentTarget.value, event.currentTarget.selectionStart);
                                }}
                                onScroll={(event) => {
                                    if (mentionHighlightRef.current) mentionHighlightRef.current.style.transform = `translate3d(0, -${event.currentTarget.scrollTop}px, 0)`;
                                }}
                                onPaste={(event) => {
                                    if (!onAddFiles || attachLocked) return;
                                    const images = clipboardImageFiles(event.clipboardData);
                                    if (!images.length) return;
                                    event.preventDefault();
                                    void onAddFiles(images);
                                }}
                                onKeyDown={(event) => {
                                    if ((event.key === "Backspace" || event.key === "Delete") && onRemoveReference) {
                                        const deletion = canvasAgentMentionDeletionAtKey(prompt, event.currentTarget.selectionStart, event.currentTarget.selectionEnd, event.key, referenceAliases);
                                        if (deletion) {
                                            event.preventDefault();
                                            removeMentionReference(deletion.nodeId, deletion.cursor);
                                            return;
                                        }
                                    }
                                    if (event.key === "Escape" && mentionQuery !== null) {
                                        event.preventDefault();
                                        closeMention();
                                        return;
                                    }
                                    if (composition.keyAction(event) !== "submit") return;
                                    event.preventDefault();
                                    if (mentionQuery !== null && mentionCandidates.length) {
                                        selectMentionAsset(mentionCandidates[0]);
                                        return;
                                    }
                                    if (canSubmit) void onSubmit();
                                }}
                                className="thin-scrollbar relative z-[1] block w-full resize-none border-0 bg-transparent px-1 py-1 text-[14.5px] leading-6 outline-none placeholder:opacity-60 disabled:cursor-not-allowed"
                                style={{ color: theme.node.text, caretColor: theme.node.text, minHeight: COMPOSER_MIN_HEIGHT, maxHeight: COMPOSER_MAX_HEIGHT }}
                                placeholder={placeholder}
                            />
                        </div>
                    </Popover>
                </div>
                {isDragActive ? (
                    <div className="pointer-events-none absolute inset-1 z-[2] grid place-items-center rounded-2xl border border-dashed text-[12.5px] font-medium" style={{ borderColor: BRAND_COLOR, color: BRAND_COLOR, background: "rgba(226,103,31,.06)" }}>
                        松开即可添加参考图
                    </div>
                ) : null}
                <div className="mt-1 flex h-8 min-w-0 items-center gap-1" data-canvas-agent-toolbar>
                    {/* 参考素材入口固定在输入卡左下角 */}
                    {onAddFiles ? (
                        <Tooltip title={attachLabel}>
                            <button
                                type="button"
                                className="canvas-agent-composer-icon grid size-8 shrink-0 place-items-center rounded-[10px] transition disabled:cursor-not-allowed disabled:opacity-40"
                                disabled={attachLocked}
                                style={{ color: theme.node.muted }}
                                onClick={() => fileInputRef.current?.click()}
                                aria-label={uploading ? "正在上传图片" : attachments.length ? "继续添加参考素材" : "添加参考素材"}
                            >
                                {uploading ? <LoaderCircle className="size-4 animate-spin" /> : <ImagePlus className="size-[17px]" strokeWidth={1.8} />}
                            </button>
                        </Tooltip>
                    ) : null}
                    <div className="min-w-0 flex-1 overflow-hidden">{left}</div>
                    {showStop ? (
                        <Tooltip title={sending ? "停止这一轮" : "停止（输入文字可补充要求）"}>
                            <button
                                type="button"
                                data-canvas-agent-stop
                                className="canvas-agent-stop grid size-8 shrink-0 place-items-center rounded-full text-white transition hover:opacity-85 disabled:opacity-50"
                                style={{ background: theme.node.text }}
                                disabled={stopping}
                                onClick={() => onStop?.()}
                                aria-label="停止"
                            >
                                {stopping ? <LoaderCircle className="size-4 animate-spin" style={{ color: theme.toolbar.panel }} /> : <Square className="size-3 fill-current" style={{ color: theme.toolbar.panel }} />}
                            </button>
                        </Tooltip>
                    ) : (
                        <button
                            type="button"
                            data-canvas-agent-send={canSubmit ? "ready" : "idle"}
                            className="canvas-agent-send grid size-8 shrink-0 place-items-center rounded-full transition disabled:cursor-not-allowed"
                            style={canSubmit ? { background: BRAND_COLOR, color: "#fff", boxShadow: "0 6px 16px -8px rgba(226,103,31,.9)" } : { background: theme.node.fill, color: theme.node.muted }}
                            aria-label={running ? "发送补充要求" : "发送"}
                            disabled={!canSubmit}
                            onClick={() => void onSubmit()}
                        >
                            {sending && !running ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" strokeWidth={2.2} />}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}

const BRAND_COLOR = "#e2671f";

/** 输入框占位文字随场景变化：新需求 / 回答提问 / 规划中补充要求 / 生成中只能停止 / 等确认。 */
export function canvasAgentComposerPlaceholder({
    running,
    canSteer,
    answering,
    awaitingConfirmation,
    destructive,
    budget,
}: {
    running?: boolean;
    canSteer?: boolean;
    answering?: boolean;
    awaitingConfirmation?: boolean;
    /** 等待确认的是删除 / 覆盖节点，而不是报价 */
    destructive?: boolean;
    /** 等待确认的是「超出本次预算」（预算卡先于删除卡出现） */
    budget?: boolean;
}) {
    if (!running) return "描述你想在画布上做什么，Shift+Enter 换行";
    if (awaitingConfirmation && budget) return "预计花费超出本次预算：在上面选继续或取消，也可以点停止";
    if (awaitingConfirmation && destructive) return "先确认上面要删除或覆盖的节点，或点停止取消这一轮";
    if (awaitingConfirmation) return "先确认上面的报价，或点停止取消这一轮";
    if (answering) return "直接写下你的回答，或补充要求";
    if (canSteer) return "补充要求，Agent 会在下一步读到";
    return "正在生成中，可以随时停止";
}
const COMPOSER_MIN_HEIGHT = 32;
const COMPOSER_MAX_HEIGHT = 200;

export function AgentPanelTabs<T extends string>({
    value,
    items,
    theme,
    right,
    onChange,
}: {
    value: T;
    items: { value: T; label: string; icon?: ReactNode; count?: number }[];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    right?: ReactNode;
    onChange: (value: T) => void;
}) {
    return (
        <div className="px-3">
            <div className="flex min-h-10 items-center justify-between gap-2">
                <nav className="thin-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Agent 面板">
                    {items.map((item) => (
                        <button
                            key={item.value}
                            type="button"
                            role="tab"
                            aria-selected={value === item.value}
                            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition ${value === item.value ? "font-medium" : "opacity-55 hover:opacity-90"}`}
                            style={value === item.value ? { background: theme.toolbar.itemHover, color: theme.node.text } : { color: theme.node.muted }}
                            onClick={() => onChange(item.value)}
                        >
                            {item.icon}
                            {item.label}
                            {item.count ? ` ${item.count}` : ""}
                        </button>
                    ))}
                </nav>
                {right ? <div className="flex shrink-0 items-center gap-2">{right}</div> : null}
            </div>
        </div>
    );
}

function AgentDetailBlock({ detail, theme }: { detail: unknown; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    return (
        <pre className="thin-scrollbar mt-3 max-h-64 overflow-auto rounded-lg border p-3 text-[11px] leading-4" style={{ borderColor: theme.node.stroke, background: theme.toolbar.panel, color: theme.node.muted }}>
            {JSON.stringify(detail, null, 2)}
        </pre>
    );
}

function AgentAvatar({ theme }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const site = usePublicSessionStore((state) => state.payload?.settings?.site) || { title: DEFAULT_SITE_TITLE, logoUrl: "/logo.svg" };
    return (
        <span className="grid size-8 shrink-0 place-items-center" role="img" aria-label={`${resolveSiteTitle(site.title)} Agent`} style={{ color: theme.node.text }}>
            <SiteLogo logoUrl={site.logoUrl} className="size-5" />
        </span>
    );
}

function AgentMessageAttachments({ attachments, align = "start" }: { attachments: CanvasAgentChatAttachment[]; align?: "start" | "end" }) {
    return (
        <div className={`mb-2 flex flex-wrap gap-1.5 ${align === "end" ? "justify-end" : "justify-start"}`}>
            {attachments.map((item) => (
                <AgentMediaPreview key={item.id} type={item.type || "image"} url={item.url} title={item.name} className="size-12 rounded-lg" />
            ))}
        </div>
    );
}

function toolCardState(title: string, text: string, detail?: unknown) {
    const raw = `${title} ${text} ${normalizeText(objectField(detail, "error"))}`;
    const lower = raw.toLowerCase();
    const tool = String(objectField(detail, "name") || objectField(detail, "tool") || "");
    if (objectField(detail, "status") === "noop" || /未生效|无需|没有找到|没有.*可|已存在/.test(raw))
        return { label: "未生效", color: "#d97706", softBorder: "rgba(217,119,6,.22)", softBg: "rgba(217,119,6,.04)", icon: <CircleAlert className="size-4" />, isError: false };
    if (/拒绝|取消/.test(raw) || lower.includes("rejected")) return { label: "拒绝执行", color: "#dc2626", softBorder: "rgba(220,38,38,.20)", softBg: "rgba(220,38,38,.04)", icon: <XCircle className="size-4" />, isError: true };
    if (/失败|错误/.test(raw) || lower.includes("failed") || lower.includes("error")) return { label: "执行失败", color: "#dc2626", softBorder: "rgba(220,38,38,.20)", softBg: "rgba(220,38,38,.04)", icon: <XCircle className="size-4" />, isError: true };
    if (/完成|成功/.test(raw) || lower.includes("completed") || lower.includes("succeeded"))
        return { label: tool === "canvas_apply_ops" || /画布操作/.test(title) ? "已批准执行" : "执行完成", color: "#16a34a", softBorder: "rgba(22,163,74,.20)", softBg: "rgba(22,163,74,.04)", icon: <CheckCircle2 className="size-4" />, isError: false };
    return { label: "工具调用", color: "#2563eb", softBorder: "rgba(37,99,235,.20)", softBg: "rgba(37,99,235,.04)", icon: <Wrench className="size-4" />, isError: false };
}

function normalizeText(value: unknown) {
    if (typeof value === "string") return value.trim();
    if (value instanceof Error) return value.message;
    if (value == null) return "";
    return JSON.stringify(value, null, 2);
}

function objectField(value: unknown, key: string) {
    return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

/** 失败消息上的可重试 run（重试按钮用） */
function messageRetryRunId(detail: unknown) {
    return objectField(detail, "runId");
}

function objectStringArray(value: unknown, key: string) {
    const field = objectField(value, key);
    return Array.isArray(field) ? field.filter((item): item is string => typeof item === "string" && Boolean(item)) : [];
}

/** 收起时的思考摘要：最后一句非空内容，过长截尾。 */
export function canvasAgentThinkingPreview(thinking: string, max = 48) {
    const lines = thinking
        .split(/\n+|(?<=[。！？.!?])\s+/u)
        .map((line) => line.trim())
        .filter(Boolean);
    const last = lines.at(-1) || "";
    return last.length > max ? `${last.slice(0, max)}…` : last;
}

/**
 * 结果卡：图片/视频两列网格（单张时占满一行），文本给标题 + 正文摘要 + 复制，音频给播放器；
 * 每张卡都能点回画布定位，生成中 / 失败直接在卡上显示状态。
 */
export function AgentResultCards({
    cards,
    completed,
    theme,
    onLocateNode,
    header: headerOverride,
}: {
    cards: CanvasAgentResultCard[];
    completed?: number;
    /** false：不显示「生成结果 · N 项」标题行（时间线任务卡里已有标题） */
    header?: false;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onLocateNode?: (nodeId: string) => void;
}) {
    const media = cards.filter((card) => card.kind === "image" || card.kind === "video");
    const others = cards.filter((card) => card.kind === "text" || card.kind === "audio");
    const failed = cards.filter((card) => card.status === "error").length;
    const muted = theme.node.muted;
    const header = completed !== undefined ? `已完成 ${completed} 项${failed ? ` · ${failed} 项失败` : ""}` : `生成结果 · ${cards.length} 项`;
    return (
        <div className="mt-1 flex flex-col gap-2" data-agent-result-cards>
            {headerOverride === false ? null : (
                <div className="text-[12px]" style={{ color: muted }}>
                    {header}
                </div>
            )}
            {media.length ? (
                <div className={`grid gap-2 ${media.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
                    {media.map((card) => (
                        <div key={card.nodeId} className="group/card relative overflow-hidden rounded-xl border" style={{ borderColor: theme.node.stroke, background: theme.node.panel }} data-agent-result-card={card.kind}>
                            <button
                                type="button"
                                className={`block w-full ${media.length === 1 ? "h-52" : "h-32"} focus-visible:outline focus-visible:outline-2`}
                                onClick={() => onLocateNode?.(card.nodeId)}
                                aria-label={`在画布中定位：${card.title || "生成结果"}`}
                            >
                                {card.status === "ready" && card.url ? (
                                    card.kind === "video" ? (
                                        <video src={card.url} muted playsInline preload="metadata" className="size-full object-cover" aria-hidden="true" />
                                    ) : (
                                        <img src={imagePreviewUrl(card.url, 512)} alt="" className="size-full object-cover" loading="lazy" draggable={false} />
                                    )
                                ) : (
                                    <span className="grid size-full place-items-center text-[12px]" style={{ color: card.status === "error" ? "#dc2626" : muted }}>
                                        {card.status === "error" ? (
                                            <span className="inline-flex items-center gap-1">
                                                <XCircle className="size-3.5" />
                                                生成失败
                                            </span>
                                        ) : (
                                            <span className="inline-flex items-center gap-1">
                                                <LoaderCircle className="size-3.5 animate-spin" />
                                                生成中
                                            </span>
                                        )}
                                    </span>
                                )}
                            </button>
                            <div className="flex min-w-0 items-center gap-1 px-2.5 py-1.5 text-[12px]" style={{ color: theme.node.text }}>
                                <span className="min-w-0 flex-1 truncate">{card.title || "生成结果"}</span>
                                {card.status === "ready" && card.url ? (
                                    <a href={card.url} download target="_blank" rel="noreferrer" className="grid size-6 shrink-0 place-items-center rounded-md opacity-60 transition hover:opacity-100" aria-label={`下载：${card.title || "生成结果"}`}>
                                        <Download className="size-3.5" />
                                    </a>
                                ) : null}
                            </div>
                        </div>
                    ))}
                </div>
            ) : null}
            {others.map((card) =>
                card.kind === "text" ? (
                    <AgentTextResultCard key={card.nodeId} card={card} theme={theme} onLocateNode={onLocateNode} />
                ) : (
                    <div key={card.nodeId} className="flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-[12.5px]" style={{ borderColor: theme.node.stroke, background: theme.node.panel }} data-agent-result-card="audio">
                        <Music className="size-4 shrink-0 opacity-70" />
                        <span className="min-w-0 truncate">{card.title || "音频"}</span>
                        {card.status === "ready" && card.url ? <audio src={card.url} controls preload="none" className="h-8 min-w-0 flex-1" /> : <span style={{ color: muted }}>{card.status === "error" ? "生成失败" : "生成中"}</span>}
                    </div>
                ),
            )}
        </div>
    );
}

function AgentTextResultCard({ card, theme, onLocateNode }: { card: CanvasAgentResultCard; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onLocateNode?: (nodeId: string) => void }) {
    const [copied, setCopied] = useState(false);
    return (
        <div className="min-w-0 rounded-xl border px-3 py-2.5" style={{ borderColor: theme.node.stroke, background: theme.node.panel }} data-agent-result-card="text">
            <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium" style={{ color: theme.node.text }}>
                <FileText className="size-3.5 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1 truncate">{card.title || "文本"}</span>
                {card.content ? (
                    <button
                        type="button"
                        className="grid size-6 shrink-0 place-items-center rounded-md opacity-60 transition hover:opacity-100"
                        onClick={() => {
                            void navigator.clipboard?.writeText(card.content || "").then(() => {
                                setCopied(true);
                                window.setTimeout(() => setCopied(false), 1200);
                            });
                        }}
                        aria-label={`复制：${card.title || "文本"}`}
                    >
                        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    </button>
                ) : null}
                <button type="button" className="grid size-6 shrink-0 place-items-center rounded-md opacity-60 transition hover:opacity-100" onClick={() => onLocateNode?.(card.nodeId)} aria-label={`在画布中定位：${card.title || "文本"}`}>
                    <Crosshair className="size-3.5" />
                </button>
            </div>
            <div className="mt-1.5 line-clamp-6 whitespace-pre-wrap break-words text-[13px] leading-[1.6]" style={{ color: card.status === "error" ? "#dc2626" : theme.node.text }}>
                {card.content ? plainResultText(card.content) : card.status === "error" ? "生成失败" : "生成中…"}
            </div>
        </div>
    );
}

/** 结果卡摘要只显示纯文本：去掉模型常带的 markdown 标记（**粗体**、# 标题、> 引用），完整内容在画布节点里 */
export function plainResultText(content: string) {
    return content
        .replace(/\*\*(.+?)\*\*/gsu, "$1")
        .replace(/^\s{0,3}#{1,6}\s+/gmu, "")
        .replace(/^\s{0,3}>\s?/gmu, "")
        .replace(/\*\*/gu, "")
        .trim();
}
