/**
 * 执行阶段自纠偏：复盘不再「只展示」。
 *
 * 1. 本轮回织：阻塞式复盘（多任务 / 短剧 / 严格检查）判定 needs_revision 且给出 retryTaskIds 时，把对应任务带上
 *    复盘修正要求重置为 ready 重新执行一次，之后再复盘一次；最多 MAX_REVIEW_CORRECTION_ROUNDS 轮，第二次仍不通过就
 *    照常完成并展示建议，不会无限重做。
 *    - 只重做图片 / 文本任务：视频要重新报价、确认扣费，音频依赖脚本，均不在自动重做范围；
 *    - 画布上的文本任务大多是「把原话写进节点」的直出内容，重做没有意义，画布只重做图片。
 * 2. 下一轮回织：同一会话上一轮复盘留下的未解决问题（needs_revision）作为 previousReview 进入下一轮规划输入，
 *    让规划模型在用户追问「再改改」时知道上次哪里没过。
 */
import type { CreativeReview } from "@/lib/creative-agent-contract";
import type { AgentRun, AgentRunTask } from "./agent-run-store";
import { reviewCorrection } from "./agent-run-execution-helpers";

/** 复盘自纠偏轮数上限：默认 1（第二次仍不通过就照常完成并展示建议）；可用环境变量放宽。 */
function boundedCorrectionRounds(value: string | undefined) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(3, Math.max(0, Math.floor(parsed)));
}

export const MAX_REVIEW_CORRECTION_ROUNDS = boundedCorrectionRounds(process.env.VOZEB_PRO_AGENT_REVIEW_CORRECTION_ROUNDS);
/** 拼在执行提示词后的复盘修正段落标记；publicPromptFromExecutionPrompt 以它为边界，不把修正要求当成用户可见提示词。 */
export const REVIEW_CORRECTION_MARKER = "\n\n复盘修正要求：";

export type AgentReviewCorrectionPlan = { tasks: AgentRunTask[]; taskIds: string[]; round: number };

export function correctableTaskTypes(surface: AgentRun["surface"]): ReadonlySet<AgentRunTask["type"]> {
    return new Set<AgentRunTask["type"]>(surface === "canvas" ? ["image"] : ["image", "text"]);
}

/** 根据复盘结果生成本轮重做计划；不需要 / 不允许重做时返回 undefined。纯函数，便于单测。 */
export function planReviewCorrection(run: Pick<AgentRun, "tasks" | "surface" | "correctionRound">, review: CreativeReview): AgentReviewCorrectionPlan | undefined {
    if (review.status !== "needs_revision") return undefined;
    const round = (run.correctionRound || 0) + 1;
    if (round > MAX_REVIEW_CORRECTION_ROUNDS) return undefined;
    const allowed = correctableTaskTypes(run.surface);
    const retryIds = new Set(review.retryTaskIds);
    const targets = run.tasks.filter((task) => retryIds.has(task.id) && task.status === "completed" && allowed.has(task.type));
    if (!targets.length) return undefined;
    const targetIds = new Set(targets.map((task) => task.id));
    const tasks = run.tasks.map((task): AgentRunTask => {
        if (!targetIds.has(task.id)) return task;
        const basePrompt = stripReviewCorrection(task.prompt);
        return {
            ...task,
            status: "ready",
            prompt: `${basePrompt}${REVIEW_CORRECTION_MARKER}${reviewCorrection(review, task.id)}`,
            // 清掉上一轮的子任务身份：attempts 不变，下次执行 attempt = attempts + 1，clientRequestId 随之换新，不会命中旧任务的幂等。
            taskId: undefined,
            taskIds: undefined,
            childTasks: undefined,
            assetIds: undefined,
            result: undefined,
            error: undefined,
        };
    });
    return { tasks, taskIds: targets.map((task) => task.id), round };
}

export function stripReviewCorrection(prompt: string) {
    const index = prompt.indexOf(REVIEW_CORRECTION_MARKER);
    return index >= 0 ? prompt.slice(0, index) : prompt;
}

export type PlannerPreviousReview = {
    runId: string;
    summary: string;
    issues: Array<{ category: string; message: string; correction?: string; taskTitle?: string }>;
    rule: string;
};

/**
 * 下一轮规划要看到的上一轮复盘：取同会话最近一个已完成、复盘为 needs_revision 的 run（排除当前 run），
 * 只给结论与修正要求（≤3 条、每条 ≤200 字），不给评分等内部字段。
 */
export function previousReviewForPlanner(runs: Array<Pick<AgentRun, "id" | "status" | "review" | "tasks" | "createdAt">>, currentRunId: string): PlannerPreviousReview | undefined {
    const latest = runs
        .filter((run) => run.id !== currentRunId && run.status === "completed")
        .sort((left, right) => right.createdAt - left.createdAt)[0];
    const review = latest?.review;
    if (!latest || !review || review.status !== "needs_revision") return undefined;
    const titles = new Map(latest.tasks.map((task) => [task.id, task.title]));
    const issues = review.issues.slice(0, 3).map((issue) => ({
        category: clip(issue.category, 40),
        message: clip(issue.message, 200),
        ...(issue.correction ? { correction: clip(issue.correction, 200) } : {}),
        ...(issue.taskId && titles.get(issue.taskId) ? { taskTitle: clip(titles.get(issue.taskId)!, 60) } : {}),
    }));
    if (!review.summary.trim() && !issues.length) return undefined;
    return {
        runId: latest.id,
        summary: clip(review.summary, 200),
        issues,
        rule: "这是上一轮产物复盘后仍未解决的问题；本轮需求与之相关（继续修改、再生成、优化）时必须吸收这些修正要求，与本轮需求无关时忽略。",
    };
}

function clip(value: string, max: number) {
    const text = (value || "").trim();
    return text.length > max ? `${text.slice(0, max)}…` : text;
}
