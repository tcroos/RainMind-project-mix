/**
 * 生成后的看图自检：每一路（一个镜头 / 一张批量图）生成完后，让能看图的文本模型对照分镜 / 提示词与参考图检查产物，
 * 判断「是否符合分镜」「角色 / 画风是否与参考一致」。
 *
 * - 门控：AGENT_SELF_CHECK=0 关闭；单测环境默认关闭（AGENT_SELF_CHECK=1 打开）；文本模型不能看图时记为 skipped，不调用模型、
 *   不评价画面（见 agent-vision.ts 的能力判断）。
 * - 只检查图片 / 视频任务；视频取首 / 中 / 尾关键帧（无 ffmpeg 时用封面）。
 * - 没通过：图片在本路内按修正要求自动重画 1 轮（见 agent-run-lanes.ts，复用复盘自纠偏的修正标记）；视频不自动重画（要重新报价
 *   确认扣费），而是把重画建议放进收尾建议与视频工作流的阶段确认（「重画镜头 N」走原有重画路径）。
 * - 计费：同一个规划文本模型，独立幂等键 agent-self-check-<taskId>-r<round>；上游返回无效结构时当场退回，解析不出结论时退回。
 */
import type { getAuthSettings } from "@/lib/auth/store";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { maintenanceWorkerContextHeaders } from "@/lib/server/maintenance-auth";
import { rankTextPlanningCandidates, requestStructuredText, type PlanningMessage, type TextPlanningCandidate } from "@/lib/server/text-planning-runtime";
import { taskReferences, taskResultItems } from "./agent-run-execution-helpers";
import type { AgentRun, AgentRunTask, AgentRunTaskSelfCheck } from "./agent-run-store";
import { REVIEW_CORRECTION_MARKER, stripReviewCorrection } from "./agent-run-review-correction";
import { agentModelSupportsVision, extractVideoKeyframes, loadVisionImage, posterUrls, preferredMediaUrl } from "./agent-vision";
import { hasSystemAiCharge, readSystemAiBilling, systemAiBillingHeaders, systemAiIdempotencyKey } from "./system-ai-billing";

type Settings = Awaited<ReturnType<typeof getAuthSettings>>;

/** 自检最多几轮：第 1 轮没通过且是图片 → 重画后再检第 2 轮，之后不再重画。 */
/** 自检上限：默认与原先一致，允许按部署规模用环境变量放宽（视频不自动重画，不受轮数影响）。 */
function boundedSelfCheckInt(value: string | undefined, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export const SELF_CHECK_MAX_ROUNDS = boundedSelfCheckInt(process.env.VOZEB_PRO_AGENT_SELF_CHECK_ROUNDS, 2, 1, 4);
export const SELF_CHECK_MAX_FRAMES = boundedSelfCheckInt(process.env.VOZEB_PRO_AGENT_SELF_CHECK_FRAMES, 3, 1, 8);
export const SELF_CHECK_MAX_REFERENCES = boundedSelfCheckInt(process.env.VOZEB_PRO_AGENT_SELF_CHECK_REFERENCES, 2, 1, 6);

export function agentSelfCheckEnabled(env: Record<string, string | undefined> = process.env) {
    if (env.AGENT_SELF_CHECK === "0") return false;
    return !env.VITEST || env.AGENT_SELF_CHECK === "1";
}

export const selfCheckTool = {
    name: "report_self_check",
    description: "对照分镜 / 提示词与参考图，检查刚生成的画面是否合格。",
    parameters: {
        type: "object",
        additionalProperties: false,
        required: ["passed", "issues", "correction"],
        properties: {
            passed: { type: "boolean", description: "画面基本符合分镜 / 提示词，且与参考图的角色、服装、画风一致时为 true；只有明确影响使用的问题才判 false。" },
            issues: { type: "array", maxItems: 3, items: { type: "string", description: "看到的具体问题，中文短句，不超过 40 字；通过时为空数组。" } },
            correction: { type: "string", description: "重画时追加的修正要求（中文一句话，不超过 80 字）；通过时为空字符串。" },
        },
    },
};

const SELF_CHECK_SYSTEM_PROMPT = [
    "你是画布创作 Agent 的质检员。下面附上一项刚生成的产物画面（图片，或视频按时间顺序的关键帧），以及它应当表现的内容；如果有参考图，参考图排在最前面。",
    "请只根据你真正看到的画面判断：",
    "1. 主体、动作、景别与分镜 / 提示词是否相符；",
    "2. 与参考图相比，角色的脸、发型、服装、配色与整体画风是否一致（多镜头的角色一致性）；",
    "3. 是否有明显的崩坏（多余肢体、文字乱码、画面撕裂）。",
    "一般审美偏好不算问题。必须调用 report_self_check。",
].join("\n");

export type SelfCheckDeps = {
    request?: typeof requestStructuredText;
    refund?: (userId: string, model: string, billing: { pointsCost?: number; pointsRecordId?: string }) => Promise<unknown>;
    loadImage?: (url: string) => Promise<string>;
    loadVideoFrames?: (videoUrl: string | undefined, posters: string[], seconds?: number) => Promise<string[]>;
    /** 覆盖看图能力判断（单测用）。 */
    visionSupported?: boolean;
    enabled?: boolean;
};

/** 本路要对照的「应当表现的内容」：视频工作流里按镜头取分镜，否则用任务提示词。 */
export function selfCheckExpectation(run: Pick<AgentRun, "videoWorkflow" | "publicPrompt" | "prompt">, task: AgentRunTask, taskIndex: number) {
    const shots = run.videoWorkflow?.shots || [];
    const shot = shots.find((item) => item.title && task.title.includes(item.title)) || (shots.length > 1 ? shots[taskIndex] : undefined);
    const prompt = stripReviewCorrection(task.prompt).split("\n\n")[0].trim().slice(0, 600);
    return [
        `任务：「${task.title}」（${task.type === "video" ? "视频" : "图片"}）`,
        shot ? `分镜：${shot.title}｜${shot.content}${shot.shotSize ? `｜景别 ${shot.shotSize}` : ""}${shot.camera ? `｜运镜 ${shot.camera}` : ""}${shot.seconds ? `｜${shot.seconds} 秒` : ""}` : "",
        `生成提示：${prompt || "（无）"}`,
        run.videoWorkflow?.brief ? `创作简报：${run.videoWorkflow.brief.slice(0, 300)}` : `用户的要求：${(run.publicPrompt || run.prompt).slice(0, 300)}`,
    ]
        .filter(Boolean)
        .join("\n");
}

/**
 * 检查一项已完成的图片 / 视频任务。返回 undefined 表示不需要检查（关闭 / 非视觉任务）；
 * 模型不能看图、取不到画面、调用失败时返回 skipped（带原因），不会让任务失败。
 */
export async function runTaskSelfCheck(
    input: { run: AgentRun; task: AgentRunTask; taskIndex: number; round: number; origin: string; cookie: string; settings: Settings; signal?: AbortSignal },
    deps: SelfCheckDeps = {},
): Promise<AgentRunTaskSelfCheck | undefined> {
    const { run, task, round } = input;
    if (!(deps.enabled ?? agentSelfCheckEnabled())) return undefined;
    if (task.status !== "completed" || (task.type !== "image" && task.type !== "video")) return undefined;
    const model = input.settings.defaultModels.textModel;
    const candidate = model ? rankTextPlanningCandidates(resolveLogicalModelCandidates(input.settings, "text", model).map((item) => ({ ...item, channelId: item.channel.id })))[0] : undefined;
    if (!model || !candidate) return { status: "skipped", issues: [], round, reason: "没有可用的文本模型" };
    const visionSupported = deps.visionSupported ?? agentModelSupportsVision(candidate);
    if (!visionSupported) return { status: "skipped", issues: [], round, reason: "当前文本模型不能看图，未做画面自检" };
    const loadImage = deps.loadImage || ((url: string) => loadVisionImage(url, input.origin, input.cookie, { inline: true }));
    const references = (
        await Promise.all(
            taskReferences(task)
                .filter((reference) => reference.type === "image" && reference.url)
                .slice(0, SELF_CHECK_MAX_REFERENCES)
                .map((reference) => loadImage(reference.url!).catch(() => "")),
        )
    ).filter(Boolean);
    const frames = await outputFrames(task, input.origin, input.cookie, loadImage, deps.loadVideoFrames);
    if (!frames.length) return { status: "skipped", issues: [], round, reason: "取不到产物画面" };
    const request = deps.request || requestStructuredText;
    const refund = deps.refund || refundSelfCheck;
    const text = [
        selfCheckExpectation(run, task, input.taskIndex),
        references.length ? `附图第 1${references.length > 1 ? `–${references.length}` : ""} 张是参考图（角色 / 首帧），之后 ${frames.length} 张是产物${task.type === "video" ? "关键帧（按时间顺序）" : ""}。` : `附图 ${frames.length} 张是产物${task.type === "video" ? "关键帧（按时间顺序）" : ""}。`,
    ].join("\n\n");
    const messages: PlanningMessage[] = [
        { role: "system", content: SELF_CHECK_SYSTEM_PROMPT },
        { role: "user", content: text, images: [...references, ...frames] },
    ];
    const key = systemAiIdempotencyKey(`agent-self-check-${task.id}-r${round}`, run.userId, run.id, candidate.channel.id, candidate.upstreamModel);
    try {
        const call = await request({
            origin: input.origin,
            cookie: input.cookie,
            candidate,
            messages,
            tool: selfCheckTool,
            headers: selfCheckHeaders(input.cookie, model, key, candidate),
            signal: input.signal,
            allowRepair: false,
            onInvalidResponse: async (headers) => {
                const billing = readSystemAiBilling(headers);
                if (hasSystemAiCharge(billing)) await refund(run.userId, model, billing);
            },
        });
        const parsed = parseSelfCheck(call.arguments);
        if (!parsed) {
            const billing = readSystemAiBilling(call.headers);
            if (hasSystemAiCharge(billing)) await refund(run.userId, model, billing).catch(() => undefined);
            return { status: "skipped", issues: [], round, reason: "自检结果不可用" };
        }
        return { ...parsed, round };
    } catch (error) {
        console.warn("Agent self-check skipped", error instanceof Error ? error.message : error);
        return { status: "skipped", issues: [], round, reason: "自检服务暂时不可用" };
    }
}

async function outputFrames(task: AgentRunTask, origin: string, cookie: string, loadImage: (url: string) => Promise<string>, loadVideoFrames?: SelfCheckDeps["loadVideoFrames"]) {
    const items = taskResultItems(task.result);
    if (task.type === "video") {
        const item = items[0];
        if (!item) return [];
        const frames = loadVideoFrames ? await loadVideoFrames(preferredMediaUrl(item), posterUrls(item), task.seconds).catch(() => [] as string[]) : (await extractVideoKeyframes({ videoUrl: preferredMediaUrl(item), posterUrls: posterUrls(item), origin, cookie, fallbackSeconds: task.seconds }).catch(() => ({ frames: [] as string[] }))).frames;
        return frames.slice(0, SELF_CHECK_MAX_FRAMES);
    }
    const urls = items.flatMap((item) => (preferredMediaUrl(item) ? [preferredMediaUrl(item)!] : [])).slice(0, 2);
    return (await Promise.all(urls.map((url) => loadImage(url).catch(() => "")))).filter(Boolean);
}

export function parseSelfCheck(argumentsText: string): Omit<AgentRunTaskSelfCheck, "round"> | undefined {
    let value: unknown;
    try {
        value = JSON.parse(argumentsText);
    } catch {
        return undefined;
    }
    const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    if (typeof record.passed !== "boolean") return undefined;
    const issues = (Array.isArray(record.issues) ? record.issues : [])
        .map((item) => (typeof item === "string" ? item.replace(/\s+/gu, " ").trim() : ""))
        .filter(Boolean)
        .map((item) => clip(item, 60))
        .slice(0, 3);
    const correction = typeof record.correction === "string" ? clip(record.correction.replace(/\s+/gu, " ").trim(), 160) : "";
    // 判不通过却一条问题都没写：按通过处理（不为说不清的问题重画）。
    if (!record.passed && !issues.length) return { status: "passed", issues: [] };
    return record.passed ? { status: "passed", issues: [] } : { status: "failed", issues, ...(correction ? { correction } : {}) };
}

/** 图片自检没通过时的重画任务：带上修正要求（复用复盘修正标记，用户可见提示词不含它），清掉上一次的子任务身份。 */
export function selfCheckRedoTask(task: AgentRunTask, check: AgentRunTaskSelfCheck): AgentRunTask {
    const correction = check.correction || check.issues.join("；") || "更贴合分镜与参考图";
    return {
        ...task,
        status: "ready",
        prompt: `${stripReviewCorrection(task.prompt)}${REVIEW_CORRECTION_MARKER}看图自检：${correction}`,
        taskId: undefined,
        taskIds: undefined,
        childTasks: undefined,
        assetIds: undefined,
        result: undefined,
        error: undefined,
    };
}

/** 本路是否应在本路内自动重画：只有图片、第 1 轮自检没通过。视频要重新报价确认，只给建议。 */
export function shouldRedoAfterSelfCheck(task: Pick<AgentRunTask, "type">, check: AgentRunTaskSelfCheck | undefined) {
    return Boolean(check && check.status === "failed" && task.type === "image" && check.round < SELF_CHECK_MAX_ROUNDS);
}

/** 自检没通过、又没有自动重画的任务（主要是视频）：给用户一键发送的重画建议（最多 2 条）。 */
export function selfCheckRedoSuggestions(run: Pick<AgentRun, "tasks">) {
    return run.tasks
        .filter((task) => task.selfCheck?.status === "failed" && (task.type === "video" || task.selfCheck.round >= SELF_CHECK_MAX_ROUNDS))
        .slice(0, 2)
        .map((task) => clip(`重画「${task.title}」：${task.selfCheck!.correction || task.selfCheck!.issues[0] || "更贴合分镜"}`, 40));
}

/** 写进视频工作流状态的自检问题（下一轮阶段确认时推荐「重画这些镜头」）。 */
export function selfCheckWorkflowIssues(run: Pick<AgentRun, "tasks">) {
    return run.tasks
        .flatMap((task, index) => (task.selfCheck?.status === "failed" ? [{ index, title: task.title, problem: task.selfCheck.issues.join("；").slice(0, 120), ...(task.selfCheck.correction ? { fix: task.selfCheck.correction } : {}) }] : []))
        .slice(0, 12);
}

export async function refundSelfCheck(userId: string, model: string, billing: { pointsCost?: number; pointsRecordId?: string }) {
    const { refundUserPoints } = await import("@/lib/auth/store");
    if (hasSystemAiCharge(billing)) await refundUserPoints(userId, model, billing.pointsCost!, "text", 1, undefined, billing.pointsRecordId, undefined, { detachedFromTask: true });
}

function selfCheckHeaders(cookie: string, model: string, key: string, candidate: TextPlanningCandidate) {
    const headers = new Headers({ "Content-Type": "application/json", "Idempotency-Key": key, "X-Client-Request-Id": key, ...systemAiBillingHeaders(model, key, candidate.upstreamModel) });
    const workerHeaders = maintenanceWorkerContextHeaders(cookie);
    if (workerHeaders) Object.entries(workerHeaders).forEach(([name, value]) => headers.set(name, value));
    else if (cookie) headers.set("cookie", cookie);
    return headers;
}

function clip(value: string, max: number) {
    return Array.from(value).length > max ? `${Array.from(value).slice(0, max - 1).join("")}…` : value;
}
