import { callTokenUsage, checkAgentRunBudget, createAgentRunUsageMeter, estimateAgentRunTaskPoints, type AgentRunBudgetCheck } from "./agent-run-usage";
import { getAuthSettings } from "@/lib/auth/store";
import { nanoid } from "nanoid";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { systemAiIdempotencyKey } from "@/lib/server/system-ai-billing";
import { getAgentRun, listAgentRuns, updateAgentRunById, type AgentRun } from "@/lib/server/agent-run-store";
import { agentPlannerSystemPrompt, agentPlanReply, assetAccessUrl, buildAgentPlannerInput, conversationFallbackReply, plannerAgentSkills, prioritizeAgentPlannerModels, selectAgentSkills, taskPlanSummary } from "@/lib/server/agent-run-surface-policy";
import { getCreativeAssetsByIds, getCreativeConversationContext, listRecentCreativeMediaAssets } from "@/lib/server/creative-runtime-store";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { AgentPlanInvalidError, parseAgentPlanCall, type AgentFunctionCallResult } from "./agent-function-call";
import { agentPlanDraftItem, createIncrementalPlanParser, type AgentPlanDraftItem } from "./agent-plan-stream-parser";
import { executePlannerReadTool, loadPlannerCanvasView, type PlannerCanvasView } from "./agent-planner-tools";
import { createPlanningEventSink, type PlanningEventSink } from "./agent-planning-events";
import { AGENT_PLANNER_REACT_ENABLED, runAgentPlanningLoop, type PlanningLoopAudit } from "./agent-planning-loop";
import { agentAskUserToolFor, agentRunInteractionContext, askAgentRunUser, drainAgentRunSteers, watchAgentRunSteers } from "./agent-run-interaction";
import { agentPlanMentionsAudio, agentPlanToolFor } from "./agent-plan-schema";
import { getCanvasProject } from "@/lib/server/canvas-project-store";
import { agentPlanRawIssues, agentPlanRepairMessages, checkAgentPlanV2 } from "./agent-plan-semantics";
import { AgentPlanValidationError } from "./agent-plan-schema";
import { buildAgentPromptSources } from "./agent-prompt-sources";
import { canvasNodeRefs, deleteConfirmationDigest, deleteConfirmationText, resolveCanvasNodeRef, type AgentCanvasActionPlan, type AgentCanvasDeleteConfirmation } from "./agent-canvas-tools";
import type { AgentPlan } from "./agent-run-validation";
import { agentModelSupportsVision, extractVideoKeyframes, loadVisionImage } from "./agent-vision";
import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import { agentModelOptions, agentPlanFallbackExample, agentPlanTool, canContinue, directAgentPlan, directGenerationPreferences, executeTasks, normalizeTasks, planToOps, readFunctionCallResult, refundFunctionCall, requestFunctionCall, requestPlanningStepCall } from "./agent-run-execution";
import { isExplicitProjectHandoffRequest, normalizeAgentProjectHandoff } from "./agent-run-project-handoff";
import { cleanCanvasNodePrompt, normalizeCanvasPlanForSelection, selectedCanvasReferenceNodes } from "./agent-run-task-input";
import { GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { planningStepUnsupportedReason, rankTextPlanningCandidates, type PlanningMessage } from "@/lib/server/text-planning-runtime";
import { filterAgentPlannerModels } from "@/lib/server/agent-run-planning-profile";
import { buildAgentRunPlannerAudit } from "@/lib/server/agent-run-audit";
import { agentRequestDigest, buildAgentRequest, serializeAgentRequest } from "@/lib/server/agent-prompt-json";
import { orderCreativeAssetsByIds } from "@/lib/creative-asset-references";
import { agentRunVideoQuoteTotalPoints, quoteAgentVideoTasks } from "./agent-run-video-quotes";
import { costlyAutoApproved, taskOverwriteTargets } from "./agent-tool-risk";
import { agentRunCanvasSnapshot } from "./agent-run-canvas-snapshot";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { ModelUnavailableError } from "@/lib/model-availability";
import { agentUpstreamExcerpt, logAgentUpstreamRaw } from "./agent-run-upstream-log";
import { previousReviewForPlanner } from "./agent-run-review-correction";
import { isVideoWorkflowActive, latestVideoWorkflow, videoWorkflowAwaitingConfirmation, mergeVideoWorkflow, normalizeVideoWorkflowStagePlan, publicVideoWorkflow, shouldOfferVideoWorkflow, VIDEO_WORKFLOW_ASK_USER_MAX_PER_RUN, videoWorkflowCompletionData, videoWorkflowContextMessage, videoWorkflowInstructions, videoWorkflowPlanNodeIds, withVideoWorkflowArtifacts } from "./agent-video-workflow";

const globalAgentExecutors = globalThis as typeof globalThis & { __vozebProAgentRunControllers?: Map<string, AbortController> };
const controllers = (globalAgentExecutors.__vozebProAgentRunControllers ??= new Map<string, AbortController>());

/** 规划检查点的体积上限（字符）：超过就不存，续跑退回更早的检查点或从头规划。 */
const AGENT_PLANNING_CHECKPOINT_MAX_CHARS = 400_000;

export function abortAgentRun(id: string) {
    controllers.get(id)?.abort();
}

export async function executeAgentRun(run: AgentRun, origin: string, cookie: string) {
    abortAgentRun(run.id);
    const controller = new AbortController();
    const executionId = nanoid();
    let acceptedPlan: { userId: string; model: string; channelId: string; upstreamModel: string; call: AgentFunctionCallResult; observationCharges?: AgentFunctionCallResult[] } | undefined;
    let planningEvents: PlanningEventSink | undefined;
    let planningPersisted = false;
    let usageMeter: ReturnType<typeof createAgentRunUsageMeter> | undefined;
    let failureStage: NonNullable<AgentRun["failureStage"]> = run.tasks.length ? "task_execution" : "planning";
    const candidateFailures: NonNullable<AgentRun["candidateFailures"]> = [];
    const refundAcceptedPlan = async () => {
        if (!acceptedPlan || planningPersisted) return;
        const { userId, model, call, observationCharges = [] } = acceptedPlan;
        acceptedPlan = undefined;
        // 计划没能落库：最终计划轮与多轮规划的观察轮一并退回。
        await refundFunctionCall(userId, model, call);
        for (const charge of observationCharges) await refundFunctionCall(userId, model, charge);
    };
    controllers.set(run.id, controller);
    // 规划中途被打断（服务重启 / 暂停后恢复）：run 仍是 running 且还没有任务。这时不发 run.planning（前端会清空过程区），
    // 而是发 run.planning.resumed，从规划检查点续跑。
    const resumingPlanning = run.status === "running" && !run.tasks.length;
    try {
        const claimed = await updateAgentRunById(
            run.id,
            {
                status: "running",
                executionId,
                timings: {
                    ...(run.timings || { requestAcceptedAt: run.createdAt }),
                    // 排队段：第一次被执行器认领的时刻（之后的重新认领不覆盖）。
                    ...(run.timings?.executorClaimedAt ? {} : { executorClaimedAt: Date.now() }),
                    ...(run.tasks.length ? {} : { planningStartedAt: Date.now() }),
                },
            },
            { type: run.tasks.length ? "run.resumed" : resumingPlanning ? "run.planning.resumed" : "run.planning" },
            ["planning", "running"],
        );
        if (!claimed) return;
        if (claimed.tasks.length) {
            failureStage = "task_execution";
            const settings = await getAuthSettings();
            await executeTasks(run.id, origin, cookie, executionId, settings);
            return;
        }
        // 只有用户明确要求「绕过规划直接生成」才跳过规划模型；仅选了生成模型仍然走规划（生成模型只作为规划时的优先选择）。
        const directModelSelection = Boolean(claimed.bypassPlanning && claimed.requestedModelIds?.length);
        const usesMemoryCandidates = !directModelSelection && claimed.surface === "chat" && claimed.referencedAssetIds.length === 0;
        const [settings, loadedExplicitAssets, conversationContext, memoryAssets, previousRuns] = await Promise.all([
            getAuthSettings(),
            getCreativeAssetsByIds(claimed.referencedAssetIds, claimed.userId),
            getCreativeConversationContext(claimed.conversationId, claimed.userId, claimed.id),
            usesMemoryCandidates ? listRecentCreativeMediaAssets(claimed.conversationId, claimed.userId, 6) : Promise.resolve([]),
            // 复盘回织：同一会话上一轮复盘若仍有未解决问题，下一轮规划要看到它（只读最近几轮，失败不影响规划）。
            directModelSelection ? Promise.resolve([] as AgentRun[]) : Promise.resolve().then(() => listAgentRuns({ userId: claimed.userId, conversationId: claimed.conversationId, statuses: ["completed"], limit: 3 })).catch(() => [] as AgentRun[]),
        ]);
        const explicitAssets = orderCreativeAssetsByIds(loadedExplicitAssets, claimed.referencedAssetIds);
        const allModels = agentModelOptions(settings);
        const availableModels = prioritizeAgentPlannerModels(filterAgentPlannerModels(allModels, claimed), claimed, settings);
        const skillOptions = plannerAgentSkills(settings, claimed);
        const skills = selectAgentSkills(settings, claimed.surface, claimed.selectedSkillIds);
        if (!(await canContinue(run.id, executionId))) return;
        if (directModelSelection) {
            const requestedModelIds = claimed.requestedModelIds || [];
            const directModelOptions = claimed.generationPreferences?.mode ? availableModels : allModels;
            const selectedModels = requestedModelIds.map((id) => directModelOptions.find((item) => item.id === id && item.capability !== "text")).filter((item): item is ReturnType<typeof agentModelOptions>[number] => Boolean(item));
            if (selectedModels.length !== requestedModelIds.length) throw new Error("部分所选模型当前不可用，请重新选择");
            const plan = directAgentPlan(selectedModels, claimed.prompt, claimed.referencedAssetIds, claimed.generationPreferences);
            // 直选模型 = 用户绕过规划、指定模型直接生成：生成模型只收到用户原话（+ 明确引用素材），
            // 不再把会话摘要 / 画布快照 / 短剧快照的内部 JSON 拼进提示词（会污染画面、挤占视频模型提示词长度、与原话 keep 语义冲突）。
            const tasks = normalizeTasks(plan, skills, settings, claimed.snapshot, claimed.prompt, claimed.surface, explicitAssets, claimed.requestedImageSize, directGenerationPreferences(claimed.generationPreferences));
            // 创作页直接生图/生视频（用户已明确选模式并点生成）不走报价确认：
            // 报价确认只用于 agent 自主规划，避免 agent 自动操作超支；用户主动点生成的直接执行。
            const directMode = Boolean(claimed.generationPreferences?.mode);
            const quotePlan = directMode
                ? { tasks, videoQuoteDigest: undefined }
                : await quoteAgentVideoTasks({ run: claimed, tasks, origin, cookie, settings, deferDependencyTasks: true });
            if (!(await canContinue(run.id, executionId))) {
                await refundAcceptedPlan();
                return;
            }
            await updateAgentRunById(run.id, {}, { type: "skills.selected", data: { skills: skills.map((skill) => ({ id: skill.id, name: skill.name })) } }, ["running"], executionId);
            const decisions = agentRunDecisions(plan.decisions);
            const event = claimed.surface === "canvas" ? { type: "canvas.ops", data: { ops: planToOps(plan, quotePlan.tasks, run.id, claimed.snapshot), reply: plan.reply, ...(decisions ? { decisions } : {}) } } : { type: "run.planned", data: { reply: plan.reply, tasks: quotePlan.tasks.map(taskPlanSummary) } };
            // 本次预算：直选模型没有规划费用，预计花费 = 任务积分；超出且没有视频报价确认时先停下请用户确认。
            const directUsage = createAgentRunUsageMeter(claimed.usage);
            directUsage.setEstimatedTaskPoints(estimateAgentRunTaskPoints(quotePlan.tasks, settings));
            const directBudget = budgetGate(claimed, directUsage.snapshot().textPoints, directUsage.snapshot().estimatedTaskPoints || 0, quotePlan.videoQuoteDigest);
            const directAwaiting = Boolean(quotePlan.videoQuoteDigest || directBudget.exceeded);
            const planned = await updateAgentRunById(
                run.id,
                {
                    status: directAwaiting ? "awaiting_confirmation" : "running",
                    tasks: quotePlan.tasks,
                    videoQuoteDigest: quotePlan.videoQuoteDigest,
                    pendingCanvasPlan: pendingCanvasPlan(quotePlan.videoQuoteDigest || (directBudget.exceeded ? directBudget.digest : undefined), event),
                    ...(directBudget.exceeded ? { budgetConfirmation: budgetConfirmationOf(directBudget) } : {}),
                    usage: directUsage.snapshot(),
                    foundation: plan.foundation,
                    decisions,
                    reviewed: false,
                    plannerAudit: buildAgentRunPlannerAudit({ mode: "direct", skills }),
                    timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() },
                },
                quotePlan.videoQuoteDigest
                    ? { type: "run.quote_confirmation_required", data: { quoteDigest: quotePlan.videoQuoteDigest, ...(plan.reply?.trim() ? { reply: plan.reply.trim() } : {}), ...budgetWarning(claimed, directUsage.snapshot()) } }
                    : directBudget.exceeded
                      ? budgetConfirmationEvent(directBudget, plan.reply?.trim())
                      : event,
                ["running"],
                executionId,
            );
            if (!planned) {
                await refundAcceptedPlan();
                return;
            }
            if (directAwaiting) {
                planningPersisted = true;
                const awaiting = await updateAgentRunById(run.id, { executionId: undefined }, undefined, ["awaiting_confirmation"], executionId);
                if (!awaiting) return;
                await scheduleGenerationTask("agent", run.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "awaiting_confirmation" });
                return;
            }
            await executeTasks(run.id, origin, cookie, executionId, settings);
            return;
        }
        const referencedAssets = usesMemoryCandidates ? memoryAssets : explicitAssets;
        const referenceSource = claimed.referencedAssetIds.length ? "current-turn-explicit" : usesMemoryCandidates && referencedAssets.length ? "conversation-memory-candidates" : "none";
        // 规划模型：用户本轮显式指定的文本模型优先，否则用后台默认文本模型。服务端再次校验必须是可用的文本逻辑模型。
        const requestedPlannerModel = claimed.plannerModelId?.trim();
        const model = requestedPlannerModel || settings.defaultModels.textModel;
        const candidates = resolveLogicalModelCandidates(settings, "text", model);
        if (!model || !candidates.length)
            throw new ModelUnavailableError("text", requestedPlannerModel ? `所选规划模型「${requestedPlannerModel}」不可用，请重新选择` : "后台尚未配置可用的默认文本模型（defaultModels.textModel 为空或没有可用渠道）");
        const fallbackExample = agentPlanFallbackExample(availableModels);
        const plannerContext = buildAgentPlannerInput(claimed, conversationContext, referencedAssets, referenceSource, skillOptions, availableModels, settings, previousReviewForPlanner(previousRuns, claimed.id));
        // 规划看图：本轮选中的画布图片 / 明确附件图片按顺序随消息发给规划模型（最多 4 张），visualInputs 写清顺序对应关系。
        // 看图只是增强：取图任何异常都退回纯文本规划，不能让整轮失败（第三轮回归：取图异常曾直接 run.failed）。
        const planningImages = await plannerVisualInputs(claimed, referencedAssets, referenceSource, origin, cookie).catch((error: unknown) => {
            console.warn("Agent planner visual inputs unavailable, planning text-only", error instanceof Error ? error.message : error);
            return [] as Awaited<ReturnType<typeof plannerVisualInputs>>;
        });
        if (planningImages.length) plannerContext.input.visualInputs = planningImages.map(({ label, title }, index) => ({ index: index + 1, label, title }));
        if (!(await updateAgentRunById(run.id, { plannerContext: plannerContext.summary }, { type: "skills.selected", data: { skills: skills.map((skill) => ({ id: skill.id, name: skill.name })) } }, ["running"], executionId))) return;
        const plannerRequest = buildAgentRequest(claimed, plannerContext.input);
        // 视频引导创作：提到视频或工作流进行中时，系统提示追加内置工作流说明，规划输入追加当前阶段状态。
        const previousWorkflow = claimed.surface === "canvas" ? latestVideoWorkflow(previousRuns, claimed.id) : undefined;
        const videoGuided = claimed.surface === "canvas" && shouldOfferVideoWorkflow(claimed.prompt, previousWorkflow);
        const activeWorkflow = videoGuided && isVideoWorkflowActive(previousWorkflow) ? previousWorkflow : undefined;
        const workflowContext = activeWorkflow ? videoWorkflowContextMessage(activeWorkflow, claimed.snapshot) : undefined;
        // 提示词按本轮请求裁剪（画布入口）：只带与请求相关的规则、工具字段和当前视频阶段的说明；其他入口保持完整提示词。
        const canvasScoped = claimed.surface === "canvas";
        const audioRelevant = agentPlanMentionsAudio(claimed.prompt, claimed.generationPreferences?.mode);
        const planTool = canvasScoped ? agentPlanToolFor({ videoGuided, audio: audioRelevant, projectHandoff: false }) : agentPlanTool;
        const askTool = agentAskUserToolFor({ videoGuided });
        const videoPreferences = claimed.generationPreferences?.video;
        const workflowInstructions = videoGuided ? `\n\n${videoWorkflowInstructions(canvasScoped ? { nextStage: activeWorkflow?.nextStage ?? null, awaitingConfirmation: Boolean(activeWorkflow && videoWorkflowAwaitingConfirmation(activeWorkflow)) } : undefined)}` : "";
        const systemPrompt = (nativeTools: boolean) =>
            `${agentPlannerSystemPrompt(
                claimed.surface,
                fallbackExample,
                settings.site.title,
                skills,
                canvasScoped
                    ? {
                          nativeTools,
                          requestedModels: Boolean(claimed.requestedModelIds?.length),
                          visualInputs: planningImages.length > 0,
                          referencedAssets: referencedAssets.length > 0,
                          audio: audioRelevant,
                          generationPreferences: Boolean(claimed.generationPreferences),
                          videoReferenceMode: Boolean(videoPreferences?.referenceMode || videoPreferences?.firstFrameAssetId || videoPreferences?.lastFrameAssetId),
                      }
                    : undefined,
            )}${workflowInstructions}`;
        const planningInput: Array<{ role: string; content: string; images?: string[] }> = [
            {
                role: "system",
                content: systemPrompt(false),
            },
            {
                role: "user",
                content: serializeAgentRequest(plannerRequest),
                ...(planningImages.length ? { images: planningImages.map((image) => image.url) } : {}),
            },
            ...(workflowContext ? [{ role: "user", content: workflowContext }] : []),
        ];
        if (activeWorkflow) await updateAgentRunById(run.id, {}, { type: "run.video_workflow", data: publicVideoWorkflow(activeWorkflow, activeWorkflow.nextStage ?? null) }, ["running"], executionId);
        const contextDigest = agentRequestDigest(plannerRequest);
        /** ask_user 候选不合格时的一次修复机会（整个 run 共用）。 */
        const optionRepair = { used: false };
        const textOnlyPlanningInput = planningInput.map(({ images: _images, ...message }: { role: string; content: string; images?: string[] }) => message);
        if (
            !(await updateAgentRunById(
                run.id,
                {
                    promptSchemaVersion: plannerRequest.schema,
                    promptTransport: "json",
                    contextDigest,
                    plannerStreamMode: undefined,
                    plannerStreamFallbackReason: undefined,
                },
                { type: "run.planning.context_ready" },
                ["running"],
                executionId,
            ))
        )
            return;
        const promptSources = buildAgentPromptSources(claimed.prompt, conversationContext);
        const semanticContext = { sources: promptSources, surface: claimed.surface, snapshot: claimed.snapshot, runId: run.id };
        const parseOptions = {
            allowProjectHandoff: claimed.surface === "chat" && isExplicitProjectHandoffRequest(claimed.prompt),
            requiredGenerationMode: claimed.generationPreferences?.mode,
        };
        // 画布入口：多轮 ReAct 规划 + 规划过程事件（流式思考 / 工具步骤 / 计划草稿）。其他入口保持原单轮规划。
        const canvasPlanning = claimed.surface === "canvas";
        planningEvents = canvasPlanning
            ? createPlanningEventSink({
                  emit: (event) => updateAgentRunById(run.id, {}, event, ["running"], executionId),
                  secrets: [String(planningInput[0]?.content || ""), ...skills.map((skill) => skill.instructions || "")],
              })
            : undefined;
        const events = planningEvents;
        let modelConnected = false;
        const onModelConnected = () => {
            if (modelConnected) return undefined;
            modelConnected = true;
            return updateAgentRunById(run.id, { timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), plannerFirstByteAt: Date.now() } }, { type: "run.planning.model_connected" }, ["running"], executionId).then(() => undefined);
        };
        // 每次只读工具调用都重新取 run：浏览器在规划期间推送的未保存画布（liveCanvas）随时可能更新。
        const plannerView = async () => {
            const liveCanvas = claimed.surface === "canvas" ? await getAgentRun(run.id).then((latest) => latest?.liveCanvas).catch(() => undefined) : undefined;
            return loadPlannerCanvasView({ ...claimed, ...(liveCanvas ? { liveCanvas } : {}) }, (projectId, userId) => getCanvasProject(projectId, userId));
        };
        let plan: Awaited<ReturnType<typeof parseAgentPlanCall>> | undefined;
        let canvasPlan: AgentCanvasActionPlan = { ops: [], readSummaries: [], imageTools: [] };
        // 用量：每次文本调用的 token（上游没给就估算），计划采纳后再记规划积分。
        usageMeter = createAgentRunUsageMeter(claimed.usage);
        const meter = usageMeter;
        let planningLoop: PlanningLoopAudit | undefined;
        let latestPlanningError: unknown;
        for (const candidate of rankTextPlanningCandidates(candidates.map((candidate) => ({ ...candidate, channelId: candidate.channel.id })))) {
            /** 本候选最近一次拿到的上游原文：失败时写进上游原文日志与 candidateFailures.rawExcerpt。 */
            let lastRaw: { text: string; protocol?: string; elapsedMs?: number } | undefined;
            const upstreamLog = (stage: Parameters<typeof logAgentUpstreamRaw>[0]["stage"], raw?: { text: string; protocol?: string; elapsedMs?: number }, error?: unknown) =>
                logAgentUpstreamRaw({ runId: run.id, stage, channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, protocol: raw?.protocol, elapsedMs: raw?.elapsedMs, raw: raw?.text, error: error === undefined ? undefined : error instanceof AgentPlanInvalidError ? error.detail : error instanceof Error ? error.message : String(error) });
            // 本候选渠道已扣费、但计划尚未被采纳的观察轮：候选失败时一并退回。
            let pendingObservationCharges: AgentFunctionCallResult[] = [];
            // 看图能力按候选渠道的模型判断：不能看图时规划不附图、不提供看图工具。
            const visionSupported = agentModelSupportsVision(candidate);
            try {
                const billingKey = (keyScope: string) => systemAiIdempotencyKey(keyScope, run.userId, run.id, candidate.channel.id, candidate.upstreamModel);
                const requestPlan = (input: PlanningMessage[], keyScope: string, onArgumentsDelta?: (delta: string) => void, signal?: AbortSignal, onCharged?: (billing: AgentFunctionCallResult) => void) =>
                    requestFunctionCall(
                        origin,
                        cookie,
                        candidate,
                        input,
                        planTool,
                        "create_agent_plan",
                        signal || controller.signal,
                        run.userId,
                        model,
                        false,
                        billingKey(keyScope),
                        true,
                        (headers) => {
                            if (headers) onCharged?.(readFunctionCallResult("", headers));
                            return onModelConnected();
                        },
                        {
                            onReasoningDelta: events ? (delta) => events.thinking(delta) : undefined,
                            onArgumentsDelta,
                        },
                    ).then((call) => {
                        meter.addTokens(callTokenUsage(call.usage, input, call.arguments));
                        return call;
                    });
                let planCall: AgentFunctionCallResult;
                let repairTranscript: Array<{ role: string; content: string }> = textOnlyPlanningInput;
                if (canvasPlanning) {
                    const unsupported = AGENT_PLANNER_REACT_ENABLED ? planningStepUnsupportedReason(candidate) : "多轮规划已关闭（AGENT_PLANNER_REACT=0）";
                    // 断点续跑：同一规划输入、同一渠道与模型的检查点才续用；否则从头规划（插话与回答由交互上下文补齐）。
                    const stored = resumingPlanning && !unsupported ? claimed.planningCheckpoint : undefined;
                    const checkpoint = stored && stored.digest === contextDigest && stored.channelId === candidate.channel.id && stored.upstreamModel === candidate.upstreamModel ? stored : undefined;
                    // 插话 / 已回答的反问：每个候选渠道开始前重新汇总（排队期间的插话、换渠道前已读的插话、恢复前的问答都不丢）。
                    const interaction = checkpoint ? checkpoint.interaction : await agentRunInteractionContext(run.id, executionId).catch(() => undefined);
                    if (checkpoint) await events?.event({ type: "run.planning.checkpoint_restored", data: { round: checkpoint.loop.round, observationRounds: checkpoint.loop.observationRounds } });
                    // 原生多轮工具调用时系统提示词不附 JSON 兜底示例（只在单轮 JSON 规划时需要）。
                    const candidateInput = unsupported ? planningInput : [{ ...planningInput[0]!, content: systemPrompt(true) }, ...planningInput.slice(1)];
                    const loop = await runAgentPlanningLoop({
                        mode: unsupported ? "single" : "react",
                        degradedReason: unsupported,
                        finalTool: planTool,
                        visionSupported,
                        askTool,
                        messages: interaction ? [...candidateInput, { role: "user", content: interaction }] : candidateInput,
                        ...(checkpoint ? { resume: checkpoint.loop } : {}),
                        onCheckpoint: (loopCheckpoint) => {
                            const value = { digest: contextDigest, channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, savedAt: Date.now(), ...(interaction ? { interaction } : {}), loop: loopCheckpoint };
                            // 检查点过大（多轮读图 / 长文本）时不存：续跑退回更早的检查点或从头规划。
                            if (JSON.stringify(value).length > AGENT_PLANNING_CHECKPOINT_MAX_CHARS) return undefined;
                            return updateAgentRunById(run.id, { planningCheckpoint: value }, undefined, ["running"], executionId);
                        },
                        drainSteers: () => drainAgentRunSteers(run.id, executionId),
                        watchSteers: (onSteer) => watchAgentRunSteers(run.id, onSteer),
                        askUser: unsupported
                            ? undefined
                            : (call) =>
                                  askAgentRunUser(run.id, executionId, call.arguments, {
                                      signal: controller.signal,
                                      toolCallId: call.id,
                                      optionRepair,
                                      ...(videoGuided ? { maxPerRun: VIDEO_WORKFLOW_ASK_USER_MAX_PER_RUN, videoGuided: true, ...(activeWorkflow && videoWorkflowAwaitingConfirmation(activeWorkflow) ? { confirmStage: activeWorkflow.stage } : {}) } : {}),
                                  }),
                        requestStep: (messages, context) =>
                            meteredStep(meter, messages, requestPlanningStepCall({
                                origin,
                                cookie,
                                candidate,
                                messages,
                                tools: context.tools,
                                finalTool: planTool.name,
                                forceTool: context.forceTool,
                                signal: context.signal || controller.signal,
                                userId: run.userId,
                                billingModel: model,
                                pointsIdempotencyKey: billingKey(context.keyScope),
                                stream: true,
                                onStreamStart: onModelConnected,
                                onCharged: context.onCharged,
                                onReasoningDelta: events ? (delta) => events.thinking(delta) : undefined,
                                onToolArgumentsDelta: context.onToolArgumentsDelta,
                                onContentDelta: context.onContentDelta,
                            })),
                        requestPlan: (messages, context) => requestPlan(messages, context.keyScope, context.onArgumentsDelta, context.signal, context.onCharged),
                        executeTool: (call, options) =>
                            executePlannerReadTool(call.name, call.arguments, {
                                loadView: plannerView,
                                loadImage: (url) => (options.imagesSupported ? loadVisionImage(url, origin, cookie) : Promise.resolve("")),
                                loadVideoFrames: async (node) => (options.imagesSupported && node.metadata.url ? (await extractVideoKeyframes({ videoUrl: node.metadata.url, posterUrls: node.metadata.posterUrl ? [node.metadata.posterUrl] : [], origin, cookie })).frames : []),
                                visionSupported: options.imagesSupported,
                            }),
                        planObservation: async (argumentsText, observed) => {
                            const draft = await parseAgentPlanCall({ arguments: argumentsText }, async () => undefined, undefined, parseOptions).catch(() => undefined);
                            const draftChecked = draft ? checkAgentPlanV2(draft, argumentsText, semanticContext) : undefined;
                            if (!draftChecked || draftChecked.issues.length) return undefined;
                            const targets = readNodesObservationTargets(draftChecked.plan, claimed.snapshot).filter((id) => !observed.has(id));
                            if (!targets.length) return undefined;
                            const view = await plannerView();
                            const text = readNodesObservationText(view, targets);
                            return text ? { text, nodeIds: targets } : undefined;
                        },
                        refund: (call) => refundFunctionCall(claimed.userId, model, call),
                        sink: events,
                        signal: controller.signal,
                    });
                    planCall = loop.call;
                    pendingObservationCharges = loop.observationCharges;
                    repairTranscript = loop.transcript;
                    planningLoop = loop.audit;
                    await events?.flush();
                } else {
                    try {
                        planCall = await requestPlan(visionSupported ? planningInput : textOnlyPlanningInput, "agent-plan");
                    } catch (error) {
                        // 渠道不支持图片输入时退回纯文本规划，不因为「看图」让整轮失败。
                        if (!visionSupported || !planningImages.length || controller.signal.aborted || error instanceof GenerationSubmissionUncertainError) throw error;
                        console.warn("Agent planner rejected image input, retrying text-only", error instanceof Error ? error.message : error);
                        planCall = await requestPlan(textOnlyPlanningInput, "agent-plan-text-only");
                    }
                }
                // 视频引导：只推进阶段、本轮没有任何产物的计划按「对话」收尾（带上工作流状态，前端自动进入下一阶段），不当作无效计划打回。
                if (videoGuided) planCall = { ...planCall, arguments: normalizeVideoWorkflowStagePlan(planCall.arguments) };
                lastRaw = { text: planCall.arguments, protocol: planCall.protocol, elapsedMs: planCall.elapsedMs };
                await updateAgentRunById(
                    run.id,
                    {
                        plannerStreamMode: planCall.transport || "complete",
                        ...(planCall.fallbackReason ? { plannerStreamFallbackReason: planCall.fallbackReason } : {}),
                    },
                    { type: "run.planning.validating" },
                    ["running"],
                    executionId,
                );
                let acceptedCall = planCall;
                // 解析前预检：模型漏填 / 填错字段（objective、prompt 为空、model 填了非法值）先转成可修复的问题，
                // 和语义校验走同一条修复通道，而不是让 parseAgentPlanCall 抛错后整轮作废。
                const rawIssues = agentPlanRawIssues(planCall.arguments);
                let parsed = rawIssues.length ? undefined : await parseAgentPlanCall(planCall, () => refundFunctionCall(claimed.userId, model, planCall), undefined, parseOptions);
                let checked: ReturnType<typeof checkAgentPlanV2> = parsed ? checkAgentPlanV2(parsed, planCall.arguments, semanticContext) : { issues: rawIssues, plan: undefined as never, canvasPlan: undefined as never };
                if (checked.issues.length) {
                    upstreamLog("plan_invalid", lastRaw, checked.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
                    // 修复一轮：把具体错误（路径 + 原因）回给模型。第一次调用的规划费用先退回；修复调用另取计费幂等键。
                    // 多轮规划时修复轮带上完整观察记录（纯文本），模型不必重新观察。
                    // 首次退款失败要记下来：否则最后只按修复轮的退款结果报「已退回」，会漏报这笔没退成功的钱。
                    let firstRefundFailed = false;
                    try {
                        await refundFunctionCall(claimed.userId, model, planCall);
                    } catch (refundError: unknown) {
                        firstRefundFailed = true;
                        console.error("Agent plan repair refund failed", refundError instanceof Error ? refundError.message : refundError);
                    }
                    await updateAgentRunById(run.id, {}, { type: "run.planning.repairing", data: { issues: checked.issues } }, ["running"], executionId);
                    await events?.planDraftReset("repair");
                    const repairParser = events ? createIncrementalPlanParser((item) => void events.planItem(item)) : undefined;
                    let repairCall = await requestFunctionCall(
                        origin,
                        cookie,
                        candidate,
                        [...repairTranscript, ...agentPlanRepairMessages(planCall.arguments, checked.issues)],
                        planTool,
                        "create_agent_plan",
                        controller.signal,
                        run.userId,
                        model,
                        false,
                        billingKey("agent-plan-repair"),
                        false,
                        undefined,
                        { onReasoningDelta: events ? (delta) => events.thinking(delta) : undefined, onArgumentsDelta: repairParser ? (delta) => repairParser.push(delta) : undefined },
                    );
                    meter.addTokens(callTokenUsage(repairCall.usage, [...repairTranscript, ...agentPlanRepairMessages(planCall.arguments, checked.issues)], repairCall.arguments));
                    if (videoGuided) repairCall = { ...repairCall, arguments: normalizeVideoWorkflowStagePlan(repairCall.arguments) };
                    lastRaw = { text: repairCall.arguments, protocol: repairCall.protocol, elapsedMs: repairCall.elapsedMs };
                    await events?.flush();
                    // 修复轮同样先预检：预检不通过就不调 parseAgentPlanCall（否则它抛错会绕过下面的退款记账）。
                    const repairRawIssues = agentPlanRawIssues(repairCall.arguments);
                    parsed = repairRawIssues.length ? undefined : await parseAgentPlanCall(repairCall, () => refundFunctionCall(claimed.userId, model, repairCall), undefined, parseOptions);
                    checked = parsed ? checkAgentPlanV2(parsed, repairCall.arguments, semanticContext) : { issues: repairRawIssues, plan: undefined as never, canvasPlan: undefined as never };
                    if (checked.issues.length) {
                        upstreamLog("plan_repair_invalid", lastRaw, checked.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
                        let refunded = true;
                        try {
                            await refundFunctionCall(claimed.userId, model, repairCall);
                        } catch {
                            refunded = false;
                        }
                        throw new AgentPlanInvalidError(new AgentPlanValidationError(checked.issues), refunded && !firstRefundFailed);
                    }
                    acceptedCall = repairCall;
                }
                plan = checked.plan;
                canvasPlan = checked.canvasPlan;
                acceptedPlan = { userId: claimed.userId, model, channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, call: acceptedCall, observationCharges: pendingObservationCharges };
                meter.addPoints(acceptedCall.pointsCost);
                for (const charge of pendingObservationCharges) meter.addPoints(charge.pointsCost);
                pendingObservationCharges = [];
                break;
            } catch (error) {
                for (const charge of pendingObservationCharges) await refundFunctionCall(claimed.userId, model, charge).catch((refundError: unknown) => console.error("Agent planning observation refund failed", refundError instanceof Error ? refundError.message : refundError));
                if (controller.signal.aborted) throw error;
                if (error instanceof GenerationSubmissionUncertainError) throw error;
                latestPlanningError = error;
                upstreamLog("candidate_failed", lastRaw, error);
                candidateFailures.push({
                    channelId: candidate.channel.id,
                    upstreamModel: candidate.upstreamModel,
                    error: error instanceof AgentPlanInvalidError ? `${error.detail}${error.refunded ? "（规划费用已退回）" : "（规划费用退回失败）"}` : toSafeGenerationErrorMessage(error, "规划渠道调用失败"),
                    ...(lastRaw?.text ? { rawExcerpt: agentUpstreamExcerpt(lastRaw.text) } : {}),
                });
            }
        }
        if (!plan) throw latestPlanningError instanceof Error ? latestPlanningError : new Error("没有可用的文本模型渠道");
        if (claimed.surface === "canvas") plan = normalizeCanvasPlanForSelection(plan, claimed.snapshot, claimed.prompt);
        const plannerAudit = buildAgentRunPlannerAudit({
            mode: "model",
            logicalModelId: model,
            channelId: acceptedPlan?.channelId,
            upstreamModel: acceptedPlan?.upstreamModel,
            protocol: acceptedPlan?.call.protocol,
            elapsedMs: acceptedPlan?.call.elapsedMs,
            pointsCost: acceptedPlan?.call.pointsCost,
            pointsRecordId: acceptedPlan?.call.pointsRecordId,
            planningLoop,
            skills,
        });
        if (!(await canContinue(run.id, executionId))) {
            await refundAcceptedPlan();
            return;
        }
        // 草稿只是展示：校验（及修复）通过后用正式计划替换前端的计划草稿，再发出正式计划事件。
        if (planningEvents) {
            await planningEvents.planDraftReset("final", agentPlanDraftItemsFromPlan(plan, claimed.snapshot));
            await planningEvents.flush();
        }
        // 本轮工作流状态：计划给出的阶段与上一轮合并；进行中却没再填写 = 用户换了话题，工作流结束。
        // 用户选了重画时，本 run 里其他问题的回答保存在工作流状态里（见 videoWorkflowCarriedAnswers）。
        const answeredQuestions = videoGuided && previousWorkflow ? ((await getAgentRun(run.id).catch(() => undefined))?.questions ?? []) : [];
        const plannedWorkflow = videoGuided ? mergeVideoWorkflow(plan.videoWorkflow, previousWorkflow, run.id, Date.now(), answeredQuestions) : undefined;
        const videoWorkflow = plannedWorkflow || (activeWorkflow ? { ...activeWorkflow, nextStage: undefined, abandoned: true, updatedAt: Date.now() } : undefined);
        if (plan.intent === "conversation") {
            const completed = await updateAgentRunById(
                run.id,
                {
                    status: "completed",
                    ...(videoWorkflow ? { videoWorkflow } : {}),
                    planningCheckpoint: undefined,
                    tasks: [],
                    reviewed: true,
                    plannerAudit,
                    usage: meter.snapshot(),
                    executionId: undefined,
                    timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now(), allResultsReadyAt: Date.now(), runCompletedAt: Date.now() },
                },
                { type: "run.completed", data: { completed: 0, reply: plan.reply?.trim() || conversationFallbackReply(claimed.surface), ...videoWorkflowCompletionData({ videoWorkflow }), usage: usageEventData(meter.snapshot(), claimed) } },
                ["running"],
                executionId,
            );
            if (!completed) {
                await refundAcceptedPlan();
                return;
            }
            planningPersisted = true;
            return;
        }
        const tasks = normalizeTasks(plan, skills, settings, claimed.snapshot, claimed.prompt, claimed.surface, referencedAssets, claimed.requestedImageSize, claimed.generationPreferences, promptSources);
        const quotePlan = await quoteAgentVideoTasks({ run: claimed, tasks, origin, cookie, settings, deferDependencyTasks: true });
        if (!(await canContinue(run.id, executionId))) {
            await refundAcceptedPlan();
            return;
        }
        const projectHandoff = normalizeAgentProjectHandoff(plan, claimed.surface, referencedAssets, claimed.prompt);
        const reply = canvasActionReply(agentPlanReply({ ...plan, projectHandoff }, quotePlan.tasks, claimed.surface), plan, canvasPlan);
        const decisions = agentRunDecisions(plan.decisions);
        const event =
            claimed.surface === "canvas"
                ? { type: "canvas.ops", data: { ops: [...(quotePlan.tasks.length ? planToOps(plan, quotePlan.tasks, run.id, claimed.snapshot) : []), ...canvasPlan.ops], reply, ...(decisions ? { decisions } : {}) } }
                : { type: "run.planned", data: { reply, tasks: quotePlan.tasks.map(taskPlanSummary), projectHandoff } };
        // 风险分级：破坏性操作（删除节点 / 覆盖用户自己未选中的节点）必须二次确认，确认前所有画布操作（含生成占位）都暂存，
        // run 停在 awaiting_confirmation；计价任务（视频报价）走报价确认，会话打开「自动执行」且合计不超过阈值时直接执行。
        const destructive = claimed.surface === "canvas" ? mergeDestructiveConfirmation(run.id, canvasPlan.deleteConfirmation, claimed.snapshot, quotePlan.tasks) : canvasPlan.deleteConfirmation;
        const deleteConfirmation = destructive ? { ...destructive, message: deleteConfirmationText(destructive) } : undefined;
        // 本次预算：已花规划积分 + 预计任务积分超出预算、且没有视频报价确认（报价卡自带超预算提示）时，先停下请用户确认。
        meter.setEstimatedTaskPoints(estimateAgentRunTaskPoints(quotePlan.tasks, settings));
        const budget = budgetGate(claimed, meter.snapshot().textPoints, meter.snapshot().estimatedTaskPoints || 0, quotePlan.videoQuoteDigest);
        // 「自动执行」不越过本次预算：报价超预算时仍出报价卡（卡上带超预算提示）。
        const quoteOverBudget = Boolean(quotePlan.videoQuoteDigest) && "overBudget" in budgetWarning(claimed, meter.snapshot());
        const quoteAutoApproved = Boolean(quotePlan.videoQuoteDigest) && !quoteOverBudget && costlyAutoApproved(claimed.riskPolicy, agentRunVideoQuoteTotalPoints(quotePlan.tasks), Boolean(deleteConfirmation));
        const awaitingConfirmation = Boolean((quotePlan.videoQuoteDigest && !quoteAutoApproved) || deleteConfirmation || budget.exceeded);
        const planned = await updateAgentRunById(
            run.id,
            {
                status: awaitingConfirmation ? "awaiting_confirmation" : "running",
                planningCheckpoint: undefined,
                tasks: quotePlan.tasks,
                videoQuoteDigest: quotePlan.videoQuoteDigest,
                deleteConfirmation,
                pendingCanvasPlan: pendingCanvasPlan(awaitingConfirmation ? quotePlan.videoQuoteDigest || deleteConfirmation?.digest || (budget.exceeded ? budget.digest : undefined) : undefined, event),
                ...(budget.exceeded ? { budgetConfirmation: budgetConfirmationOf(budget) } : {}),
                usage: meter.snapshot(),
                ...(videoWorkflow ? { videoWorkflow: plannedWorkflow ? withVideoWorkflowArtifacts(plannedWorkflow, videoWorkflowPlanNodeIds(canvasEventOps(event), quotePlan.tasks)) : videoWorkflow } : {}),
                foundation: plan.foundation,
                decisions,
                projectHandoff,
                reviewed: tasks.length ? claimed.reviewed : true,
                plannerAudit,
                timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() },
            },
            budget.exceeded
                ? budgetConfirmationEvent(budget, reply, Boolean(deleteConfirmation))
                : deleteConfirmation
                ? { type: "run.delete_confirmation_required", data: { deleteDigest: deleteConfirmation.digest, nodes: deleteConfirmation.nodes.map(({ title, type, ref, action }) => ({ title, type, ref, action: action || "delete" })), message: deleteConfirmation.message, quoteDigest: quotePlan.videoQuoteDigest, reply } }
                : quotePlan.videoQuoteDigest && !quoteAutoApproved
                  ? { type: "run.quote_confirmation_required", data: { quoteDigest: quotePlan.videoQuoteDigest, ...(reply ? { reply } : {}), ...budgetWarning(claimed, meter.snapshot()) } }
                  : quoteAutoApproved && event.type === "canvas.ops"
                    ? { ...event, data: { ...event.data, quoteConfirmed: true, autoApproved: { points: agentRunVideoQuoteTotalPoints(quotePlan.tasks), maxAutoPoints: claimed.riskPolicy?.maxAutoPoints ?? 0 } } }
                    : event,
            ["running"],
            executionId,
        );
        if (!planned) {
            await refundAcceptedPlan();
            return;
        }
        planningPersisted = true;
        if (plannedWorkflow) await updateAgentRunById(run.id, {}, { type: "run.video_workflow", data: publicVideoWorkflow(plannedWorkflow, plannedWorkflow.stage) }, ["running", "awaiting_confirmation"], executionId);
        if (awaitingConfirmation) {
            const awaiting = await updateAgentRunById(run.id, { executionId: undefined }, undefined, ["awaiting_confirmation"], executionId);
            if (!awaiting) return;
            await scheduleGenerationTask("agent", run.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "awaiting_confirmation" });
            return;
        }
        failureStage = "task_execution";
        await executeTasks(run.id, origin, cookie, executionId, settings);
    } catch (error) {
        // Keep the real failure visible: a refund problem is logged and appended, never substituted for the cause.
        let failureMessage = toSafeGenerationErrorMessage(error, "Agent 执行失败");
        try {
            await refundAcceptedPlan();
        } catch (refundError) {
            console.error("Agent planning refund failed", refundError instanceof Error ? refundError.message : refundError);
            failureMessage = `${failureMessage}（规划费用退回失败，已记录待核对）`;
        }
        const latest = await getAgentRun(run.id);
        if (latest && !["paused", "cancelled"].includes(latest.status))
            await updateAgentRunById(
                run.id,
                {
                    status: "failed",
                    executionId: undefined,
                    failure: failureMessage,
                    failureStage,
                    candidateFailures: candidateFailures.length ? candidateFailures : undefined,
                    // 规划费用已退回：失败时只保留 token 用量。
                    ...(usageMeter ? { usage: { ...usageMeter.snapshot(), textPoints: planningPersisted ? usageMeter.snapshot().textPoints : 0 } } : {}),
                    timings: { ...(latest.timings || { requestAcceptedAt: latest.createdAt }), runCompletedAt: Date.now() },
                },
                { type: "run.failed", data: { message: failureMessage, ...(usageMeter ? { usage: usageEventData({ ...usageMeter.snapshot(), textPoints: planningPersisted ? usageMeter.snapshot().textPoints : 0 }, latest) } : {}) } },
                ["planning", "running"],
                executionId,
            );
    } finally {
        planningEvents?.close();
        if (controllers.get(run.id) === controller) controllers.delete(run.id);
    }
}

/**
 * When a canvas plan needs video quote confirmation, the quote event replaces the `canvas.ops` event, so the canvas
 * never received its output placeholders and every later result update targeted nodes that did not exist (the
 * 「成功 2 项」 but empty canvas bug). Keep the plan ops on the run until the quote is confirmed.
 */
function pendingCanvasPlan(videoQuoteDigest: string | undefined, event: { type: string; data: unknown }) {
    if (!videoQuoteDigest || event.type !== "canvas.ops") return undefined;
    const data = event.data as { ops?: Array<Record<string, unknown>>; reply?: string };
    return data.ops?.length ? { ops: data.ops, ...(data.reply ? { reply: data.reply } : {}) } : undefined;
}

function canvasEventOps(event: { type: string; data: unknown }) {
    const ops = event.type === "canvas.ops" ? (event.data as { ops?: unknown }).ops : undefined;
    return Array.isArray(ops) ? (ops as Array<Record<string, unknown>>) : [];
}

/** 画布结构操作的回复补充：read_nodes 的读取结果、将执行的操作摘要。 */
function canvasActionReply(base: string, plan: AgentPlan, canvasPlan: AgentCanvasActionPlan) {
    if (!plan.canvasActions?.length) return base;
    const lead = plan.deliverables.length ? base : plan.reply?.trim() || "已按你的要求整理画布。";
    return [lead, ...canvasPlan.readSummaries].filter(Boolean).join("\n");
}

/** 规划给出的决策摘要：只留 label、value 非空的前 6 项；没有时返回 undefined（不写空数组）。 */
function agentRunDecisions(value: AgentPlan["decisions"]) {
    const decisions = (Array.isArray(value) ? value : [])
        .filter((item) => item?.label?.trim() && item?.value?.trim())
        .slice(0, 6)
        .map((item) => ({ label: item.label.trim(), value: item.value.trim(), reason: item.reason?.trim() || "" }));
    return decisions.length ? decisions : undefined;
}

/**
 * 合并后的 B5：计划里 read_nodes 读取的节点同时是 deliverables.targetNodeId 或 update_node 的目标时，返回这些节点的真实 ID，
 * 由规划循环把原文作为观察回灌后重规划（与 ReAct 共用轮数预算）；否则返回空数组。
 */
export function readNodesObservationTargets(plan: AgentPlan, snapshot: unknown) {
    const actions = plan.canvasActions || [];
    const refs = canvasNodeRefs(snapshot);
    // 短 ID、角标别名、真实 ID 统一解析成真实节点 ID 再比较（deliverables.targetNodeId 在语义校验后已是真实 ID）。
    const resolve = (value: string | null | undefined) => resolveCanvasNodeRef(value || undefined, refs);
    const readIds = new Set(actions.filter((action) => action.action === "read_nodes").flatMap((action) => (action.nodeIds || []).map(resolve)).filter((id): id is string => Boolean(id)));
    if (!readIds.size) return [];
    const targetIds = [...(plan.deliverables || []).map((item) => resolve(item.targetNodeId)), ...actions.filter((action) => action.action === "update_node").flatMap((action) => (action.nodeIds || []).map(resolve))];
    return Array.from(new Set(targetIds.filter((id): id is string => Boolean(id && readIds.has(id)))));
}

/** 观察文本：从只读工具的画布视图（提交时完整快照或之后保存的新版本）取节点原文。 */
export function readNodesObservationText(view: PlannerCanvasView, nodeIds: string[]) {
    return nodeIds
        .flatMap((id) => {
            const node = view.nodes.find((item) => item.id === id);
            if (!node) return [];
            const parts = [`${node.ref || node.id}${node.label ? `（@${node.label}）` : ""}「${node.title || "未命名"}」，类型 ${node.type}`];
            if (node.x !== undefined && node.y !== undefined) parts.push(`位置 (${node.x}, ${node.y})`);
            const content = cleanCanvasNodePrompt(node.metadata.content);
            if (content) parts.push(`内容：${content}`);
            else if (node.metadata.url) parts.push("包含媒体文件");
            return [parts.join("；")];
        })
        .join("\n");
}

/** 正式计划的展示条目（与流式草稿同一格式），用于替换前端草稿。 */
function agentPlanDraftItemsFromPlan(plan: AgentPlan, snapshot?: unknown) {
    const items: AgentPlanDraftItem[] = [];
    const nodes = snapshot ? agentRunCanvasSnapshot(snapshot).nodes : [];
    const nodeTitle = (id: string) => nodes.find((node) => node.id === id || node.ref === id)?.title || undefined;
    (plan.decisions || []).forEach((item, index) => {
        const draft = agentPlanDraftItem("decision", index, item);
        if (draft) items.push(draft);
    });
    (plan.deliverables || []).forEach((item, index) => {
        const draft = agentPlanDraftItem("deliverable", index, item);
        if (draft) items.push(draft);
    });
    (plan.canvasActions || []).forEach((item, index) => {
        const draft = agentPlanDraftItem("canvasAction", index, item, nodeTitle);
        if (draft) items.push(draft);
    });
    return items.slice(0, 30);
}

/**
 * 合并破坏性确认：canvasActions 里的删除 / 覆盖 + 文本任务原位改写用户自己未选中的节点（taskOverwriteTargets）。
 * 有新增节点时重新计算摘要（确认接口按摘要绑定节点）。
 */
export function mergeDestructiveConfirmation(runId: string, fromActions: AgentCanvasDeleteConfirmation | undefined, snapshot: unknown, tasks: Parameters<typeof taskOverwriteTargets>[0]): AgentCanvasDeleteConfirmation | undefined {
    const refs = canvasNodeRefs(snapshot);
    const selected = new Set(agentRunCanvasSnapshot(snapshot).selectedNodeIds);
    const known = new Set((fromActions?.nodes || []).map((node) => node.id));
    const extra = taskOverwriteTargets(tasks, refs.nodes, selected).filter((node) => !known.has(node.id));
    if (!extra.length) return fromActions;
    const nodes = [...(fromActions?.nodes || []), ...extra];
    return { nodes, digest: deleteConfirmationDigest(runId, nodes) };
}

const MAX_PLANNING_IMAGES = 4;

async function plannerVisualInputs(run: AgentRun, referencedAssets: CreativeAsset[], referenceSource: string, origin: string, cookie: string) {
    const candidates = [
        ...(run.surface === "canvas" ? selectedCanvasReferenceNodes(run.snapshot).filter((node) => node.type === "image").map((node) => ({ label: `@${node.alias}`, title: node.title, url: node.url })) : []),
        ...(referenceSource === "current-turn-explicit" ? referencedAssets.filter((asset) => asset.type === "image").flatMap((asset) => (assetAccessUrl(asset) ? [{ label: asset.title, title: asset.title, url: assetAccessUrl(asset)! }] : [])) : []),
    ].slice(0, MAX_PLANNING_IMAGES);
    const images = await Promise.all(candidates.map(async (candidate) => ({ ...candidate, url: await Promise.resolve().then(() => loadVisionImage(candidate.url, origin, cookie)).catch(() => "") })));
    return images.filter((image) => image.url);
}

/** 多轮规划的一步也计 token：上游给了 usage 用它，没给按本步消息与输出估算。 */
async function meteredStep<T extends { calls: Array<{ arguments: string }>; billing: AgentFunctionCallResult; content?: string }>(meter: ReturnType<typeof createAgentRunUsageMeter>, messages: ReadonlyArray<{ content?: unknown }>, step: Promise<T>) {
    const result = await step;
    meter.addTokens(callTokenUsage(result.billing.usage, messages, `${result.content || ""}${result.calls.map((call) => call.arguments).join("")}`));
    return result;
}

/** 本次预算判定：有视频报价确认时不另设关卡（报价卡带超预算提示），只在画布入口生效。 */
function budgetGate(run: AgentRun, spentPoints: number, estimatedTaskPoints: number, videoQuoteDigest?: string): AgentRunBudgetCheck {
    if (run.surface !== "canvas" || videoQuoteDigest) return { exceeded: false };
    return checkAgentRunBudget(run, spentPoints, estimatedTaskPoints);
}

function budgetConfirmationOf(check: Extract<AgentRunBudgetCheck, { exceeded: true }>) {
    return { digest: check.digest, estimatedPoints: check.estimatedPoints, limitPoints: check.limitPoints, spentPoints: check.spentPoints };
}

function budgetConfirmationEvent(check: Extract<AgentRunBudgetCheck, { exceeded: true }>, reply?: string, deletePending = false) {
    return { type: "run.budget_confirmation_required", data: { budgetDigest: check.digest, estimatedPoints: check.estimatedPoints, limitPoints: check.limitPoints, spentPoints: check.spentPoints, ...(reply ? { reply } : {}), ...(deletePending ? { deletePending: true } : {}) } };
}

/** 视频报价确认事件附带的超预算提示（报价卡显示「超出本次预算」）。 */
function budgetWarning(run: AgentRun, usage: NonNullable<AgentRun["usage"]>) {
    const limit = run.budget?.limitPoints;
    const estimated = Number((usage.textPoints + (usage.estimatedTaskPoints || 0)).toFixed(2));
    return limit && estimated > limit ? { overBudget: { estimatedPoints: estimated, limitPoints: limit } } : {};
}

function usageEventData(usage: NonNullable<AgentRun["usage"]>, run: Pick<AgentRun, "budget">) {
    return {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        ...(usage.estimatedTokens ? { estimatedTokens: true } : {}),
        textPoints: usage.textPoints,
        taskPoints: 0,
        pendingTaskPoints: 0,
        spentPoints: usage.textPoints,
        ...(usage.estimatedTaskPoints !== undefined ? { estimatedPoints: Number((usage.textPoints + usage.estimatedTaskPoints).toFixed(2)) } : {}),
        ...(run.budget?.limitPoints ? { budgetPoints: run.budget.limitPoints } : {}),
    };
}
