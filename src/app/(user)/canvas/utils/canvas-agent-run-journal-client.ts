/**
 * 浏览器侧的「本次改动」日志：applyAgentOps 带 runId 时，把应用前后的画布差异记进该 run 的日志。
 *
 * - 内存里一份（同一页面内连续多次应用 ops 时累加），localStorage 里一份（刷新后仍能撤销）；
 * - 防抖上报服务端（POST canvas-journal），与服务端写回记的日志合并，换设备 / 清缓存后也能撤销。
 *
 * 撤销流程见 canvas-agent-run-undo-client.ts。
 */
import { emptyCanvasAgentRunJournal, normalizeCanvasAgentRunJournal, recordCanvasAgentJournal, type CanvasAgentRunJournal } from "@/lib/canvas-agent-run-journal";
import { reportCreativeAgentCanvasJournal } from "@/services/api/creative";
import type { CanvasConnection, CanvasNodeData } from "../types";

const STORAGE_PREFIX = "canvas-agent-journal:";
const INDEX_KEY = "canvas-agent-journal:index";
/** 本地最多保留最近这么多个 run 的日志，更早的丢掉（服务端仍有一份）。 */
const LOCAL_RUN_LIMIT = 30;
const UPLOAD_DELAY_MS = 800;

const journals = new Map<string, CanvasAgentRunJournal>();
const uploadTimers = new Map<string, ReturnType<typeof setTimeout>>();

type CanvasState = { nodes: CanvasNodeData[]; connections: CanvasConnection[] };
type Uploader = (runId: string, journal: CanvasAgentRunJournal) => Promise<unknown>;

let uploader: Uploader = (runId, journal) => reportCreativeAgentCanvasJournal(runId, journal);

/** 测试用：替换上报函数。 */
export function setCanvasAgentJournalUploader(next: Uploader | null) {
    uploader = next || ((runId, journal) => reportCreativeAgentCanvasJournal(runId, journal));
}

function storage() {
    try {
        return globalThis.localStorage;
    } catch {
        return undefined;
    }
}

export function readLocalCanvasAgentJournal(runId: string): CanvasAgentRunJournal | undefined {
    const cached = journals.get(runId);
    if (cached) return cached;
    try {
        const raw = storage()?.getItem(`${STORAGE_PREFIX}${runId}`);
        const journal = raw ? normalizeCanvasAgentRunJournal(JSON.parse(raw), runId) : undefined;
        if (journal) journals.set(runId, journal);
        return journal;
    } catch {
        return undefined;
    }
}

function persist(journal: CanvasAgentRunJournal) {
    const store = storage();
    if (!store) return;
    try {
        store.setItem(`${STORAGE_PREFIX}${journal.runId}`, JSON.stringify(journal));
        const index = (JSON.parse(store.getItem(INDEX_KEY) || "[]") as unknown[]).filter((id): id is string => typeof id === "string" && id !== journal.runId);
        index.push(journal.runId);
        for (const stale of index.splice(0, Math.max(0, index.length - LOCAL_RUN_LIMIT))) store.removeItem(`${STORAGE_PREFIX}${stale}`);
        store.setItem(INDEX_KEY, JSON.stringify(index));
    } catch {
        // 存储满或不可用：内存与服务端仍有一份
    }
}

function scheduleUpload(runId: string) {
    const previous = uploadTimers.get(runId);
    if (previous) clearTimeout(previous);
    uploadTimers.set(
        runId,
        setTimeout(() => {
            uploadTimers.delete(runId);
            const journal = journals.get(runId);
            if (journal) void uploader(runId, journal).catch(() => undefined);
        }, UPLOAD_DELAY_MS),
    );
}

/** 立刻上报还在防抖中的日志（撤销前调用，保证服务端那份是最新的）。 */
export async function flushCanvasAgentJournal(runId: string) {
    const timer = uploadTimers.get(runId);
    if (!timer) return;
    clearTimeout(timer);
    uploadTimers.delete(runId);
    const journal = journals.get(runId);
    if (journal) await uploader(runId, journal).catch(() => undefined);
}

/** 记一次「应用 ops」的前后差异；没有变化时不写。 */
export function recordLocalCanvasAgentJournal(runId: string, before: CanvasState, after: CanvasState, now = Date.now()) {
    if (!runId) return undefined;
    const current = readLocalCanvasAgentJournal(runId) || emptyCanvasAgentRunJournal(runId, now);
    const next = recordCanvasAgentJournal(current, before, after, now);
    if (next === current) return current;
    journals.set(runId, next);
    persist(next);
    scheduleUpload(runId);
    return next;
}

/** 撤销完成后清掉本地日志（服务端会记下已撤销，不会再撤第二次）。 */
export function clearLocalCanvasAgentJournal(runId: string) {
    journals.delete(runId);
    const timer = uploadTimers.get(runId);
    if (timer) clearTimeout(timer);
    uploadTimers.delete(runId);
    try {
        storage()?.removeItem(`${STORAGE_PREFIX}${runId}`);
    } catch {
        // ignore
    }
}
