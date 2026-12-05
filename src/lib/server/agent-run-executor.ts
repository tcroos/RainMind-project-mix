import { getAuthSettings } from "@/lib/auth/store";
import { nanoid } from "nanoid";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { systemAiIdempotencyKey } from "@/lib/server/system-ai-billing";
import { getAgentRun, listAgentRuns, updateAgentRunById, type AgentRun } from "@/lib/server/agent-run-store";
import { agentPlannerSystemPrompt, agentPlanReply, assetAccessUrl, buildAgentPlannerInput, conversationFallbackReply, plannerAgentSkills, prioritizeAgentPlannerModels, selectAgentSkills, taskPlanSummary } from "@/lib/server/agent-run-surface-policy";
import { getCreativeAssetsByIds, getCreativeConversationContext, listRecentCreativeMediaAssets } from "@/lib/server/creative-runtime-store";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { AgentPlanInvalidError, parseAgentPlanCall, type AgentFunctionCallResult } from "./agent-function-call";
import { agentPlanRepairMessages, checkAgentPlanV2 } from "./agent-plan-semantics";
import { AgentPlanValidationError } from "./agent-plan-schema";
import { buildAgentPromptSources } from "./agent-prompt-sources";
import { canvasNodeRefs, deleteConfirmationText, resolveCanvasNodeRef, type AgentCanvasActionPlan } from "./agent-canvas-tools";
import type { AgentPlan } from "./agent-run-validation";
import { normalizeReviewImage } from "./creative-review-service";
import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import { agentModelOptions, agentPlanFallbackExample, agentPlanTool, canContinue, directAgentPlan, directGenerationPreferences, executeTasks, normalizeTasks, planToOps, refundFunctionCall, requestFunctionCall } from "./agent-run-execution";
import { isExplicitProjectHandoffRequest, normalizeAgentProjectHandoff } from "./agent-run-project-handoff";
import { normalizeCanvasPlanForSelection, selectedCanvasReferenceNodes } from "./agent-run-task-input";
import { GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { rankTextPlanningCandidates } from "@/lib/server/text-planning-runtime";
import { filterAgentPlannerModels } from "@/lib/server/agent-run-planning-profile";
import { buildAgentRunPlannerAudit } from "@/lib/server/agent-run-audit";
import { agentRequestDigest, buildAgentRequest, serializeAgentRequest } from "@/lib/server/agent-prompt-json";
import { orderCreativeAssetsByIds } from "@/lib/creative-asset-references";
import { quoteAgentVideoTasks } from "./agent-run-video-quotes";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { ModelUnavailableError } from "@/lib/model-availability";
import { agentUpstreamExcerpt, logAgentUpstreamRaw } from "./agent-run-upstream-log";
import { previousReviewForPlanner } from "./agent-run-review-correction";

const globalAgentExecutors = globalThis as typeof globalThis & { __vozebProAgentRunControllers?: Map<string, AbortController> };
const controllers = (globalAgentExecutors.__vozebProAgentRunControllers ??= new Map<string, AbortController>());

export function abortAgentRun(id: string) {
    controllers.get(id)?.abort();
}

export async function executeAgentRun(run: AgentRun, origin: string, cookie: string) {
    abortAgentRun(run.id);
    const controller = new AbortController();
    const executionId = nanoid();
    let acceptedPlan: { userId: string; model: string; channelId: string; upstreamModel: string; call: AgentFunctionCallResult } | undefined;
    let planningPersisted = false;
    let failureStage: NonNullable<AgentRun["failureStage"]> = run.tasks.length ? "task_execution" : "planning";
    const candidateFailures: NonNullable<AgentRun["candidateFailures"]> = [];
    const refundAcceptedPlan = async () => {
        if (!acceptedPlan || planningPersisted) return;
        await refundFunctionCall(acceptedPlan.userId, acceptedPlan.model, acceptedPlan.call);
        acceptedPlan = undefined;
    };
    controllers.set(run.id, controller);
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
            { type: run.tasks.length ? "run.resumed" : "run.planning" },
            ["planning", "running"],
        );
        if (!claimed) return;
        if (claimed.tasks.length) {
            failureStage = "task_execution";
            const settings = await getAuthSettings();
            await executeTasks(run.id, origin, cookie, executionId, settings);
            return;
        }
        const directModelSelection = Boolean(claimed.requestedModelIds?.length);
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
        if (claimed.requestedModelIds?.length) {
            const directModelOptions = claimed.generationPreferences?.mode ? availableModels : allModels;
            const selectedModels = claimed.requestedModelIds.map((id) => directModelOptions.find((item) => item.id === id && item.capability !== "text")).filter((item): item is ReturnType<typeof agentModelOptions>[number] => Boolean(item));
            if (selectedModels.length !== claimed.requestedModelIds.length) throw new Error("部分所选模型当前不可用，请重新选择");
            const plan = directAgentPlan(selectedModels, claimed.prompt, claimed.referencedAssetIds, claimed.generationPreferences);
            // 直选模型 = 用户绕过规划、指定模型直接生成：生成模型只收到用户原话（+ 明确引用素材），
            // 不再把会话摘要 / 画布快照 / 短剧快照的内部 JSON 拼进提示词（会污染画面、挤占视频模型提示词长度、与原话 keep 语义冲突）。
            const tasks = normalizeTasks(plan, skills, settings, claimed.snapshot, claimed.prompt, claimed.surface, explicitAssets, claimed.requestedImageSize, directGenerationPreferences(claimed.generationPreferences));
            const quotePlan = await quoteAgentVideoTasks({ run: claimed, tasks, origin, cookie, settings, deferDependencyTasks: true });
            if (!(await canContinue(run.id, executionId))) {
                await refundAcceptedPlan();
                return;
            }
            await updateAgentRunById(run.id, {}, { type: "skills.selected", data: { skills: skills.map((skill) => ({ id: skill.id, name: skill.name })) } }, ["running"], executionId);
            const decisions = agentRunDecisions(plan.decisions);
            const event = claimed.surface === "canvas" ? { type: "canvas.ops", data: { ops: planToOps(plan, quotePlan.tasks, run.id, claimed.snapshot), reply: plan.reply, ...(decisions ? { decisions } : {}) } } : { type: "run.planned", data: { reply: plan.reply, tasks: quotePlan.tasks.map(taskPlanSummary) } };
            const planned = await updateAgentRunById(
                run.id,
                { status: quotePlan.videoQuoteDigest ? "awaiting_confirmation" : "running", tasks: quotePlan.tasks, videoQuoteDigest: quotePlan.videoQuoteDigest, pendingCanvasPlan: pendingCanvasPlan(quotePlan.videoQuoteDigest, event), foundation: plan.foundation, decisions, reviewed: false, plannerAudit: buildAgentRunPlannerAudit({ mode: "direct", skills }), timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() } },
                quotePlan.videoQuoteDigest ? { type: "run.quote_confirmation_required", data: { quoteDigest: quotePlan.videoQuoteDigest } } : event,
                ["running"],
                executionId,
            );
            if (!planned) {
                await refundAcceptedPlan();
                return;
            }
            if (quotePlan.videoQuoteDigest) {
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
        const model = settings.defaultModels.textModel;
        const candidates = resolveLogicalModelCandidates(settings, "text", model);
        if (!model || !candidates.length) throw new ModelUnavailableError("text", "后台尚未配置可用的默认文本模型（defaultModels.textModel 为空或没有可用渠道）");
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
        const planningInput = [
            {
                role: "system",
                content: agentPlannerSystemPrompt(claimed.surface, fallbackExample, settings.site.title, skills),
            },
            {
                role: "user",
                content: serializeAgentRequest(plannerRequest),
                ...(planningImages.length ? { images: planningImages.map((image) => image.url) } : {}),
            },
        ];
        const textOnlyPlanningInput = planningInput.map(({ images: _images, ...message }: { role: string; content: string; images?: string[] }) => message);
        if (
            !(await updateAgentRunById(
                run.id,
                {
                    promptSchemaVersion: plannerRequest.schema,
                    promptTransport: "json",
                    contextDigest: agentRequestDigest(plannerRequest),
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
        let plan: Awaited<ReturnType<typeof parseAgentPlanCall>> | undefined;
        let canvasPlan: AgentCanvasActionPlan = { ops: [], readSummaries: [], imageTools: [] };
        let latestPlanningError: unknown;
        for (const candidate of rankTextPlanningCandidates(candidates.map((candidate) => ({ ...candidate, channelId: candidate.channel.id })))) {
            /** 本候选最近一次拿到的上游原文：失败时写进上游原文日志与 candidateFailures.rawExcerpt。 */
            let lastRaw: { text: string; protocol?: string; elapsedMs?: number } | undefined;
            const upstreamLog = (stage: Parameters<typeof logAgentUpstreamRaw>[0]["stage"], raw?: { text: string; protocol?: string; elapsedMs?: number }, error?: unknown) =>
                logAgentUpstreamRaw({ runId: run.id, stage, channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, protocol: raw?.protocol, elapsedMs: raw?.elapsedMs, raw: raw?.text, error: error === undefined ? undefined : error instanceof Error ? error.message : String(error) });
            try {
                const requestPlan = (input: typeof planningInput, keyScope: string) => requestFunctionCall(
                    origin,
                    cookie,
                    candidate,
                    input,
                    agentPlanTool,
                    "create_agent_plan",
                    controller.signal,
                    run.userId,
                    model,
                    false,
                    systemAiIdempotencyKey(keyScope, run.userId, run.id, candidate.channel.id, candidate.upstreamModel),
                    true,
                    () =>
                        updateAgentRunById(run.id, { timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), plannerFirstByteAt: Date.now() } }, { type: "run.planning.model_connected" }, ["running"], executionId).then(
                            () => undefined,
                        ),
                );
                let planCall: Awaited<ReturnType<typeof requestPlan>>;
                try {
                    planCall = await requestPlan(planningInput, "agent-plan");
                } catch (error) {
                    // 渠道不支持图片输入时退回纯文本规划，不因为「看图」让整轮失败。
                    if (!planningImages.length || controller.signal.aborted || error instanceof GenerationSubmissionUncertainError) throw error;
                    console.warn("Agent planner rejected image input, retrying text-only", error instanceof Error ? error.message : error);
                    planCall = await requestPlan(textOnlyPlanningInput, "agent-plan-text-only");
                }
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
                const parseOptions = {
                    allowProjectHandoff: claimed.surface === "chat" && isExplicitProjectHandoffRequest(claimed.prompt),
                    requiredGenerationMode: claimed.generationPreferences?.mode,
                };
                let acceptedCall = planCall;
                let parsed = await parseAgentPlanCall(planCall, () => refundFunctionCall(claimed.userId, model, planCall), undefined, parseOptions);
                let checked = checkAgentPlanV2(parsed, planCall.arguments, semanticContext);
                if (checked.issues.length) {
                    upstreamLog("plan_invalid", lastRaw, checked.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
                    // 修复一轮：把具体错误（路径 + 原因）回给模型。第一次调用的规划费用先退回；修复调用另取计费幂等键。
                    await refundFunctionCall(claimed.userId, model, planCall).catch((refundError: unknown) => console.error("Agent plan repair refund failed", refundError instanceof Error ? refundError.message : refundError));
                    await updateAgentRunById(run.id, {}, { type: "run.planning.repairing", data: { issues: checked.issues } }, ["running"], executionId);
                    const repairCall = await requestFunctionCall(
                        origin,
                        cookie,
                        candidate,
                        [...textOnlyPlanningInput, ...agentPlanRepairMessages(planCall.arguments, checked.issues)],
                        agentPlanTool,
                        "create_agent_plan",
                        controller.signal,
                        run.userId,
                        model,
                        false,
                        systemAiIdempotencyKey("agent-plan-repair", run.userId, run.id, candidate.channel.id, candidate.upstreamModel),
                    );
                    lastRaw = { text: repairCall.arguments, protocol: repairCall.protocol, elapsedMs: repairCall.elapsedMs };
                    parsed = await parseAgentPlanCall(repairCall, () => refundFunctionCall(claimed.userId, model, repairCall), undefined, parseOptions);
                    checked = checkAgentPlanV2(parsed, repairCall.arguments, semanticContext);
                    if (checked.issues.length) {
                        upstreamLog("plan_repair_invalid", lastRaw, checked.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
                        let refunded = true;
                        try {
                            await refundFunctionCall(claimed.userId, model, repairCall);
                        } catch {
                            refunded = false;
                        }
                        throw new AgentPlanInvalidError(new AgentPlanValidationError(checked.issues), refunded);
                    }
                    acceptedCall = repairCall;
                }
                // B5：read_nodes 读到的原文要回到模型。计划读取了节点、且又要改这些节点时，把读取结果作为观察消息走一次修复通道；
                // 已经走过校验修复轮时不再追加（每轮规划最多一次额外调用）。观察轮失败则退回观察轮费用，保留原计划。
                const observation = acceptedCall === planCall ? readNodesObservation(checked.plan, checked.canvasPlan, claimed.snapshot) : undefined;
                if (observation) {
                    let observationCall: Awaited<ReturnType<typeof requestFunctionCall>> | undefined;
                    try {
                        await updateAgentRunById(run.id, {}, { type: "run.planning.repairing", data: { reason: "read_nodes_observation" } }, ["running"], executionId);
                        observationCall = await requestFunctionCall(
                            origin,
                            cookie,
                            candidate,
                            [...textOnlyPlanningInput, ...readNodesObservationMessages(acceptedCall.arguments, observation)],
                            agentPlanTool,
                            "create_agent_plan",
                            controller.signal,
                            run.userId,
                            model,
                            false,
                            systemAiIdempotencyKey("agent-plan-repair", run.userId, run.id, candidate.channel.id, candidate.upstreamModel),
                        );
                        const call = observationCall;
                        const observedParsed = await parseAgentPlanCall(call, () => refundFunctionCall(claimed.userId, model, call), undefined, parseOptions);
                        const observed = checkAgentPlanV2(observedParsed, call.arguments, semanticContext);
                        if (!observed.issues.length) {
                            await refundFunctionCall(claimed.userId, model, acceptedCall).catch((refundError: unknown) => console.error("Agent plan observation refund failed", refundError instanceof Error ? refundError.message : refundError));
                            checked = observed;
                            acceptedCall = call;
                        } else {
                            await refundFunctionCall(claimed.userId, model, call).catch(() => undefined);
                        }
                    } catch (observationError) {
                        if (controller.signal.aborted || observationError instanceof GenerationSubmissionUncertainError) throw observationError;
                        console.warn("Agent read_nodes observation round failed, keeping the original plan", observationError instanceof Error ? observationError.message : observationError);
                        upstreamLog("observation_failed", observationCall ? { text: observationCall.arguments, protocol: observationCall.protocol, elapsedMs: observationCall.elapsedMs } : undefined, observationError);
                    }
                }
                plan = checked.plan;
                canvasPlan = checked.canvasPlan;
                acceptedPlan = { userId: claimed.userId, model, channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, call: acceptedCall };
                break;
            } catch (error) {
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
            skills,
        });
        if (!(await canContinue(run.id, executionId))) {
            await refundAcceptedPlan();
            return;
        }
        if (plan.intent === "conversation") {
            const completed = await updateAgentRunById(
                run.id,
                {
                    status: "completed",
                    tasks: [],
                    reviewed: true,
                    plannerAudit,
                    executionId: undefined,
                    timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now(), allResultsReadyAt: Date.now(), runCompletedAt: Date.now() },
                },
                { type: "run.completed", data: { completed: 0, reply: plan.reply?.trim() || conversationFallbackReply(claimed.surface) } },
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
        // 删除节点必须二次确认：确认前所有画布操作（含生成占位）都暂存，run 停在 awaiting_confirmation。
        const deleteConfirmation = canvasPlan.deleteConfirmation ? { ...canvasPlan.deleteConfirmation, message: deleteConfirmationText(canvasPlan.deleteConfirmation) } : undefined;
        const awaitingConfirmation = Boolean(quotePlan.videoQuoteDigest || deleteConfirmation);
        const planned = await updateAgentRunById(
            run.id,
            {
                status: awaitingConfirmation ? "awaiting_confirmation" : "running",
                tasks: quotePlan.tasks,
                videoQuoteDigest: quotePlan.videoQuoteDigest,
                deleteConfirmation,
                pendingCanvasPlan: pendingCanvasPlan(awaitingConfirmation ? quotePlan.videoQuoteDigest || deleteConfirmation?.digest : undefined, event),
                foundation: plan.foundation,
                decisions,
                projectHandoff,
                reviewed: tasks.length ? claimed.reviewed : true,
                plannerAudit,
                timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() },
            },
            deleteConfirmation
                ? { type: "run.delete_confirmation_required", data: { deleteDigest: deleteConfirmation.digest, nodes: deleteConfirmation.nodes.map(({ title, type, ref }) => ({ title, type, ref })), message: deleteConfirmation.message, quoteDigest: quotePlan.videoQuoteDigest, reply } }
                : quotePlan.videoQuoteDigest
                  ? { type: "run.quote_confirmation_required", data: { quoteDigest: quotePlan.videoQuoteDigest } }
                  : event,
            ["running"],
            executionId,
        );
        if (!planned) {
            await refundAcceptedPlan();
            return;
        }
        planningPersisted = true;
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
                    timings: { ...(latest.timings || { requestAcceptedAt: latest.createdAt }), runCompletedAt: Date.now() },
                },
                { type: "run.failed", data: { message: failureMessage } },
                ["planning", "running"],
                executionId,
            );
    } finally {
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
 * B5：计划里 read_nodes 读取的节点同时是 deliverables.targetNodeId 或 update_node 的目标时，返回读取结果文本，
 * 用作观察消息回灌给模型；否则返回 undefined，保持原来的单次规划。
 */
export function readNodesObservation(plan: AgentPlan, canvasPlan: AgentCanvasActionPlan, snapshot: unknown) {
    if (!canvasPlan.readSummaries.length) return undefined;
    const actions = plan.canvasActions || [];
    const refs = canvasNodeRefs(snapshot);
    // 短 ID、角标别名、真实 ID 统一解析成真实节点 ID 再比较（deliverables.targetNodeId 在语义校验后已是真实 ID）。
    const resolve = (value: string | null | undefined) => resolveCanvasNodeRef(value || undefined, refs);
    const readIds = new Set(actions.filter((action) => action.action === "read_nodes").flatMap((action) => (action.nodeIds || []).map(resolve)).filter((id): id is string => Boolean(id)));
    if (!readIds.size) return undefined;
    const targetIds = [...(plan.deliverables || []).map((item) => resolve(item.targetNodeId)), ...actions.filter((action) => action.action === "update_node").flatMap((action) => (action.nodeIds || []).map(resolve))];
    if (!targetIds.some((id) => id && readIds.has(id))) return undefined;
    return canvasPlan.readSummaries.join("\n");
}

export function readNodesObservationMessages(previousArguments: string, observation: string) {
    return [
        { role: "assistant", content: previousArguments.slice(0, 12_000) },
        {
            role: "user",
            content: `观察结果：你在上一轮计划里用 read_nodes 读取的节点完整内容如下（来自本轮画布快照）：\n${observation.slice(0, 12_000)}\n\n请基于这些原文重新返回完整的 create_agent_plan 参数 JSON：要修改这些节点时直接使用原文，不要再为同一批节点写 read_nodes，也不要编造未读到的内容。`,
        },
    ];
}

const MAX_PLANNING_IMAGES = 4;

async function plannerVisualInputs(run: AgentRun, referencedAssets: CreativeAsset[], referenceSource: string, origin: string, cookie: string) {
    const candidates = [
        ...(run.surface === "canvas" ? selectedCanvasReferenceNodes(run.snapshot).filter((node) => node.type === "image").map((node) => ({ label: `@${node.alias}`, title: node.title, url: node.url })) : []),
        ...(referenceSource === "current-turn-explicit" ? referencedAssets.filter((asset) => asset.type === "image").flatMap((asset) => (assetAccessUrl(asset) ? [{ label: asset.title, title: asset.title, url: assetAccessUrl(asset)! }] : [])) : []),
    ].slice(0, MAX_PLANNING_IMAGES);
    const images = await Promise.all(candidates.map(async (candidate) => ({ ...candidate, url: await Promise.resolve().then(() => normalizeReviewImage(candidate.url, origin, cookie)).catch(() => "") })));
    return images.filter((image) => image.url);
}
