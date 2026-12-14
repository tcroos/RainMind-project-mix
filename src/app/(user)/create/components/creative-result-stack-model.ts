import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import type { CreativeAgentRun } from "@/services/api/creative";

import { parseCreativeAspectRatio } from "./creative-asset-layout";

/**
 * 生图工作台「一轮多张」的折叠卡片堆 / 展开网格 / 生成中占位 的纯逻辑：
 * 槽位（成功 / 失败 / 生成中）、卡片尺寸、网格列数、估算进度与阶段文案。组件只负责渲染。
 */

export type CreativeStackSlot =
    | { kind: "ready"; key: string; asset: CreativeAsset; url: string; ratio: number }
    | { kind: "failed"; key: string; ratio: number; error?: string }
    | { kind: "pending"; runId?: string; previewIndex?: number; key: string; ratio: number };

export type CreativeGenerationStage = "queued" | "generating" | "finishing" | "paused";

/** 卡片堆：首图放进 maxWidth × 440 的框里，保持原比例（横图 400 / 方图 340 / 竖图 330 宽） */
export const STACK_CARD_MAX_HEIGHT = 440;
/** 卡片堆后面最多露出几张 */
export const STACK_MAX_BACK_CARDS = 3;
/** 后排卡片的偏移 / 旋转 / 缩放（静止态）；悬停时按 STACK_HOVER_SPREAD 放大，像微信多图那样轻轻散开 */
export const STACK_BACK_CARD_TRANSFORMS = [
    { x: 14, y: -6, rotate: 4, scale: 0.95 },
    { x: -12, y: -3, rotate: -3.5, scale: 0.93 },
    { x: 24, y: 3, rotate: 7.5, scale: 0.9 },
] as const;
export const STACK_HOVER_SPREAD = 1.55;
/** 卡片堆四周给后排卡片露边留的空间 */
export const STACK_PADDING = { x: 30, y: 16 } as const;

const DEFAULT_EXPECTED_SECONDS = { image: 45, video: 150, audio: 20 } as const;
const HISTORY_STORAGE_KEY = "vozeb-pro:creative-generation-durations";
const HISTORY_LIMIT = 8;

export function creativeAssetRatio(asset: Pick<CreativeAsset, "width" | "height">) {
    const width = Number(asset.width);
    const height = Number(asset.height);
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : undefined;
}

export function clampCreativeRatio(ratio: number) {
    return Math.min(2.4, Math.max(0.42, ratio));
}

/** 本轮计划产出几张（任务 count 之和，没有任务时取偏好里的张数） */
export function creativeRoundExpectedCount(run: CreativeAgentRun | undefined, mode: "image" | "video" | "audio" | undefined, fallbackCount?: number) {
    const tasks = (run?.tasks || []).filter((task) => !mode || task.type === mode);
    const fromTasks = tasks.reduce((total, task) => total + Math.max(1, Number(task.count) || 1), 0);
    if (fromTasks) return Math.min(12, fromTasks);
    const preference = mode === "video" ? run?.generationPreferences?.video?.count : run?.generationPreferences?.image?.count;
    return Math.max(1, Math.min(12, Number(preference) || Number(fallbackCount) || 1));
}

/**
 * 把一轮的结果整理成稳定顺序的槽位：成功 → 生成中 → 失败。
 * 生成中的槽位排在成功之后，所以某张完成时它在网格里的位置不变，只是原地换成图片。
 */
export function buildCreativeStackSlots({
    assets,
    run,
    fallbackRatio,
    running,
    expectedCount,
}: {
    assets: CreativeAsset[];
    run?: CreativeAgentRun;
    fallbackRatio?: string;
    running: boolean;
    expectedCount?: number;
}): CreativeStackSlot[] {
    const ready = assets.filter((asset) => asset.status === "ready" && asset.type === "image" && assetUrl(asset));
    const firstReadyRatio = ready.map(creativeAssetRatio).find((value): value is number => Boolean(value));
    const baseRatio = clampCreativeRatio(parseCreativeAspectRatio(fallbackRatio) || firstReadyRatio || 1);

    const readySlots: CreativeStackSlot[] = ready.map((asset) => ({ kind: "ready", key: asset.id, asset, url: assetUrl(asset), ratio: clampCreativeRatio(creativeAssetRatio(asset) || baseRatio) }));

    const failedTasks = (run?.tasks || []).filter((task) => task.status === "failed" && (task.type === "image" || !task.type));
    const tracksTaskIds = ready.some((asset) => typeof asset.metadata?.agentTaskId === "string");
    let failedCount = 0;
    const failedErrors: Array<string | undefined> = [];
    for (const task of failedTasks) {
        const planned = Math.max(1, Number(task.count) || 1);
        const readyOfTask = tracksTaskIds ? ready.filter((asset) => asset.metadata?.agentTaskId === task.id).length : ready.length;
        const missing = Math.max(0, planned - readyOfTask);
        failedCount += missing;
        for (let index = 0; index < missing; index += 1) failedErrors.push(task.error);
    }
    if (!failedTasks.length) {
        const failedAssets = assets.filter((asset) => asset.status === "failed" && asset.type === "image");
        failedCount = failedAssets.length;
        failedAssets.forEach(() => failedErrors.push(undefined));
    }

    const total = Math.max(expectedCount || 0, readySlots.length + failedCount);
    const pendingCount = running ? Math.max(0, total - readySlots.length - failedCount) : 0;
    const pendingSlots: CreativeStackSlot[] = Array.from({ length: pendingCount }, (_, index) => ({ kind: "pending", ...(run?.id ? { runId: run.id, previewIndex: index } : {}), key: `pending-${index}`, ratio: baseRatio }));
    const failedSlots: CreativeStackSlot[] = failedErrors.map((error, index) => ({ kind: "failed", key: `failed-${index}`, ratio: baseRatio, error }));
    return [...readySlots, ...pendingSlots, ...failedSlots];
}

/** 折叠时首张卡片的尺寸：横图最宽 400、方图 340、竖图 330，高不超过 440，保持比例（窄屏由组件按容器等比缩小） */
export function creativeStackCardSize(ratio: number) {
    const safe = clampCreativeRatio(ratio);
    const maxWidth = safe >= 1.15 ? 400 : safe > 0.87 ? 340 : 330;
    let width = maxWidth;
    let height = width / safe;
    if (height > STACK_CARD_MAX_HEIGHT) {
        height = STACK_CARD_MAX_HEIGHT;
        width = height * safe;
    }
    return { width: Math.round(width), height: Math.round(height) };
}

/** 单张生成中的占位卡：与单张结果同量级（横图 440 宽、竖图 320 宽） */
export function creativeSinglePendingSize(ratio: number) {
    const safe = clampCreativeRatio(ratio);
    const maxWidth = safe >= 1.15 ? 440 : safe > 0.87 ? 380 : 320;
    let width = maxWidth;
    let height = width / safe;
    if (height > 480) {
        height = 480;
        width = height * safe;
    }
    return { width: Math.round(width), height: Math.round(height) };
}

/**
 * 展开后的网格：横图 2 列；方图 ≤3 张一行、4 张 2×2、更多 3 列；竖图最多 4 列。
 * tileMaxWidth 控制网格最大宽度，避免像之前那样 4 张横图铺满整行。
 */
export function creativeExpandedGrid(ratio: number, count: number) {
    const safe = clampCreativeRatio(ratio);
    const n = Math.max(1, count);
    if (safe >= 1.15) return { orientation: "landscape" as const, columns: Math.min(2, n), tileMaxWidth: 360 };
    if (safe > 0.87) return { orientation: "square" as const, columns: n <= 3 ? n : n === 4 ? 2 : 3, tileMaxWidth: 260 };
    return { orientation: "portrait" as const, columns: Math.min(4, n), tileMaxWidth: 210 };
}

export const CREATIVE_GRID_GAP = 8;

export function creativeExpandedGridWidth(ratio: number, count: number) {
    const grid = creativeExpandedGrid(ratio, count);
    return grid.columns * grid.tileMaxWidth + (grid.columns - 1) * CREATIVE_GRID_GAP;
}

/** 折叠图堆整体（首图 + 四周露边留白）的尺寸 */
export function creativeStackBoxSize(ratio: number) {
    const card = creativeStackCardSize(ratio);
    return { card, width: card.width + STACK_PADDING.x * 2, height: card.height + STACK_PADDING.y * 2 };
}

/**
 * 折叠图堆居中所在的区域宽度 = 展开后网格的宽度（图堆更宽时取图堆宽度），
 * 这样折叠 ↔ 展开时视觉中心不动，标题和操作按钮仍贴这个区域的左边。
 */
export function creativeStackAreaWidth(ratio: number, count: number) {
    return Math.max(creativeExpandedGridWidth(ratio, count), creativeStackCardSize(ratio).width);
}

/**
 * 估算进度（后端没有真实百分比时用）：按预计时长先较快、后放缓地走到 90%，
 * 超时后再极慢地逼近 95% 并停住，直到真实结果回来。返回 0–0.95。
 */
export function estimateCreativeProgress(elapsedSeconds: number, expectedSeconds: number) {
    const expected = Math.max(1, expectedSeconds);
    const x = Math.max(0, elapsedSeconds) / expected;
    if (x <= 1) return Math.min(0.95, 0.9 * (1 - Math.pow(1 - x, 1.6)));
    return Math.min(0.95, 0.9 + 0.05 * (1 - Math.exp(-(x - 1) * 1.5)));
}

export function creativeGenerationStage({ runStatus, progressText, estimate }: { runStatus?: CreativeAgentRun["status"]; progressText?: string; estimate: number }): CreativeGenerationStage {
    const text = (progressText || "").trim();
    if (runStatus === "paused" || /任务已暂停/.test(text)) return "paused";
    if (/检查完成|正在整理|创作结果/.test(text)) return "finishing";
    if (!runStatus || runStatus === "planning" || runStatus === "awaiting_confirmation") return "queued";
    if (/排队|等待调度|正在创建任务|方案已确定/.test(text)) return "queued";
    if (estimate >= 0.85) return "finishing";
    return "generating";
}

export function creativeGenerationStageLabel(stage: CreativeGenerationStage) {
    if (stage === "queued") return "排队中";
    if (stage === "finishing") return "即将完成";
    if (stage === "paused") return "已暂停";
    return "生成中";
}

/** 一次 run 从提交到全部结果就绪的秒数（取不到返回 undefined） */
export function creativeRunGenerationSeconds(run: Pick<CreativeAgentRun, "createdAt" | "updatedAt" | "timings">) {
    const startedAt = Number(run.timings?.requestAcceptedAt || run.createdAt);
    const finishedAt = Number(run.timings?.allResultsReadyAt || run.updatedAt);
    if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt <= startedAt) return undefined;
    const seconds = (finishedAt - startedAt) / 1000;
    return seconds >= 2 && seconds <= 1800 ? seconds : undefined;
}

export function creativeRunPrimaryModel(run: CreativeAgentRun | undefined, mode?: string) {
    return run?.tasks.find((task) => (!mode || task.type === mode) && task.model)?.model || run?.requestedModelIds?.[0] || "";
}

/**
 * 预计时长：优先用同模型的历史耗时中位数（本会话已完成的 run + 本机记住的最近几次），
 * 没有历史时按媒体类型给默认值。source 用来在界面上说明「估算」依据。
 */
export function expectedCreativeGenerationSeconds({
    run,
    mode,
    history,
    remembered = {},
}: {
    run?: CreativeAgentRun;
    mode?: "image" | "video" | "audio";
    history: CreativeAgentRun[];
    remembered?: Record<string, number[]>;
}) {
    const model = creativeRunPrimaryModel(run, mode);
    const samples = history
        .filter((item) => item.id !== run?.id && item.status === "completed" && (!mode || item.tasks.some((task) => task.type === mode)) && (!model || creativeRunPrimaryModel(item, mode) === model))
        .sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0))
        .flatMap((item) => creativeRunGenerationSeconds(item) || [])
        .slice(0, HISTORY_LIMIT);
    const all = samples.length ? samples : model ? remembered[model] || [] : [];
    if (all.length) return { seconds: Math.min(900, Math.max(5, median(all))), source: "history" as const };
    return { seconds: DEFAULT_EXPECTED_SECONDS[mode || "image"], source: "default" as const };
}

export function readRememberedCreativeDurations(): Record<string, number[]> {
    if (typeof window === "undefined") return {};
    try {
        const parsed = JSON.parse(window.localStorage.getItem(HISTORY_STORAGE_KEY) || "{}") as Record<string, unknown>;
        return Object.fromEntries(Object.entries(parsed).flatMap(([key, value]) => (Array.isArray(value) ? [[key, value.filter((item): item is number => typeof item === "number" && Number.isFinite(item))]] : [])));
    } catch {
        return {};
    }
}

/** 把已完成 run 的耗时按模型记在本机（每个模型最多 8 条），新会话也能有估算依据 */
export function rememberCreativeDurations(runs: CreativeAgentRun[]) {
    if (typeof window === "undefined") return;
    const current = readRememberedCreativeDurations();
    let changed = false;
    for (const run of runs) {
        if (run.status !== "completed") continue;
        const model = creativeRunPrimaryModel(run);
        const seconds = creativeRunGenerationSeconds(run);
        if (!model || !seconds) continue;
        const list = current[model] || [];
        const rounded = Math.round(seconds * 10) / 10;
        if (list.includes(rounded)) continue;
        current[model] = [rounded, ...list].slice(0, HISTORY_LIMIT);
        changed = true;
    }
    if (!changed) return;
    try {
        window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(current));
    } catch {
        /* 本机存储不可用时只是少了跨会话的估算依据 */
    }
}

function median(values: number[]) {
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function assetUrl(asset: CreativeAsset) {
    return asset.serverUrl || asset.remoteUrl || "";
}

/** 结果上的「继续修改 / 做成视频」：由创作页监听执行（creative-media-result 也从这里复用） */
export const CREATIVE_RESULT_ACTION_EVENT = "creative:result-action";
export type CreativeResultAction = "edit" | "video";

export function emitCreativeResultAction(action: CreativeResultAction, assetId: string) {
    window.dispatchEvent(new CustomEvent(CREATIVE_RESULT_ACTION_EVENT, { detail: { action, assetId } }));
}
