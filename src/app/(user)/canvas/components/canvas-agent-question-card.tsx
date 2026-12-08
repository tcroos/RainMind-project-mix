"use client";

import { useEffect, useRef, useState } from "react";
import { CornerDownLeft, LoaderCircle, MessageCircleQuestion, Sparkles, Wand2 } from "lucide-react";

import type { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasAgentProcessQuestion, CanvasAgentQuestionAnswer, CanvasAgentQuestionChoice, CanvasAgentStoryboardShot } from "./canvas-agent-process";
import { useAgentInputComposition, useAutoGrowTextarea } from "./canvas-agent-input";
import { CanvasAgentStoryboardEditor } from "./canvas-agent-storyboard-editor";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];
const BRAND = "#e2671f";
export const CANVAS_AGENT_DELEGATE_LABEL = "你来定";
export const CANVAS_AGENT_AUTOPILOT_LABEL = "剩下的你定";

/** 题目的候选：结构化候选优先，旧形态的纯文本选项转成只有 label 的候选。 */
export function canvasAgentQuestionChoices(item: CanvasAgentProcessQuestion["questions"][number]): CanvasAgentQuestionChoice[] {
    if (item.choices?.length) return item.choices;
    return (item.options || []).map((label) => ({ label }));
}

/**
 * 把每题的选择整理成提交给服务端的回答：自填优先于选项；「你来定」= mode delegate；分镜卡交回编辑后的分镜；
 * 多选题把选中的候选用「、」连起来。空回答省略。
 */
export function canvasAgentQuestionAnswers(
    question: Pick<CanvasAgentProcessQuestion, "questions">,
    selected: Record<string, string | string[]>,
    custom: Record<string, string>,
    extra: { delegated?: Record<string, boolean>; shots?: Record<string, CanvasAgentStoryboardShot[]> } = {},
): CanvasAgentQuestionAnswer[] {
    return question.questions.flatMap((item): CanvasAgentQuestionAnswer[] => {
        const typed = (custom[item.id] || "").trim();
        const shots = item.shots?.length ? extra.shots?.[item.id] || item.shots : undefined;
        if (extra.delegated?.[item.id] && !typed) return [{ id: item.id, answer: CANVAS_AGENT_DELEGATE_LABEL, mode: "delegate" }];
        const picked = selected[item.id];
        const chosen = (Array.isArray(picked) ? picked : picked ? [picked] : []).map((value) => value.trim()).filter(Boolean);
        const answer = typed || chosen.join("、");
        if (shots?.length) return [{ id: item.id, answer: answer || "确认分镜", shots }];
        return answer ? [{ id: item.id, answer }] : [];
    });
}

/** 「剩下的你定」：每题都交给 Agent，并告诉它之后的阶段也不用再问。 */
export function canvasAgentAutopilotAnswers(question: Pick<CanvasAgentProcessQuestion, "questions">, shots: Record<string, CanvasAgentStoryboardShot[]> = {}): CanvasAgentQuestionAnswer[] {
    return question.questions.map((item) => ({ id: item.id, answer: CANVAS_AGENT_AUTOPILOT_LABEL, mode: "autopilot" as const, ...(item.shots?.length ? { shots: shots[item.id] || item.shots } : {}) }));
}

/** 剩余等待时间（分钟，向上取整）；没有截止时间时返回 undefined。 */
export function canvasAgentQuestionMinutesLeft(expiresAt: number | undefined, now: number) {
    if (!expiresAt || !Number.isFinite(expiresAt)) return undefined;
    return Math.max(0, Math.ceil((expiresAt - now) / 60_000));
}

/**
 * Agent 反问卡片：候选由模型根据对话现场生成（带一句说明、推荐标记）；每题始终有自由输入框和「你来定」；
 * 引导式视频创作的问题还提供「剩下的你定」（之后的阶段由 Agent 自主完成）。分镜阶段的问题渲染为可编辑分镜表。
 * 只有一道单选题时，点候选直接提交。规划在服务端原地等待；在输入框里直接发一段话也会被当作回答。
 */
export function CanvasAgentQuestionCard({
    question,
    theme,
    submitting,
    error,
    estimateShotPoints,
    onSubmit,
    onSkip,
}: {
    question: CanvasAgentProcessQuestion;
    theme: Theme;
    submitting?: "answer" | "skip";
    error?: string;
    /** 分镜卡：按时长估算一镜视频的积分（不传时只显示总时长）。 */
    estimateShotPoints?: (seconds: number) => number | undefined;
    onSubmit: (answers: CanvasAgentQuestionAnswer[]) => void;
    onSkip: () => void;
}) {
    const [selected, setSelected] = useState<Record<string, string[]>>({});
    const [custom, setCustom] = useState<Record<string, string>>({});
    const [delegated, setDelegated] = useState<Record<string, boolean>>({});
    const [shots, setShots] = useState<Record<string, CanvasAgentStoryboardShot[]>>({});
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        setSelected({});
        setCustom({});
        setDelegated({});
        setShots({});
    }, [question.id]);
    useEffect(() => {
        if (!question.expiresAt) return;
        const timer = window.setInterval(() => setNow(Date.now()), 15_000);
        return () => window.clearInterval(timer);
    }, [question.expiresAt]);
    const answers = canvasAgentQuestionAnswers(question, selected, custom, { delegated, shots });
    const minutesLeft = canvasAgentQuestionMinutesLeft(question.expiresAt, now);
    const busy = Boolean(submitting);
    const muted = theme.node.muted;
    const staged = question.questions.some((item) => item.stage);
    const stageLabel = question.questions.find((item) => item.stageLabel)?.stageLabel;
    const single = question.questions.length === 1 && !question.questions[0]!.multiSelect && !question.questions[0]!.shots?.length;
    const pick = (itemId: string, label: string, multi: boolean) => {
        if (single) {
            onSubmit([{ id: itemId, answer: label }]);
            return;
        }
        setSelected((current) => {
            const list = current[itemId] || [];
            const next = multi ? (list.includes(label) ? list.filter((value) => value !== label) : [...list, label]) : list[0] === label ? [] : [label];
            return { ...current, [itemId]: next };
        });
        setCustom((current) => ({ ...current, [itemId]: "" }));
        setDelegated((current) => ({ ...current, [itemId]: false }));
    };
    const delegate = (itemId: string) => {
        if (single) {
            onSubmit([{ id: itemId, answer: CANVAS_AGENT_DELEGATE_LABEL, mode: "delegate" }]);
            return;
        }
        setDelegated((current) => ({ ...current, [itemId]: !current[itemId] }));
        setSelected((current) => ({ ...current, [itemId]: [] }));
        setCustom((current) => ({ ...current, [itemId]: "" }));
    };
    const canSubmit = !busy && answers.length > 0;
    const cardRef = useRef<HTMLDivElement>(null);
    /* 自由输入里按 Enter：这一题写好了——都答完就提交整张卡，否则跳到下一道还没答的题 */
    const enterAnswer = (itemId: string) => {
        if (busy) return;
        const next = canvasAgentQuestionEnterTarget(question, answers, itemId);
        if (next === "stay") return;
        if (next === "submit") {
            if (answers.length) onSubmit(answers);
            return;
        }
        cardRef.current?.querySelector<HTMLTextAreaElement>(`[data-canvas-agent-question-input="${next}"]`)?.focus();
    };
    return (
        <div ref={cardRef} data-canvas-agent-question={question.id} data-staged={staged ? "true" : "false"} className="mt-2 rounded-xl border p-3 text-[13px] leading-5" style={{ borderColor: theme.node.stroke, color: theme.node.text, background: theme.node.panel }}>
            <div className="flex items-center gap-1.5 text-[12px]" style={{ color: muted }}>
                <MessageCircleQuestion className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{stageLabel ? `视频创作 · ${stageLabel}` : "Agent 想先确认几件事"}</span>
                {minutesLeft !== undefined ? <span className="shrink-0">{minutesLeft > 0 ? `${minutesLeft} 分钟内未回答将自行判断` : "即将自行判断"}</span> : null}
            </div>
            <div className="mt-2 flex flex-col gap-3.5">
                {question.questions.map((item, index) => {
                    const choices = canvasAgentQuestionChoices(item);
                    const rich = choices.some((choice) => choice.description);
                    const multi = Boolean(item.multiSelect);
                    const isDelegated = Boolean(delegated[item.id]) && !(custom[item.id] || "").trim();
                    return (
                        <div key={item.id} data-canvas-agent-question-item={item.id}>
                            <div className="font-medium">
                                {question.questions.length > 1 ? `${index + 1}. ` : ""}
                                {item.question}
                                {multi ? (
                                    <span className="ml-1 text-[11.5px] font-normal" style={{ color: muted }}>
                                        （可多选）
                                    </span>
                                ) : null}
                            </div>
                            {item.shots?.length ? (
                                <CanvasAgentStoryboardEditor shots={shots[item.id] || item.shots} theme={theme} disabled={busy} estimateShotPoints={estimateShotPoints} onChange={(next) => setShots((current) => ({ ...current, [item.id]: next }))} />
                            ) : null}
                            {choices.length ? (
                                <div className={rich ? "mt-2 flex flex-col gap-1.5" : "mt-1.5 flex flex-wrap gap-1.5"}>
                                    {choices.map((choice) => {
                                        const active = (selected[item.id] || []).includes(choice.label) && !(custom[item.id] || "").trim();
                                        return rich ? (
                                            <button
                                                key={choice.label}
                                                type="button"
                                                disabled={busy}
                                                data-canvas-agent-question-option={choice.label}
                                                data-recommended={choice.recommended ? "true" : undefined}
                                                aria-pressed={active}
                                                className="flex w-full min-w-0 flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition hover:border-[#e2671f] disabled:opacity-50"
                                                style={{ borderColor: active ? BRAND : theme.node.stroke, background: active ? "rgba(226,103,31,.07)" : undefined }}
                                                onClick={() => pick(item.id, choice.label, multi)}
                                            >
                                                <span className="flex w-full min-w-0 items-center gap-1.5">
                                                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium" style={{ color: active ? BRAND : theme.node.text }}>
                                                        {choice.label}
                                                    </span>
                                                    {choice.recommended ? <RecommendedBadge /> : null}
                                                </span>
                                                {choice.description ? (
                                                    <span className="mt-0.5 text-[12px] leading-[18px]" style={{ color: muted }}>
                                                        {choice.description}
                                                    </span>
                                                ) : null}
                                            </button>
                                        ) : (
                                            <button
                                                key={choice.label}
                                                type="button"
                                                disabled={busy}
                                                data-canvas-agent-question-option={choice.label}
                                                data-recommended={choice.recommended ? "true" : undefined}
                                                aria-pressed={active}
                                                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[12px] transition hover:opacity-80 disabled:opacity-50"
                                                style={{ borderColor: active ? BRAND : theme.node.stroke, color: active ? BRAND : theme.node.text, background: active ? "rgba(226,103,31,.08)" : undefined }}
                                                onClick={() => pick(item.id, choice.label, multi)}
                                            >
                                                {choice.label}
                                                {choice.recommended ? <RecommendedBadge compact /> : null}
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : null}
                            <div className="mt-1.5 flex items-start gap-1.5">
                                <QuestionFreeText
                                    itemId={item.id}
                                    value={custom[item.id] || ""}
                                    disabled={busy}
                                    placeholder={choices.length || item.shots?.length ? "或者写下你的想法" : "填写你的回答"}
                                    theme={theme}
                                    onChange={(value) => {
                                        setCustom((current) => ({ ...current, [item.id]: value }));
                                        if (value.trim()) setDelegated((current) => ({ ...current, [item.id]: false }));
                                    }}
                                    onEnter={() => enterAnswer(item.id)}
                                />
                                <button
                                    type="button"
                                    disabled={busy}
                                    data-canvas-agent-question-delegate={item.id}
                                    aria-pressed={isDelegated}
                                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[10px] border px-2.5 text-[12px] transition hover:opacity-80 disabled:opacity-50"
                                    style={{ borderColor: isDelegated ? BRAND : theme.node.stroke, color: isDelegated ? BRAND : muted, background: isDelegated ? "rgba(226,103,31,.08)" : undefined }}
                                    onClick={() => delegate(item.id)}
                                    title="这个问题交给 Agent 决定"
                                >
                                    <Wand2 className="size-3 shrink-0" aria-hidden="true" />
                                    {CANVAS_AGENT_DELEGATE_LABEL}
                                </button>
                            </div>
                        </div>
                    );
                })}
            </div>
            {error ? <div className="mt-2 text-[12px] text-[#dc2626]">{error}</div> : null}
            <div className="mt-3 flex items-center justify-end gap-2 text-[12px]">
                {staged ? (
                    <button
                        type="button"
                        disabled={busy}
                        className="mr-auto inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
                        style={{ color: muted }}
                        onClick={() => onSubmit(canvasAgentAutopilotAnswers(question, shots))}
                        data-canvas-agent-question-autopilot
                        title="之后的阶段都交给 Agent，不再提问（生成视频前仍会请你确认报价）"
                    >
                        <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                        {CANVAS_AGENT_AUTOPILOT_LABEL}
                    </button>
                ) : (
                    <button type="button" disabled={busy} className="rounded-md px-2 py-1 transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10" style={{ color: muted }} onClick={onSkip} data-canvas-agent-question-skip>
                        {submitting === "skip" ? <LoaderCircle className="inline size-3.5 animate-spin" /> : null} 让 Agent 自己判断
                    </button>
                )}
                <button
                    type="button"
                    disabled={!canSubmit}
                    className="rounded-md px-3 py-1 font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                    style={{ background: BRAND }}
                    onClick={() => onSubmit(answers)}
                    data-canvas-agent-question-submit
                >
                    {submitting === "answer" ? <LoaderCircle className="inline size-3.5 animate-spin" /> : null} {question.questions.some((item) => item.shots?.length) ? "确认分镜" : "回答"}
                </button>
            </div>
        </div>
    );
}

/** 自由输入 Enter 之后去哪：每道题都有回答就提交；这一题答了、还有别的没答就聚焦下一道；这一题还空着就不动。 */
export function canvasAgentQuestionEnterTarget(question: Pick<CanvasAgentProcessQuestion, "questions">, answers: Pick<CanvasAgentQuestionAnswer, "id">[], itemId: string): "submit" | "stay" | string {
    const answered = new Set(answers.map((item) => item.id));
    const ids = question.questions.map((item) => item.id);
    if (ids.every((id) => answered.has(id))) return "submit";
    if (!answered.has(itemId)) return "stay";
    const start = Math.max(0, ids.indexOf(itemId));
    return [...ids.slice(start + 1), ...ids.slice(0, start)].find((id) => !answered.has(id)) || "submit";
}

/** 提问卡里的自由回答：单行起步，随内容长到约五行后滚动；Enter 提交这一题，Shift+Enter 换行，输入法组字中不提交。 */
function QuestionFreeText({ itemId, value, disabled, placeholder, theme, onChange, onEnter }: { itemId: string; value: string; disabled?: boolean; placeholder: string; theme: Theme; onChange: (value: string) => void; onEnter: () => void }) {
    const ref = useRef<HTMLTextAreaElement>(null);
    const composition = useAgentInputComposition();
    useAutoGrowTextarea(ref, value, 32, 116);
    const filled = Boolean(value.trim());
    return (
        <div className="relative min-w-0 flex-1">
            <textarea
                ref={ref}
                rows={1}
                value={value}
                disabled={disabled}
                maxLength={500}
                placeholder={placeholder}
                enterKeyHint="done"
                aria-label={placeholder}
                data-canvas-agent-question-input={itemId}
                className="canvas-agent-inline-input thin-scrollbar block w-full resize-none rounded-[10px] border py-[5px] pl-2.5 pr-7 text-[12.5px] leading-5 outline-none placeholder:opacity-55 disabled:opacity-50"
                style={{ borderColor: filled ? "rgba(226,103,31,.45)" : theme.node.stroke, color: theme.node.text, background: theme.toolbar.panel }}
                onCompositionStart={composition.onCompositionStart}
                onCompositionEnd={composition.onCompositionEnd}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                    if (composition.keyAction(event) !== "submit") return;
                    event.preventDefault();
                    onEnter();
                }}
            />
            {filled ? <CornerDownLeft className="pointer-events-none absolute bottom-[9px] right-2.5 size-3" style={{ color: theme.node.muted }} aria-hidden="true" /> : null}
        </div>
    );
}

function RecommendedBadge({ compact }: { compact?: boolean }) {
    return (
        <span data-canvas-agent-question-recommended className={`shrink-0 rounded px-1 ${compact ? "text-[10px] leading-[14px]" : "text-[10.5px] leading-4"}`} style={{ color: BRAND, background: "rgba(226,103,31,.1)" }}>
            推荐
        </span>
    );
}
