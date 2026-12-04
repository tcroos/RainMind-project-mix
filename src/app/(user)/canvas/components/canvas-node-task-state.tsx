"use client";

import { useState } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";

import type { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasNodeData, CanvasNodeTaskState } from "../types";
import { canvasNodeFailureBillingLabel, deriveCanvasNodeTaskState } from "../[id]/canvas-node-task-state";
import { canvasErrorReportText, type CanvasUserError } from "../utils/canvas-user-error";

type TaskTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

function shortTaskId(taskId: string) {
    return taskId.length > 22 ? `${taskId.slice(0, 10)}…${taskId.slice(-8)}` : taskId;
}

/**
 * 失败/待确认节点上的「详情」：默认收起，只给用户看一句人话；展开后才露出原始错误和任务 ID，并可一键复制给管理员。
 */
export function CanvasNodeErrorDetails({ error, taskId, theme }: { error?: CanvasUserError; taskId?: string; theme: TaskTheme }) {
    const [open, setOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const raw = error?.hasDetails ? error.raw : "";
    if (!raw && !taskId) return null;
    return (
        <div className="pointer-events-auto flex w-full max-w-[280px] shrink-0 flex-col items-center gap-1" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <button
                type="button"
                data-canvas-error-details-toggle
                aria-expanded={open}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] transition hover:brightness-110"
                style={{ color: theme.node.muted }}
                onClick={(event) => {
                    event.stopPropagation();
                    setOpen((value) => !value);
                }}
            >
                详情
                <ChevronDown className={`size-3 transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
            {open ? (
                <div className="w-full rounded-md border px-2 py-1.5 text-left" style={{ borderColor: theme.node.stroke, background: theme.node.panel }} data-canvas-error-details>
                    {raw ? (
                        <div className="thin-scrollbar max-h-16 select-text overflow-y-auto break-all font-mono text-[10px] leading-4" style={{ color: theme.node.muted }} onWheel={(event) => event.stopPropagation()}>
                            {raw}
                        </div>
                    ) : null}
                    {taskId ? (
                        <div className="mt-1 truncate font-mono text-[10px]" style={{ color: theme.node.placeholder }} title={taskId}>
                            任务 ID {shortTaskId(taskId)}
                        </div>
                    ) : null}
                    <button
                        type="button"
                        className="mt-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] transition hover:brightness-110"
                        style={{ color: theme.node.text }}
                        onClick={async (event) => {
                            event.stopPropagation();
                            try {
                                await navigator.clipboard.writeText(error ? canvasErrorReportText(error, taskId) : `任务 ID：${taskId}`);
                                setCopied(true);
                                window.setTimeout(() => setCopied(false), 1200);
                            } catch {
                                setCopied(false);
                            }
                        }}
                    >
                        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                        {copied ? "已复制" : "复制错误信息"}
                    </button>
                </div>
            ) : null}
        </div>
    );
}

export function CanvasNodeTaskStateOverlay({ node, theme }: { node: CanvasNodeData; theme: TaskTheme }) {
    const task = deriveCanvasNodeTaskState(node.metadata);
    if (task?.status === "error") {
        const billingLabel = canvasNodeFailureBillingLabel(task);
        return billingLabel ? (
            <div
                className="pointer-events-none absolute bottom-2 right-2 z-20 rounded-full border px-2 py-1 text-[10px]"
                style={{ background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.muted }}
                data-canvas-task-state="error-billing"
            >
                {billingLabel}
            </div>
        ) : null;
    }
    if (!task || task.status !== "success" || task.power === undefined) return null;
    return (
        <div
            className="pointer-events-none absolute bottom-2 right-2 z-20 rounded-full border px-2 py-1 text-[10px]"
            style={{ background: theme.node.successSurface, borderColor: theme.node.successBorder, color: theme.node.successText }}
            data-canvas-task-state="success"
        >
            消耗 {task.power} 积分
        </div>
    );
}
