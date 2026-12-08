/**
 * 画布 Agent 的「视频引导创作」工作流：用户只说了「我想做个视频」这类模糊需求时，按阶段一步步带用户做出成片。
 *
 * 阶段：定方向 → 故事梗概 → 角色设计 → 场景 → 分镜表 → 分镜图 → 生成视频 → 收尾。
 *
 * 设计：**链式 run**。每个 run 仍是一次完整的「规划（可多次 ask_user）→ 执行 → 完成」，产物照常走计费 / 恢复 / 画布写回；
 * 一个 run 只负责一个「产出画布产物」的阶段（纯提问的阶段可以与下一个产物阶段合并在同一个 run 里）。
 * - 计划里的 videoWorkflow 记录本轮阶段、下一阶段、是否全权委托（autopilot）、简报与分镜；服务端合并上一轮状态，
 *   并在计划落库时记下本轮产物节点（任务输出节点 + 新建文本节点），作为后续阶段的参考图来源（角色一致性）。
 * - run 完成时 run.completed.data.videoWorkflow 告诉前端是否还有下一阶段；前端自动发一条「继续」消息开启下一 run，
 *   下一 run 的规划先请用户确认上一阶段产物（满意继续 / 重画），再推进。
 * - 状态从同会话最近一次带 videoWorkflow 的 run 读出，不依赖前端回传。
 */
import type { AgentRun, AgentRunQuestion, AgentRunQuestionItem } from "./agent-run-store";
import { canvasNodeRefs } from "./agent-canvas-tools";

export const VIDEO_WORKFLOW_STAGES = ["direction", "story", "characters", "scenes", "storyboard", "frames", "video", "wrapup"] as const;
export type VideoWorkflowStage = (typeof VIDEO_WORKFLOW_STAGES)[number];
export const VIDEO_WORKFLOW_STAGE_LABELS: Record<VideoWorkflowStage, string> = {
    direction: "定方向",
    story: "故事梗概",
    characters: "角色设计",
    scenes: "场景",
    storyboard: "分镜表",
    frames: "分镜图",
    video: "生成视频",
    wrapup: "收尾",
};

export type VideoWorkflowShot = { title: string; content: string; shotSize?: string; camera?: string; seconds: number; dialogue?: string };

export type VideoWorkflowState = {
    /** 本轮（最近一轮）处理的阶段。 */
    stage: VideoWorkflowStage;
    /** 下一步要进入的阶段；undefined = 流程结束。 */
    nextStage?: VideoWorkflowStage;
    completedStages: VideoWorkflowStage[];
    skippedStages: VideoWorkflowStage[];
    /** 用户说了「剩下的你定」：后续阶段不再提问（视频报价确认除外）。 */
    autopilot: boolean;
    /** 累积的创作简报（类型 / 时长 / 画幅 / 梗概 / 风格 / 角色设定…），一段中文。 */
    brief?: string;
    shots?: VideoWorkflowShot[];
    /** 各阶段产物的画布节点真实 ID（最近一次为准）。 */
    artifacts: Partial<Record<VideoWorkflowStage, string[]>>;
    /** 本工作流第一轮的 run id。 */
    startedRunId: string;
    /** 用户中途换了话题、计划不再走工作流：流程结束（不展示进度、不续跑）。 */
    abandoned?: boolean;
    /**
     * 用户在确认上一阶段产物时选了重画，但同一轮里还回答了下一阶段的问题：这些回答留在这里，
     * 重画完成、用户确认满意后直接使用，不再重复提问；推进到下一阶段后清空。
     */
    carriedAnswers?: VideoWorkflowCarriedAnswer[];
    /**
     * 本阶段产物的看图自检没通过的镜头（见 agent-run-self-check.ts）：下一轮请用户确认本阶段产物时，把「重画这些镜头」作为推荐选项
     * （走原有的重画路径）。下一轮计划合并后自然清空。
     */
    selfCheckIssues?: VideoWorkflowSelfCheckIssue[];
    updatedAt: number;
};

export type VideoWorkflowSelfCheckIssue = { index: number; title: string; problem: string; fix?: string };

export type VideoWorkflowCarriedAnswer = { question: string; answer: string; stage?: VideoWorkflowStage };
export const VIDEO_WORKFLOW_MAX_CARRIED_ANSWERS = 8;

export const VIDEO_WORKFLOW_MAX_SHOTS = 12;
export const VIDEO_WORKFLOW_ASK_USER_MAX_PER_RUN = 4;
/** 前端自动续跑下一阶段时发的消息前缀（服务端据此识别是工作流续跑）。 */
export const VIDEO_WORKFLOW_CONTINUE_PREFIX = "继续视频创作";

const VIDEO_INTENT = /视频|短片|片子|成片|vlog|宣传片|广告片|微电影|动画片|mv\b|短剧|影片|运镜|分镜/iu;

export function isVideoWorkflowStage(value: unknown): value is VideoWorkflowStage {
    return typeof value === "string" && (VIDEO_WORKFLOW_STAGES as readonly string[]).includes(value);
}

/** 同会话最近一次带工作流状态的 run 的状态（按 createdAt 最新）。 */
export function latestVideoWorkflow(runs: ReadonlyArray<Pick<AgentRun, "id" | "createdAt" | "videoWorkflow">>, excludeRunId?: string) {
    return [...runs].filter((run) => run.id !== excludeRunId && run.videoWorkflow).sort((left, right) => right.createdAt - left.createdAt)[0]?.videoWorkflow;
}

/** 进行中的工作流：还有下一阶段。 */
export function isVideoWorkflowActive(state: VideoWorkflowState | undefined): state is VideoWorkflowState & { nextStage: VideoWorkflowStage } {
    return Boolean(state?.nextStage);
}

/** 本轮规划要不要带上视频引导说明：提到视频，或工作流进行中。 */
export function shouldOfferVideoWorkflow(prompt: string, previous: VideoWorkflowState | undefined) {
    return isVideoWorkflowActive(previous) || prompt.trim().startsWith(VIDEO_WORKFLOW_CONTINUE_PREFIX) || VIDEO_INTENT.test(prompt);
}

export function normalizeVideoWorkflowShots(value: unknown): VideoWorkflowShot[] {
    const list = Array.isArray(value) ? value : [];
    return list
        .flatMap((item): VideoWorkflowShot[] => {
            const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
            const content = text(record.content, 400);
            const title = text(record.title, 40) || (content ? content.slice(0, 16) : "");
            if (!title && !content) return [];
            const seconds = Number(record.seconds);
            return [
                {
                    title: title || "镜头",
                    content,
                    ...(text(record.shotSize, 20) ? { shotSize: text(record.shotSize, 20) } : {}),
                    ...(text(record.camera, 40) ? { camera: text(record.camera, 40) } : {}),
                    seconds: Number.isFinite(seconds) && seconds > 0 ? Math.min(60, Math.max(1, Math.round(seconds))) : 5,
                    ...(text(record.dialogue, 200) ? { dialogue: text(record.dialogue, 200) } : {}),
                },
            ];
        })
        .slice(0, VIDEO_WORKFLOW_MAX_SHOTS);
}

export function videoWorkflowTotalSeconds(shots: readonly VideoWorkflowShot[] | undefined) {
    return (shots || []).reduce((sum, shot) => sum + (Number.isFinite(shot.seconds) ? shot.seconds : 0), 0);
}

/**
 * 计划里的 videoWorkflow 与上一轮状态合并：阶段 / 下一阶段以本轮为准；已完成与跳过的阶段取并集；
 * autopilot 一旦打开保持打开；简报与分镜本轮没写时沿用上一轮；产物只在计划落库时由 withVideoWorkflowArtifacts 写入。
 */
export function mergeVideoWorkflow(planned: unknown, previous: VideoWorkflowState | undefined, runId: string, now = Date.now(), questions: readonly AgentRunQuestion[] = []): VideoWorkflowState | undefined {
    const record = planned && typeof planned === "object" && !Array.isArray(planned) ? (planned as Record<string, unknown>) : undefined;
    if (!record || !isVideoWorkflowStage(record.stage)) return undefined;
    const stage = record.stage;
    const nextStage = isVideoWorkflowStage(record.nextStage) && record.nextStage !== stage ? record.nextStage : undefined;
    const stages = (value: unknown) => (Array.isArray(value) ? value.filter(isVideoWorkflowStage) : []);
    const skipped = new Set<VideoWorkflowStage>([...(previous?.skippedStages || []), ...stages(record.skippedStages)]);
    const completed = new Set<VideoWorkflowStage>([...(previous?.completedStages || []), ...stages(record.completedStages)]);
    // 进入下一阶段 = 它之前的阶段都已完成或跳过；流程结束 = 到本轮阶段为止都完成。
    const doneUntil = nextStage ? VIDEO_WORKFLOW_STAGES.indexOf(nextStage) : VIDEO_WORKFLOW_STAGES.indexOf(stage) + 1;
    VIDEO_WORKFLOW_STAGES.slice(0, doneUntil).forEach((item) => completed.add(item));
    if (nextStage) completed.delete(nextStage);
    skipped.forEach((item) => completed.delete(item));
    const shots = normalizeVideoWorkflowShots(record.shots);
    const carriedAnswers = videoWorkflowCarriedAnswers(previous, stage, questions);
    return {
        stage,
        ...(nextStage ? { nextStage } : {}),
        completedStages: VIDEO_WORKFLOW_STAGES.filter((item) => completed.has(item)),
        skippedStages: VIDEO_WORKFLOW_STAGES.filter((item) => skipped.has(item)),
        autopilot: Boolean(previous?.autopilot) || record.autopilot === true,
        ...(text(record.brief, 2000) || previous?.brief ? { brief: text(record.brief, 2000) || previous?.brief } : {}),
        ...(shots.length ? { shots } : previous?.shots?.length ? { shots: previous.shots } : {}),
        artifacts: { ...(previous?.artifacts || {}) },
        startedRunId: isVideoWorkflowActive(previous) ? previous.startedRunId : runId,
        ...(carriedAnswers.length ? { carriedAnswers } : {}),
        updatedAt: now,
    };
}

const REDRAW_PATTERN = /重画|重做|重新(生成|画|设计|来)|再画|再来一|换一(张|版|个)|不满意/u;
const ADVANCE_PATTERN = /满意|继续|确认|可以了|下一步|就这样/u;

/**
 * 「确认上一阶段产物」类问题：阶段等于待确认阶段（且不是分镜编辑），或候选里同时有推进与重画两类选项。
 * 这类问题必须单独一次 ask_user，不能和下一阶段的问题放在同一张卡片上。
 */
export function isStageConfirmationQuestion(item: Pick<AgentRunQuestionItem, "question" | "options" | "choices" | "stage" | "shots">, confirmStage?: VideoWorkflowStage) {
    if (item.shots?.length) return false;
    if (confirmStage && item.stage === confirmStage) return true;
    const labels = item.choices?.map((choice) => choice.label) || item.options || [];
    return labels.some((label) => REDRAW_PATTERN.test(label)) && (labels.some((label) => ADVANCE_PATTERN.test(label) && !REDRAW_PATTERN.test(label)) || /确认|满意/u.test(item.question));
}

/** 回答是不是「要重画」（交给模型决定的不算）。 */
export function isRedrawAnswer(answer: { answer: string; mode?: string } | undefined) {
    if (!answer || answer.mode) return false;
    return REDRAW_PATTERN.test(answer.answer) && !/^(满意|确认|可以)/u.test(answer.answer.trim());
}

/**
 * 确认问题与其他问题合在一起时拆开：只留确认问题发给用户，其余问题退回给模型，等用户确认满意后再问。
 * 没有确认问题、或只有一个问题时原样返回。
 */
export function splitStageConfirmationQuestions<T extends Pick<AgentRunQuestionItem, "id" | "question" | "options" | "choices" | "stage" | "shots">>(questions: readonly T[], confirmStage?: VideoWorkflowStage): { questions: T[]; deferred: T[] } {
    if (questions.length < 2) return { questions: [...questions], deferred: [] };
    const confirmIndex = questions.findIndex((item) => isStageConfirmationQuestion(item, confirmStage));
    if (confirmIndex < 0) return { questions: [...questions], deferred: [] };
    return { questions: [{ ...questions[confirmIndex], id: "q1" }], deferred: questions.filter((_, index) => index !== confirmIndex) };
}

/**
 * 重画时保留的其他回答：上一轮待确认、本轮阶段仍是上一轮阶段（= 用户选了重画）时，
 * 把本 run 里回答过的非确认问题（以及上一轮已保留的）带进工作流状态；推进到下一阶段时清空。
 */
export function videoWorkflowCarriedAnswers(previous: VideoWorkflowState | undefined, stage: VideoWorkflowStage, questions: readonly AgentRunQuestion[]): VideoWorkflowCarriedAnswer[] {
    if (!previous || !videoWorkflowAwaitingConfirmation(previous) || stage !== previous.stage) return [];
    const fresh = questions.flatMap((question) => {
        if (!question.answeredAt || question.skipped) return [];
        const byId = new Map(question.questions.map((item) => [item.id, item]));
        return (question.answers || []).flatMap((answer): VideoWorkflowCarriedAnswer[] => {
            const item = byId.get(answer.id);
            if (!item || isStageConfirmationQuestion(item, previous.stage) || item.shots?.length) return [];
            const value = answer.mode === "delegate" ? "你来定（按最合理的判断决定）" : answer.mode === "autopilot" ? "剩下的你定" : text(answer.answer, 300);
            return value ? [{ question: text(item.question, 120), answer: value, ...(item.stage ? { stage: item.stage } : {}) }] : [];
        });
    });
    const merged = new Map<string, VideoWorkflowCarriedAnswer>();
    [...(previous.carriedAnswers || []), ...fresh].forEach((item) => merged.set(item.question, item));
    return Array.from(merged.values()).slice(-VIDEO_WORKFLOW_MAX_CARRIED_ANSWERS);
}

/**
 * 只推进阶段、没有任何产物的计划（generation 但 deliverables 与 canvasActions 都为空，且带着合法的 videoWorkflow）：
 * 改成 conversation 收尾，工作流状态照常记录、前端自动进入下一阶段。其他计划原样返回。
 */
export function normalizeVideoWorkflowStagePlan(argumentsText: string) {
    let parsed: Record<string, unknown>;
    try {
        parsed = JSON.parse(argumentsText);
    } catch {
        return argumentsText;
    }
    if (!parsed || typeof parsed !== "object" || parsed.intent !== "generation") return argumentsText;
    const empty = (value: unknown) => value === undefined || value === null || (Array.isArray(value) && value.length === 0);
    const workflow = parsed.videoWorkflow as Record<string, unknown> | null | undefined;
    if (!empty(parsed.deliverables) || !empty(parsed.canvasActions) || !workflow || !isVideoWorkflowStage(workflow.stage)) return argumentsText;
    const next = isVideoWorkflowStage(workflow.nextStage) ? VIDEO_WORKFLOW_STAGE_LABELS[workflow.nextStage] : undefined;
    const reply = typeof parsed.reply === "string" && parsed.reply.trim() ? parsed.reply.trim() : next ? `好的，这一步定下来了，接下来进入「${next}」。` : "好的，已经记下。";
    return JSON.stringify({ ...parsed, intent: "conversation", reply, decisions: [], deliverables: [], canvasActions: [] });
}

/** 计划落库时记下本轮阶段的产物节点；没有新产物（纯提问 / 确认）时保留上一轮该阶段的产物。 */
export function withVideoWorkflowArtifacts(state: VideoWorkflowState, nodeIds: string[]): VideoWorkflowState {
    if (!nodeIds.length) return state;
    return { ...state, artifacts: { ...state.artifacts, [state.stage]: Array.from(new Set(nodeIds)).slice(0, 24) } };
}

/** 计划落库时本轮产物节点：任务输出节点 + 画布操作新建的节点（创意简报 / 分镜表文本）；改已有节点时用目标节点。 */
export function videoWorkflowPlanNodeIds(ops: ReadonlyArray<Record<string, unknown>>, tasks: ReadonlyArray<{ targetNodeId?: string }>) {
    const created = ops.flatMap((op) => (op.type === "add_node" && typeof op.id === "string" && !["brief", "brand-kit", "task"].includes(String(op.nodeType)) ? [op.id] : []));
    const targets = tasks.flatMap((task) => (task.targetNodeId ? [task.targetNodeId] : []));
    return [...created, ...targets];
}

/**
 * 前端阶段进度（计划卡上的阶段条）：每个阶段 done / current / skipped / pending。
 * focus = 正在进行的阶段：本轮开始时是上一轮的 nextStage，计划后是本轮 stage，完成后是 nextStage（流程结束时没有 current）。
 */
export function publicVideoWorkflow(state: VideoWorkflowState | undefined, focus: VideoWorkflowStage | null = state?.stage ?? null) {
    if (!state || state.abandoned) return undefined;
    const focusIndex = focus ? VIDEO_WORKFLOW_STAGES.indexOf(focus) : VIDEO_WORKFLOW_STAGES.length;
    return {
        stage: state.stage,
        ...(focus ? { current: focus, currentLabel: VIDEO_WORKFLOW_STAGE_LABELS[focus] } : {}),
        ...(state.nextStage ? { nextStage: state.nextStage, nextLabel: VIDEO_WORKFLOW_STAGE_LABELS[state.nextStage] } : {}),
        autopilot: state.autopilot,
        stages: VIDEO_WORKFLOW_STAGES.map((stage, index) => ({
            id: stage,
            label: VIDEO_WORKFLOW_STAGE_LABELS[stage],
            status: state.skippedStages.includes(stage) ? "skipped" : stage === focus ? "current" : index < focusIndex || (!focus && state.completedStages.includes(stage)) ? "done" : "pending",
        })),
        ...(state.shots?.length ? { shotCount: state.shots.length, totalSeconds: videoWorkflowTotalSeconds(state.shots) } : {}),
    };
}

/** 规划系统提示里的「视频引导创作」工作流说明（内置 Skill）。 */
/**
 * 视频引导工作流说明。不给 focus = 完整说明（旧行为）；给 focus 时按当前阶段裁剪：
 * - 新开工作流（没有进行中的阶段）：只带前 4 个阶段（定方向 → 场景）的做法；
 * - 进行中：只带下一阶段和它之后一个阶段的做法，有待确认产物时才带「确认上一阶段」的规则。
 * 每轮的具体第一步另由 videoWorkflowContextMessage 给出，所以裁掉的阶段说明不影响本轮。
 */
export function videoWorkflowInstructions(focus?: { nextStage?: VideoWorkflowStage | null; awaitingConfirmation?: boolean }) {
    const stages = VIDEO_WORKFLOW_STAGES.map((stage, index) => `${index + 1}.${VIDEO_WORKFLOW_STAGE_LABELS[stage]}(${stage})`).join(" → ");
    const lines = [
        "【内置工作流：视频引导创作】",
        `适用：用户想做视频但没有说清主题和内容（如「我想做个视频」「生成个视频」），或下方给出了进行中的 videoWorkflow。这时不要直接出整套生成计划，而是按阶段带用户一步步做出成片：${stages}。`,
        "需求已经回答了某个阶段（例如已说明类型、时长、画幅，或已给出完整故事）就跳过该阶段（写进 skippedStages / completedStages），不要重复问。需求本身已经很具体（主题、内容、时长都清楚）时可以不走本工作流，videoWorkflow 填 null。",
        "提问规则（ask_user）：每个问题的 options 必须根据用户到目前为止说过的话和已定的方向现场生成 2–4 个具体候选，不要套用固定清单；每个候选 label 简短（≤16 字），description 用一句话说明这个选项意味着什么，把你最推荐的一个 recommended=true；问题带上 stage。界面始终会给用户自由输入框、「你来定」和「剩下的你定」，不要把它们写进 options。用户回答「你来定」= 这个问题由你决定；回答「剩下的你定」= 之后所有阶段都由你自主完成、不再提问（autopilot=true）。",
        "每个 run 只推进一个「产出画布产物」的阶段：纯提问的阶段（定方向）可以和后面的产物阶段放在同一个 run 里连续提问。计划里必须填写 videoWorkflow：stage=本轮产出产物的阶段，nextStage=下一步要进入的阶段（流程结束填 null），completedStages/skippedStages 写到目前为止完成与跳过的阶段，brief 写累积的创作简报（类型、时长、画幅、梗概、风格、角色与场景设定），shots 写当前分镜（没有时 null）。本轮结束后界面会自动开启下一阶段。",
        "各阶段做法：",
        "1.定方向：一次 ask_user 最多 3 个问题（视频类型、总时长、画幅），不产出产物，直接进入故事梗概。",
        "2.故事梗概：ask_user 给 2–3 个一句话故事构想（label=标题，description=一句话梗概），用户选定或修改后，用 canvasActions 的 create_node(nodeType=text) 新建「创意简报」文本节点（Markdown：类型、时长、画幅、梗概、风格、角色设想），deliverables=[]，nextStage=characters。",
        "3.角色设计：先 ask_user 问角色数量与外形/风格（候选根据梗概生成），再为每个角色规划一个 image 任务「角色设定·<角色名>」：同一张图里同一角色的正面与侧面全身，纯色背景，ratio=16:9，不要文字；nextStage=scenes。",
        "4.场景：同样先问（主要场景与氛围），再为每个主场景规划 image 任务「场景·<名称>」，画幅与视频一致，referenceNodeIds 留空；nextStage=storyboard。",
        "下一个 run 开始时（上下文 videoWorkflow.awaitingConfirmation 非空）必须先 ask_user 请用户确认上一阶段的产物（stage 为该阶段）：候选里给出「满意，继续下一步」这一类推进选项（recommended）和针对具体产物的重画选项（如「重画角色·小林」）。用户要重画：规划对应 image 任务并把 targetNodeId 设为要重画的节点短 ID，stage 仍是该阶段、nextStage 不变；满意：进入下一阶段。确认问题必须单独作为一次 ask_user 的唯一问题，不要把下一阶段的问题放进同一次 ask_user（会被拆开，其余问题不会发给用户）；用户确认满意后再提下一阶段的问题。autopilot=true 时跳过确认。",
        "5.分镜表：根据简报、角色、场景写出分镜（每镜：title、content 画面内容、shotSize 景别、camera 运镜、seconds 时长、dialogue 台词，总时长贴近用户要的时长，最多 12 镜），用 ask_user 的 shots 字段交给用户编辑（问题如「分镜表如下，可以改时长、增删镜头」，options 给「确认分镜」等，stage=storyboard）。用户回答里的 shots 是最终分镜，以它为准。",
        "6.分镜图：分镜确定后在同一个 run 里用 create_node 新建「分镜表」文本节点（Markdown 表格：镜号、画面、景别、运镜、时长、台词），并为每一镜规划一个 image 任务「分镜图·镜头N」作为该镜视频的首帧，ratio 与视频一致，referenceNodeIds 填已确认的角色设定图与对应场景图的节点短 ID（保持角色一致）；stage=frames，nextStage=video，shots 写最终分镜。",
        "7.生成视频：确认分镜图后，为每一镜按镜号顺序规划一个 video 任务「镜头N·标题」，seconds=该镜时长，ratio 与视频一致，prompt 写该镜画面内容 + 运镜 + 台词/氛围，referenceNodeIds 第一个填该镜分镜图的节点短 ID（作为首帧），可再加角色设定图；服务端会让用户在报价卡上确认后再按镜头顺序生成。stage=video，nextStage=null。",
        "8.收尾：视频生成完后系统会自动点评并给出下一步建议，不需要单独规划。",
        "referenceNodeIds 只能填画布上已存在的节点短 ID（见 videoWorkflow.artifacts 与 canvasSnapshot）；没有时填 null。",
    ];
    if (!focus) return lines.join("\n");
    // lines 下标：0–5 通用规则，6–9 阶段 1–4，10 确认上一阶段，11–14 阶段 5–8，15 参考节点规则。
    const stepLines: Record<VideoWorkflowStage, number[]> = { direction: [6], story: [7], characters: [8], scenes: [9], storyboard: [11, 12], frames: [12], video: [13], wrapup: [14] };
    const next = focus.nextStage;
    const wanted = new Set<number>([0, 1, 2, 3, 4, 5]);
    if (!next) [6, 7, 8, 9].forEach((index) => wanted.add(index));
    else {
        const position = VIDEO_WORKFLOW_STAGES.indexOf(next);
        for (const stage of VIDEO_WORKFLOW_STAGES.slice(position, position + 2)) stepLines[stage].forEach((index) => wanted.add(index));
        if (focus.awaitingConfirmation) wanted.add(10);
        if (position >= VIDEO_WORKFLOW_STAGES.indexOf("characters")) wanted.add(15);
    }
    return lines.filter((_line, index) => wanted.has(index)).join("\n");
}

/** 需要用户确认的图片产物阶段（角色 / 场景 / 分镜图）：下一个 run 先请用户确认或重画；autopilot 时跳过。 */
const CONFIRM_STAGES = new Set<VideoWorkflowStage>(["characters", "scenes", "frames"]);

export function videoWorkflowAwaitingConfirmation(state: VideoWorkflowState) {
    return Boolean(state.nextStage && !state.autopilot && CONFIRM_STAGES.has(state.stage) && state.artifacts[state.stage]?.length);
}

/** 本轮的具体做法（给弱一些的模型一个明确的第一步）。 */
export function videoWorkflowNextAction(state: VideoWorkflowState) {
    const next = state.nextStage;
    if (!next) return "流程已结束，按用户本轮的新要求处理；不再继续工作流时 videoWorkflow 填 null。";
    const label = VIDEO_WORKFLOW_STAGE_LABELS[state.stage];
    const confirm = videoWorkflowAwaitingConfirmation(state)
        ? `第一步先调用 ask_user（stage=${state.stage}）请用户确认「${label}」的产物：一个推进选项（如「满意，继续${VIDEO_WORKFLOW_STAGE_LABELS[next]}」，recommended=true）+ 针对具体产物的重画选项；这次 ask_user 只放这一个确认问题，不要合并下一阶段的问题；用户要重画就只规划重画任务（targetNodeId=要重画的节点短 ID，videoWorkflow.stage=${state.stage}，nextStage=${next}），满意才继续下面的步骤。`
        : "";
    const ask = (question: string, plan: string) => (state.autopilot ? `不要提问，直接按最合理的判断${plan}` : `先调用 ask_user（${question}）；拿到回答后${plan}`);
    const steps: Record<VideoWorkflowStage, string> = {
        direction: ask("stage=direction，一次问视频类型、总时长、画幅", "进入故事梗概。"),
        story: ask("stage=story，给 2–3 个一句话故事构想", "调用 create_agent_plan：canvasActions 新建「创意简报」文本节点，deliverables=[]，videoWorkflow.stage=story，nextStage=characters。"),
        characters: ask("stage=characters，根据简报问角色数量与外形/风格", "调用 create_agent_plan：每个角色一个 image 任务「角色设定·<角色名>」（同一角色正面 + 侧面全身、纯色背景、ratio=16:9），videoWorkflow.stage=characters，nextStage=scenes。"),
        scenes: ask("stage=scenes，根据简报问主要场景与氛围", "调用 create_agent_plan：每个主场景一个 image 任务「场景·<名称>」（画幅与视频一致），videoWorkflow.stage=scenes，nextStage=storyboard。"),
        storyboard: state.autopilot
            ? "直接写好分镜，调用 create_agent_plan：canvasActions 新建「分镜表」文本节点，每一镜一个 image 任务「分镜图·镜头N」（referenceNodeIds=角色设定图 + 对应场景图），videoWorkflow.stage=frames，nextStage=video，shots=分镜。"
            : "写好分镜后调用 ask_user（stage=storyboard，shots=分镜，options 如「确认分镜」）让用户编辑；拿到最终分镜后调用 create_agent_plan：canvasActions 新建「分镜表」文本节点，每一镜一个 image 任务「分镜图·镜头N」（referenceNodeIds=角色设定图 + 对应场景图的短 ID），videoWorkflow.stage=frames，nextStage=video，shots=最终分镜。",
        frames: "按分镜为每一镜规划 image 任务「分镜图·镜头N」（referenceNodeIds=角色设定图 + 对应场景图），videoWorkflow.stage=frames，nextStage=video。",
        video: "调用 create_agent_plan：按镜号顺序每一镜一个 video 任务「镜头N·标题」，seconds=该镜时长，referenceNodeIds 第一个填该镜分镜图短 ID（首帧），videoWorkflow.stage=video，nextStage=null。",
        wrapup: "流程已到收尾，videoWorkflow.stage=wrapup，nextStage=null。",
    };
    return `${confirm}${steps[next]}`;
}

/** 规划输入里给模型看的工作流状态（作为一条用户消息追加）。 */
export function videoWorkflowContextMessage(state: VideoWorkflowState | undefined, snapshot: unknown) {
    if (!state) return undefined;
    const refs = canvasNodeRefs(snapshot);
    const describe = (ids: string[] | undefined) =>
        (ids || [])
            .map((id) => {
                const node = refs.nodes.get(id);
                if (!node) return undefined;
                return `${refs.idToRef.get(id) || id}「${node.title || "未命名"}」`;
            })
            .filter(Boolean)
            .join("、");
    const artifacts = VIDEO_WORKFLOW_STAGES.flatMap((stage) => {
        const list = describe(state.artifacts[stage]);
        return list ? [`- ${VIDEO_WORKFLOW_STAGE_LABELS[stage]}：${list}`] : [];
    });
    const awaiting = videoWorkflowAwaitingConfirmation(state) ? VIDEO_WORKFLOW_STAGE_LABELS[state.stage] : undefined;
    const lines = [
        "videoWorkflow（进行中的视频引导创作，按内置工作流继续，计划里必须填写 videoWorkflow）：",
        `- 已完成阶段：${state.completedStages.map((stage) => VIDEO_WORKFLOW_STAGE_LABELS[stage]).join("、") || "无"}`,
        ...(state.skippedStages.length ? [`- 跳过阶段：${state.skippedStages.map((stage) => VIDEO_WORKFLOW_STAGE_LABELS[stage]).join("、")}`] : []),
        `- 上一轮阶段：${VIDEO_WORKFLOW_STAGE_LABELS[state.stage]}(${state.stage})`,
        `- 本轮要推进的阶段：${state.nextStage ? `${VIDEO_WORKFLOW_STAGE_LABELS[state.nextStage]}(${state.nextStage})` : "流程已结束"}`,
        `- awaitingConfirmation：${awaiting ? `${awaiting}（先请用户确认这些产物）` : "无"}`,
        `- autopilot（剩下的你定）：${state.autopilot ? "是，不要再提问，直接按最合理的判断推进" : "否"}`,
        ...(state.carriedAnswers?.length ? ["- 用户已经回答过的问题（确认满意、进入下一阶段时直接使用，不要再问）：", ...state.carriedAnswers.map((item) => `  · ${item.question} → ${item.answer}`)] : []),
        ...(state.brief ? [`- 创作简报：${state.brief}`] : []),
        ...(artifacts.length ? ["- 各阶段产物节点（可作为 referenceNodeIds）：", ...artifacts] : []),
        `- 本轮做法：${videoWorkflowNextAction(state)}`,
        ...(state.selfCheckIssues?.length
            ? [
                  "- 上一阶段产物的看图自检发现以下问题。请用户确认上一阶段产物时，把「重画这些镜头」作为推荐选项（写明镜头与问题）；用户选重画时只重画这些镜头，并把修正要求写进提示词：",
                  ...state.selfCheckIssues.map((issue) => `  · 第 ${issue.index + 1} 项「${issue.title}」：${issue.problem}${issue.fix ? `（修正：${issue.fix}）` : ""}`),
              ]
            : []),
        ...(state.shots?.length
            ? [
                  `- 当前分镜（共 ${state.shots.length} 镜，${videoWorkflowTotalSeconds(state.shots)} 秒）：`,
                  ...state.shots.map((shot, index) => `  ${index + 1}. ${shot.title}｜${shot.content}｜${shot.shotSize || "-"}｜${shot.camera || "-"}｜${shot.seconds}s｜${shot.dialogue || "-"}`),
              ]
            : []),
    ];
    return lines.join("\n");
}

/** run.completed 携带给前端的工作流信息：还有下一阶段时前端自动续跑。 */
export function videoWorkflowCompletionData(run: Pick<AgentRun, "videoWorkflow">) {
    const state = run.videoWorkflow;
    if (!state || state.abandoned) return {};
    return { videoWorkflow: { ...publicVideoWorkflow(state, state.nextStage ?? null)!, ...(state.nextStage ? { continuePrompt: videoWorkflowContinuePrompt(state.nextStage) } : {}) } };
}

export function videoWorkflowContinuePrompt(stage: VideoWorkflowStage) {
    return `${VIDEO_WORKFLOW_CONTINUE_PREFIX}：进入「${VIDEO_WORKFLOW_STAGE_LABELS[stage]}」`;
}

/** 中间阶段完成时的回复：说明本阶段做好了、接下来进入哪一阶段（不跑复盘发言）。 */
export function videoWorkflowStageReply(run: Pick<AgentRun, "videoWorkflow">, fallback: string) {
    const state = run.videoWorkflow;
    if (!state?.nextStage || state.abandoned) return fallback;
    return `「${VIDEO_WORKFLOW_STAGE_LABELS[state.stage]}」已完成，接下来进入「${VIDEO_WORKFLOW_STAGE_LABELS[state.nextStage]}」。`;
}

/** 收尾复盘只在流程最后一个产物阶段（或非工作流 run）做：中间阶段由下一 run 的确认问题接上。 */
export function shouldReflectVideoWorkflow(run: Pick<AgentRun, "videoWorkflow">) {
    return !run.videoWorkflow?.nextStage;
}

function text(value: unknown, max: number) {
    return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "";
}
