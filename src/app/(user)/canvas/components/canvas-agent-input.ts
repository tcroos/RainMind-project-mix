"use client";

import { useCallback, useLayoutEffect, useRef, type CompositionEvent, type KeyboardEvent, type RefObject } from "react";

/**
 * Agent 面板里各个输入框（底部对话框、提问卡自由回答、分镜文本）共用的输入行为：
 * - 高度随内容增长，到上限后改为内部滚动；
 * - Enter 提交、Shift+Enter 换行、Ctrl/⌘+Enter 也提交；
 * - 输入法组字中（拼音候选上屏的那一下 Enter）不提交。Safari 在 compositionend 之后才派发那次 keydown，
 *   isComposing 已是 false，所以另记一个「刚结束组字」的时间窗。
 */

export type AgentInputKey = { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean; keyCode?: number };

/** 组字结束后多久之内的 Enter 视为确认候选词（Safari）。 */
export const AGENT_INPUT_COMPOSITION_GRACE_MS = 40;

export function agentInputKeyAction(event: AgentInputKey, composition: { active?: boolean; endedAt?: number; now?: number } = {}): "submit" | "newline" | "none" {
    if (event.key !== "Enter") return "none";
    if (event.isComposing || event.keyCode === 229 || composition.active) return "none";
    if (composition.endedAt !== undefined && (composition.now ?? Date.now()) - composition.endedAt < AGENT_INPUT_COMPOSITION_GRACE_MS) return "none";
    if (event.shiftKey || event.altKey) return "newline";
    return "submit";
}

/** 自适应高度：内容高度夹在 [min, max] 之间；超过上限时需要内部滚动。 */
export function agentInputHeight(scrollHeight: number, min: number, max: number) {
    const height = Math.min(max, Math.max(min, Math.ceil(scrollHeight)));
    return { height, scroll: scrollHeight > max + 1 };
}

/** 跟踪输入法组字状态；把返回的 handlers 挂到输入框上，keyAction 用于 onKeyDown。 */
export function useAgentInputComposition() {
    const activeRef = useRef(false);
    const endedAtRef = useRef<number | undefined>(undefined);
    const onCompositionStart = useCallback(() => {
        activeRef.current = true;
    }, []);
    const onCompositionEnd = useCallback((_event?: CompositionEvent<HTMLElement>) => {
        activeRef.current = false;
        endedAtRef.current = Date.now();
    }, []);
    const keyAction = useCallback(
        (event: KeyboardEvent<HTMLElement>) =>
            agentInputKeyAction(
                { key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode },
                { active: activeRef.current, endedAt: endedAtRef.current },
            ),
        [],
    );
    return { onCompositionStart, onCompositionEnd, keyAction };
}

/** textarea 高度随内容增长（min / max 为像素）；value 变化或宽度变化时重新测量。 */
export function useAutoGrowTextarea(ref: RefObject<HTMLTextAreaElement | null>, value: string, min: number, max: number) {
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const measure = () => {
            element.style.height = "auto";
            const { height, scroll } = agentInputHeight(element.scrollHeight, min, max);
            element.style.height = `${height}px`;
            element.style.overflowY = scroll ? "auto" : "hidden";
        };
        measure();
        if (typeof ResizeObserver === "undefined") return;
        let width = element.clientWidth;
        const observer = new ResizeObserver(() => {
            if (element.clientWidth === width) return;
            width = element.clientWidth;
            measure();
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref, value, min, max]);
}
