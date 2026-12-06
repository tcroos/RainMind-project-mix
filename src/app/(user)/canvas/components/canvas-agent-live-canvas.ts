import type { CanvasAssistantRunStates } from "./canvas-assistant-run-state";

/** 还在规划阶段的 run：规划只读工具只在这一段读画布，只有它们需要同步未保存的编辑。 */
export function planningCanvasRunIds(states: CanvasAssistantRunStates) {
    return Object.values(states).flatMap((state) => {
        const stage = state?.stage;
        const planning = stage?.key === "planning" || (stage?.key === "reconnecting" && stage.resumeKey === "planning");
        return planning && state?.runId ? [state.runId] : [];
    });
}

/**
 * 中途读画布：规划期间画布有变化时，防抖后把当前画布推给每个规划中的 run。
 * 同一 run 内容没变不重复推；run 离开规划阶段后不再推（服务端也会拒收）。
 */
export function createCanvasLiveReporter(input: { post: (runId: string, snapshot: unknown) => Promise<unknown>; delayMs?: number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout }) {
    const setTimer = input.setTimer || setTimeout;
    const clearTimer = input.clearTimer || clearTimeout;
    const lastSent = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: { runIds: string[]; build: () => unknown } | undefined;
    const flush = () => {
        timer = undefined;
        const current = pending;
        pending = undefined;
        if (!current?.runIds.length) return;
        const snapshot = current.build();
        const signature = JSON.stringify(snapshot);
        for (const runId of current.runIds) {
            if (lastSent.get(runId) === signature) continue;
            lastSent.set(runId, signature);
            void input.post(runId, snapshot).catch(() => lastSent.delete(runId));
        }
    };
    return {
        /** baseline：run 刚提交时的画布签名，内容与提交时相同则不必推。 */
        markSubmitted(runId: string, snapshot: unknown) {
            lastSent.set(runId, JSON.stringify(snapshot));
        },
        update(runIds: string[], build: () => unknown) {
            for (const runId of Array.from(lastSent.keys())) if (!runIds.includes(runId) && !pending?.runIds.includes(runId)) lastSent.delete(runId);
            if (!runIds.length) {
                if (timer) clearTimer(timer);
                timer = undefined;
                pending = undefined;
                return;
            }
            pending = { runIds, build };
            if (timer) clearTimer(timer);
            timer = setTimer(flush, input.delayMs ?? 800);
        },
        dispose() {
            if (timer) clearTimer(timer);
            timer = undefined;
            pending = undefined;
        },
    };
}
