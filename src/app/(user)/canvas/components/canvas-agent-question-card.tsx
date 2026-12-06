"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, MessageCircleQuestion } from "lucide-react";

import type { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasAgentProcessQuestion } from "./canvas-agent-process";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

/** 把每题的选项 / 自填内容整理成提交给服务端的回答（自填优先于选项）。 */
export function canvasAgentQuestionAnswers(question: Pick<CanvasAgentProcessQuestion, "questions">, selected: Record<string, string>, custom: Record<string, string>) {
    return question.questions.flatMap((item) => {
        const answer = (custom[item.id] || "").trim() || (selected[item.id] || "").trim();
        return answer ? [{ id: item.id, answer }] : [];
    });
}

/** 剩余等待时间（分钟，向上取整）；没有截止时间时返回 undefined。 */
export function canvasAgentQuestionMinutesLeft(expiresAt: number | undefined, now: number) {
    if (!expiresAt || !Number.isFinite(expiresAt)) return undefined;
    return Math.max(0, Math.ceil((expiresAt - now) / 60_000));
}

/**
 * Agent 反问卡片：每题可点选项或自己填写；「让 Agent 自己判断」= 跳过。
 * 规划在服务端原地等待，提交后立即继续；在输入框里直接发一段话也会被当作回答。
 */
export function CanvasAgentQuestionCard({
    question,
    theme,
    submitting,
    error,
    onSubmit,
    onSkip,
}: {
    question: CanvasAgentProcessQuestion;
    theme: Theme;
    submitting?: "answer" | "skip";
    error?: string;
    onSubmit: (answers: Array<{ id: string; answer: string }>) => void;
    onSkip: () => void;
}) {
    const [selected, setSelected] = useState<Record<string, string>>({});
    const [custom, setCustom] = useState<Record<string, string>>({});
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        setSelected({});
        setCustom({});
    }, [question.id]);
    useEffect(() => {
        if (!question.expiresAt) return;
        const timer = window.setInterval(() => setNow(Date.now()), 15_000);
        return () => window.clearInterval(timer);
    }, [question.expiresAt]);
    const answers = canvasAgentQuestionAnswers(question, selected, custom);
    const minutesLeft = canvasAgentQuestionMinutesLeft(question.expiresAt, now);
    const busy = Boolean(submitting);
    const muted = theme.node.muted;
    return (
        <div data-canvas-agent-question={question.id} className="mt-2 rounded-xl border p-3 text-[13px] leading-5" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
            <div className="flex items-center gap-1.5 text-[12px]" style={{ color: muted }}>
                <MessageCircleQuestion className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">Agent 想先确认几件事</span>
                {minutesLeft !== undefined ? <span className="shrink-0">{minutesLeft > 0 ? `${minutesLeft} 分钟内未回答将自行判断` : "即将自行判断"}</span> : null}
            </div>
            <div className="mt-2 flex flex-col gap-3">
                {question.questions.map((item, index) => (
                    <div key={item.id} data-canvas-agent-question-item={item.id}>
                        <div className="font-medium">
                            {question.questions.length > 1 ? `${index + 1}. ` : ""}
                            {item.question}
                        </div>
                        {item.options?.length ? (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                                {item.options.map((option) => {
                                    const active = selected[item.id] === option && !(custom[item.id] || "").trim();
                                    return (
                                        <button
                                            key={option}
                                            type="button"
                                            disabled={busy}
                                            data-canvas-agent-question-option={option}
                                            aria-pressed={active}
                                            className="rounded-full border px-2.5 py-0.5 text-[12px] transition hover:opacity-80 disabled:opacity-50"
                                            style={{ borderColor: active ? "#e2671f" : theme.node.stroke, color: active ? "#e2671f" : theme.node.text, background: active ? "rgba(226,103,31,.08)" : undefined }}
                                            onClick={() => {
                                                setSelected((current) => ({ ...current, [item.id]: current[item.id] === option ? "" : option }));
                                                setCustom((current) => ({ ...current, [item.id]: "" }));
                                            }}
                                        >
                                            {option}
                                        </button>
                                    );
                                })}
                            </div>
                        ) : null}
                        <input
                            type="text"
                            value={custom[item.id] || ""}
                            disabled={busy}
                            maxLength={500}
                            placeholder={item.options?.length ? "或者自己填写" : "填写你的回答"}
                            data-canvas-agent-question-input={item.id}
                            className="mt-1.5 w-full rounded-lg border bg-transparent px-2.5 py-1 text-[12.5px] outline-none focus:border-[#e2671f]"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            onChange={(event) => setCustom((current) => ({ ...current, [item.id]: event.target.value }))}
                            onKeyDown={(event) => {
                                if (event.key === "Enter" && !event.nativeEvent.isComposing && answers.length && !busy) onSubmit(answers);
                            }}
                        />
                    </div>
                ))}
            </div>
            {error ? <div className="mt-2 text-[12px] text-[#dc2626]">{error}</div> : null}
            <div className="mt-3 flex items-center justify-end gap-2 text-[12px]">
                <button type="button" disabled={busy} className="rounded-md px-2 py-1 transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10" style={{ color: muted }} onClick={onSkip} data-canvas-agent-question-skip>
                    {submitting === "skip" ? <LoaderCircle className="inline size-3.5 animate-spin" /> : null} 让 Agent 自己判断
                </button>
                <button
                    type="button"
                    disabled={busy || !answers.length}
                    className="rounded-md px-3 py-1 font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                    style={{ background: "#e2671f" }}
                    onClick={() => onSubmit(answers)}
                    data-canvas-agent-question-submit
                >
                    {submitting === "answer" ? <LoaderCircle className="inline size-3.5 animate-spin" /> : null} 回答
                </button>
            </div>
        </div>
    );
}
