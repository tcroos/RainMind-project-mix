"use client";

import { useState } from "react";
import { Popover } from "antd";
import { LoaderCircle, Undo2, Wallet, Zap } from "lucide-react";

import type { canvasThemes } from "@/lib/canvas-theme";
import type { CreativeAgentBudgetConfirmation } from "@/services/api/creative";
import { CANVAS_AGENT_BUDGET_PRESETS, canvasAgentBudgetLabel, normalizeCanvasAgentBudget } from "./canvas-agent-budget";
import { formatCanvasAgentUsage, type CanvasAgentProcessUsage } from "./canvas-agent-process";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];
const BRAND = "#e2671f";
const WARN = "#b45309";

const points = (value: number) => String(Number(value.toFixed(2)));

/** 超出本次预算的确认卡：显示预计花费与预算，确认后继续执行，取消则结束本轮。 */
export function CanvasAgentBudgetConfirmCard({
    confirmation,
    theme,
    confirming,
    cancelling,
    error,
    onConfirm,
    onCancel,
}: {
    confirmation: CreativeAgentBudgetConfirmation;
    theme: Theme;
    confirming?: boolean;
    cancelling?: boolean;
    error?: string;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const busy = Boolean(confirming || cancelling);
    const over = Math.max(0, confirmation.estimatedPoints - confirmation.limitPoints);
    return (
        <section data-agent-budget-confirm className="min-w-0 rounded-xl border px-3 py-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }} aria-label="确认超出本次预算">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                <Wallet className="size-4" style={{ color: BRAND }} aria-hidden="true" />
                预计花费超出本次预算
            </div>
            <div className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
                <span style={{ color: theme.node.muted }}>预计花费</span>
                <span className="font-semibold tabular-nums">{points(confirmation.estimatedPoints)} 积分</span>
                <span style={{ color: theme.node.muted }}>本次预算</span>
                <span className="tabular-nums">{points(confirmation.limitPoints)} 积分</span>
                {confirmation.spentPoints > 0 ? (
                    <>
                        <span style={{ color: theme.node.muted }}>其中已花</span>
                        <span className="tabular-nums">{points(confirmation.spentPoints)} 积分（规划）</span>
                    </>
                ) : null}
            </div>
            <p className="mt-2 text-[12px] leading-5" style={{ color: WARN }}>
                超出 {points(over)} 积分。确认后按计划继续生成；取消则结束这一轮，规划已花的积分不退。
            </p>
            <div className="mt-3 flex items-center justify-end gap-2">
                <button type="button" className="h-8 rounded-lg px-3 text-[12.5px] transition hover:opacity-75 disabled:opacity-50" style={{ color: theme.node.muted }} disabled={busy} onClick={onCancel}>
                    {cancelling ? "正在取消…" : "取消"}
                </button>
                <button type="button" data-agent-budget-confirm-submit className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[12.5px] font-medium text-white transition hover:opacity-90 disabled:opacity-50" style={{ background: BRAND }} disabled={busy} onClick={onConfirm}>
                    {confirming ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    仍然继续
                </button>
            </div>
            {error ? <div className="mt-2 text-[12px] text-red-600">{error}</div> : null}
        </section>
    );
}

export type CanvasAgentRunUndoView = { revertedCount: number; conflicts: Array<{ title: string; reason: string }> };

const CONFLICT_REASON: Record<string, string> = { user_edited: "你之后改过", user_deleted: "你之后删掉了", occupied: "位置已被新节点占用" };

/**
 * 一轮 Agent 回答下面的一行：用量（tokens / 积分，估算时加「约」）+「撤销本次」。
 * 撤销后换成结果说明，用户之后改过而跳过的节点逐个列出。
 */
export function CanvasAgentRunFooter({
    usage,
    canUndo,
    undoing,
    undo,
    undoError,
    theme,
    onUndo,
}: {
    usage?: CanvasAgentProcessUsage;
    canUndo: boolean;
    undoing?: boolean;
    undo?: CanvasAgentRunUndoView;
    undoError?: string;
    theme: Theme;
    onUndo: () => void;
}) {
    const usageText = formatCanvasAgentUsage(usage);
    if (!usageText && !canUndo && !undo && !undoError) return null;
    return (
        <div data-agent-run-footer className="mt-1 space-y-1 pl-1 text-[11.5px]" style={{ color: theme.node.muted }}>
            <div className="flex min-w-0 items-center gap-2">
                {usageText ? (
                    <span data-agent-run-usage className="inline-flex min-w-0 flex-1 items-center gap-1 truncate tabular-nums" title={usage?.estimatedTokens ? "上游没有返回用量的部分按字数估算" : undefined}>
                        <Zap className="size-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{usageText}</span>
                    </span>
                ) : (
                    <span className="flex-1" />
                )}
                {canUndo && !undo ? (
                    <button type="button" data-agent-run-undo className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition hover:bg-black/5 hover:text-current disabled:opacity-50 dark:hover:bg-white/10" style={{ color: theme.node.text }} disabled={undoing} onClick={onUndo}>
                        {undoing ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : <Undo2 className="size-3" aria-hidden="true" />}
                        {undoing ? "正在撤销…" : "撤销本次"}
                    </button>
                ) : null}
            </div>
            {undo ? (
                <div data-agent-run-undone className="rounded-lg px-2 py-1.5" style={{ background: "rgba(127,127,127,0.08)" }}>
                    <div style={{ color: theme.node.text }}>{undo.revertedCount ? `已撤销本次改动，回退了 ${undo.revertedCount} 个节点` : "本次改动都已被你改过，没有可回退的节点"}</div>
                    {undo.conflicts.length ? (
                        <ul className="mt-1 space-y-0.5">
                            {undo.conflicts.slice(0, 6).map((item, index) => (
                                <li key={`${item.title}-${index}`} className="truncate">
                                    未撤销「{item.title}」：{CONFLICT_REASON[item.reason] || "已变化"}
                                </li>
                            ))}
                            {undo.conflicts.length > 6 ? <li>另有 {undo.conflicts.length - 6} 个节点未撤销</li> : null}
                        </ul>
                    ) : null}
                </div>
            ) : null}
            {undoError ? <div className="text-red-600">{undoError}</div> : null}
        </div>
    );
}

/** 对话的本次预算：面板标题栏上的一个小按钮，点开设本对话预算、或设为默认。 */
export function CanvasAgentBudgetControl({
    conversationBudget,
    defaultBudget,
    theme,
    onChange,
    onChangeDefault,
}: {
    conversationBudget: number | null | undefined;
    defaultBudget: number | undefined;
    theme: Theme;
    onChange: (value: number | null | undefined) => void;
    onChangeDefault: (value: number | undefined) => void;
}) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState("");
    const effective = conversationBudget === null ? undefined : normalizeCanvasAgentBudget(conversationBudget) ?? defaultBudget;
    const apply = (value: number | null | undefined, asDefault = false) => {
        onChange(value);
        if (asDefault) onChangeDefault(value ?? undefined);
        setOpen(false);
    };
    const custom = normalizeCanvasAgentBudget(draft);
    const chip = (label: string, active: boolean, onClick: () => void, key: string) => (
        <button key={key} type="button" className="h-7 min-w-0 rounded-md border px-0 text-[12px] tabular-nums transition hover:opacity-80" style={{ borderColor: active ? BRAND : theme.node.stroke, color: active ? BRAND : theme.node.text }} onClick={onClick}>
            {label}
        </button>
    );
    const content = (
        <div data-agent-budget-popover className="w-[248px] text-[12.5px]" style={{ color: theme.node.text }}>
            <div className="font-semibold">本次预算</div>
            <p className="mt-0.5 text-[11.5px] leading-[18px]" style={{ color: theme.node.muted }}>
                每轮规划后预计花费超出预算时，会先停下来请你确认。
            </p>
            <div className="mt-2 grid grid-cols-6 gap-1">
                {chip("不限", effective === undefined, () => apply(null), "none")}
                {CANVAS_AGENT_BUDGET_PRESETS.map((value) => chip(String(value), effective === value, () => apply(value), String(value)))}
            </div>
            <div className="mt-2 flex items-center gap-1.5">
                <input
                    aria-label="自定义预算积分"
                    inputMode="decimal"
                    placeholder="自定义积分"
                    className="h-7 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-[12px] outline-none"
                    style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value.replace(/[^\d.]/g, ""))}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && custom) apply(custom);
                    }}
                />
                <button type="button" className="h-7 rounded-md px-2.5 text-[12px] font-medium text-white disabled:opacity-40" style={{ background: BRAND }} disabled={!custom} onClick={() => apply(custom)}>
                    设定
                </button>
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-2 text-[11.5px]" style={{ color: theme.node.muted }}>
                <span className="truncate">默认：{defaultBudget ? `${defaultBudget} 积分` : "不限"}</span>
                <button type="button" className="shrink-0 rounded px-1 transition hover:opacity-75 disabled:opacity-40" style={{ color: theme.node.text }} disabled={effective === defaultBudget} onClick={() => apply(conversationBudget, true)}>
                    设为默认
                </button>
            </div>
            {conversationBudget !== undefined ? (
                <button type="button" className="mt-1 text-[11.5px] transition hover:opacity-75" style={{ color: theme.node.muted }} onClick={() => apply(undefined)}>
                    本对话改回跟随默认
                </button>
            ) : null}
        </div>
    );
    return (
        <Popover open={open} onOpenChange={setOpen} trigger="click" placement="bottomLeft" content={content} arrow={false}>
            <button type="button" data-agent-budget-trigger className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] tabular-nums transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: effective ? theme.node.text : theme.node.muted }} aria-label={`本次预算：${canvasAgentBudgetLabel(conversationBudget, defaultBudget)}`}>
                <Wallet className="size-3.5" aria-hidden="true" />
                {effective ? `预算 ${effective}` : "预算"}
            </button>
        </Popover>
    );
}
