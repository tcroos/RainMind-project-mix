/**
 * 并行分路（「子 Agent」）：多镜头视频、批量图片阶段把每个镜头 / 每张图当作一路，按并发上限同时推进：
 * 提示词整理（refine）→ 生成（generate）→ 看图自检（check）→ 必要时本路重试 / 重画（retry）。
 *
 * - 每路独立：一路失败只在本路内自动重试（图片 / 文本最多 LANE_MAX_RETRIES 次；视频重试要重新报价，交给用户点「重试」），
 *   不阻塞其他路；一路空出来就立刻拉起下一个就绪任务（不是整批等齐再开下一批）。
 * - 每路的阶段写在 task.lane，经 task.lane / task.self_check 事件推给前端，时间线按路画卡片。
 * - 合流按计划顺序：任务在 run.tasks 里的顺序就是计划（镜头）顺序，复盘 / 收尾 / 画布结果都按这个顺序，与各路完成先后无关。
 */
import type { AgentRun, AgentRunTask, AgentRunTaskLane } from "./agent-run-store";
import { REVIEW_CORRECTION_MARKER } from "./agent-run-review-correction";

export const LANE_MAX_RETRIES = boundedInt(process.env.AGENT_LANE_RETRIES, 1, 0, 2);
/** 分路一致性段落标记：拼在执行提示词里，公开提示词以它为边界（见 agent-run-public.ts）。 */
export const LANE_CONSISTENCY_MARKER = "\n\n分路一致性要求：";

export type LaneResult = "completed" | "failed" | "needs_review" | "deferred" | undefined;

/**
 * 通用分路池：最多 concurrency 路同时跑；每路做完立刻向 next() 要下一个。next() 串行调用（不会把同一任务发给两路）。
 * stop(result) 为 true 后不再领新任务，已在跑的照常跑完。结果按完成先后返回（调用方按计划顺序合流）。
 */
export async function runLanePool<T, R>(input: { concurrency: number; next: () => Promise<T | undefined>; work: (item: T) => Promise<R>; stop?: (result: R) => boolean }): Promise<Array<{ item: T; result: R }>> {
    const concurrency = Math.max(1, Math.floor(input.concurrency) || 1);
    const results: Array<{ item: T; result: R }> = [];
    let stopped = false;
    let queue: Promise<unknown> = Promise.resolve();
    const take = () => {
        const next = queue.then(() => (stopped ? undefined : input.next()));
        queue = next.catch(() => undefined);
        return next;
    };
    const worker = async () => {
        for (;;) {
            const item = await take();
            if (item === undefined) return;
            const result = await input.work(item);
            results.push({ item, result });
            if (input.stop?.(result)) stopped = true;
        }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return results;
}

/** 视觉任务（图片 / 视频）才分路展示；≥2 个视觉任务时整个 run 进入分路模式。 */
export function isLaneTask(task: Pick<AgentRunTask, "type">) {
    return task.type === "image" || task.type === "video";
}

export function laneFanout(run: Pick<AgentRun, "tasks">) {
    return run.tasks.filter(isLaneTask).length >= 2;
}

export function laneState(run: Pick<AgentRun, "tasks">, task: AgentRunTask, concurrency: number, phase: AgentRunTaskLane["phase"], retries = task.lane?.retries || 0): AgentRunTaskLane {
    const visual = run.tasks.filter(isLaneTask);
    // 实际能同时跑的路数受依赖限制（例如「先出主视觉、再在它上面加字」是两步，不是两路并行）。
    return { index: Math.max(0, visual.findIndex((item) => item.id === task.id)), total: visual.length, concurrency: Math.max(1, Math.min(concurrency, laneParallelWidth(run.tasks))), phase, retries };
}

/** 视觉任务按依赖分层（同层互不依赖，可以同时跑），返回最宽一层的任务数。依赖经过非视觉任务时照样计层。 */
export function laneParallelWidth(tasks: Array<Pick<AgentRunTask, "id" | "type" | "dependencies">>) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const depth = new Map<string, number>();
    const visit = (id: string, trail: Set<string>): number => {
        const known = depth.get(id);
        if (known !== undefined) return known;
        const task = byId.get(id);
        if (!task || trail.has(id)) return 0;
        trail.add(id);
        const level = Math.max(-1, ...(task.dependencies || []).map((dependency) => visit(dependency, trail))) + 1;
        trail.delete(id);
        depth.set(id, level);
        return level;
    };
    const widths = new Map<number, number>();
    for (const task of tasks) {
        if (!isLaneTask(task)) continue;
        const level = visit(task.id, new Set());
        widths.set(level, (widths.get(level) || 0) + 1);
    }
    return Math.max(1, ...widths.values());
}

/**
 * 分路提示词整理（只改图片；视频提示词与报价指纹绑定，改了会让报价失效）：同一批 / 同一组镜头追加一致性要求，
 * 视频工作流里带上简报，让各路独立生成时角色、服装、画风仍然统一。已整理过的不重复追加。
 */
export function refineLanePrompt(run: Pick<AgentRun, "tasks" | "videoWorkflow">, task: AgentRunTask) {
    if (task.type !== "image" || task.prompt.includes(LANE_CONSISTENCY_MARKER)) return undefined;
    const visual = run.tasks.filter((item) => item.type === "image");
    if (visual.length < 2) return undefined;
    const position = visual.findIndex((item) => item.id === task.id) + 1;
    const brief = run.videoWorkflow?.brief?.replace(/\s+/gu, " ").trim().slice(0, 240);
    const note = `${LANE_CONSISTENCY_MARKER}这是同一组 ${visual.length} 张中的第 ${position} 张（各张并行生成）：主体角色的脸、发型、服装、配色与整体画风必须与同组其他画面保持一致${brief ? `；创作简报：${brief}` : ""}。`;
    const correctionAt = task.prompt.indexOf(REVIEW_CORRECTION_MARKER);
    return correctionAt >= 0 ? `${task.prompt.slice(0, correctionAt)}${note}${task.prompt.slice(correctionAt)}` : `${task.prompt}${note}`;
}

/** 本路失败后能否在本路内自动重试：图片 / 文本、未超过次数、不是「上游状态待确认」之类需要人工的失败。 */
export function canRetryLane(task: Pick<AgentRunTask, "type" | "status" | "lane" | "error">) {
    if (task.status !== "failed" || (task.type !== "image" && task.type !== "text")) return false;
    if ((task.lane?.retries || 0) >= LANE_MAX_RETRIES) return false;
    return !/余额不足|积分不足|权限|不支持|违规|审核|内容安全|参数无效|quota|insufficient|forbidden|policy/iu.test(task.error || "");
}

/** 本路重试：回到 ready，保留已完成的子任务，清掉失败结果；attempts 不变，下次执行自动换新的幂等键。 */
export function laneRetryTask(task: AgentRunTask): AgentRunTask {
    const completedChildren = task.childTasks?.filter((child) => child.status === "completed") || [];
    return {
        ...task,
        status: "ready",
        attempts: Math.max(1, task.attempts || 0),
        taskId: completedChildren.at(-1)?.id,
        taskIds: completedChildren.length ? completedChildren.map((child) => child.id) : undefined,
        childTasks: completedChildren.length ? completedChildren : undefined,
        result: undefined,
        error: undefined,
    };
}

/** 合流：按计划顺序（run.tasks 的顺序）排列结果。 */
export function joinLaneResults<T extends { id: string }, R>(tasks: ReadonlyArray<{ id: string }>, results: Array<{ item: T; result: R }>) {
    const order = new Map(tasks.map((task, index) => [task.id, index]));
    return [...results].sort((left, right) => (order.get(left.item.id) ?? 0) - (order.get(right.item.id) ?? 0));
}

function boundedInt(value: string | undefined, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}
