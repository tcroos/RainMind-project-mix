import { shouldReflectVideoWorkflow, videoWorkflowCompletionData, videoWorkflowStageReply } from "./agent-video-workflow";
import { getAuthSettings, refundUserPoints, type LogicalModelCapability } from "@/lib/auth/store";
import type { CreativeReview } from "@/lib/creative-agent-contract";
import { isCreativeAutoValue, type CreativeAsset, type CreativeGenerationPreferences, type CreativeSurface } from "@/lib/creative-runtime-contract";
import { distributeCreativeModelCounts } from "@/lib/creative-model-capabilities";
import { creativeAssetReferenceAliases } from "@/lib/creative-asset-references";
import { fetchInternalApi } from "@/lib/server/internal-origin";
import { resolveLogicalModel, resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { assertCapabilityConstraints } from "@/lib/server/capability-constraints";
import { reviewCreativeOutputs } from "@/lib/server/creative-review-service";
import { requestPlanningStep, requestStructuredText, type PlanningMessage, type PlanningStepMessage, type PlanningToolCall, type TextPlanningCandidate, type TextPlanningTool } from "@/lib/server/text-planning-runtime";
import { registerAgentTaskAssets } from "@/lib/server/agent-run-assets";
import { buildAgentProjectHandoff } from "@/lib/server/agent-run-project-handoff";
import { getAgentRun, updateAgentRunById, updateAgentRunTaskById, type AgentRun, type AgentRunChildTask, type AgentRunReference, type AgentRunTask } from "@/lib/server/agent-run-store";
import { assetAccessUrl, resolveTaskReferences } from "@/lib/server/agent-run-surface-policy";
import { buildAgentPromptSources, resolvePlanPromptSourcesByTask, taskPromptBody, type AgentPromptSource } from "./agent-prompt-sources";
import { agentPlanToolV2 } from "./agent-plan-schema";
import { selectedCanvasNodeIds } from "@/lib/server/agent-run-canvas-snapshot";
import { agentChildTaskTerminal, agentTaskCopies, resolveAgentTaskCount, resolveAgentVideoSeconds, validateAgentTaskResult, type AgentPlan } from "@/lib/server/agent-run-validation";
import { agentRunCompletionReply, agentRunFailureMessage, resultSummary } from "@/lib/server/agent-run-messages";
import { getCreativeAssetsByIds } from "@/lib/server/creative-runtime-store";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { linkStoredGenerationTask } from "@/lib/server/generation-task-store";
import { maintenanceWorkerContextHeaders } from "@/lib/server/maintenance-auth";
import { videoFrameAssetIds, type VideoReferenceRole } from "@/lib/video-reference-contract";
import type { AgentFunctionCallResult } from "./agent-function-call";
import { agentSurfaceImageSize, canvasRedrawReplaceNodeId, canvasReferenceContext, canvasTargetEditContext, mediaPromptAssetContext, canvasReferenceSupportsTask, canvasSnapshotNodes, isMediaReferenceType, resolveAgentTaskRatio, resolveCanvasTaskTargetNodeId, selectedCanvasReferenceNodes } from "./agent-run-task-input";
import { hasSystemAiCharge, readSystemAiBilling, systemAiBillingHeaders } from "./system-ai-billing";
import { acceptsMediaReference, agentTaskExecutionAttempt, agentTaskHasResumableSubmission, mergeTaskReferences, taskImageUrls, taskReferences, textConstraintInstruction } from "./agent-run-execution-helpers";
import { agentRunVideoQuoteDigest, agentRunVideoQuoteTotalPoints, quoteAgentVideoTasks } from "./agent-run-video-quotes";
import { costlyAutoApproved } from "./agent-tool-risk";
import { ModelUnavailableError } from "@/lib/model-availability";

export { planToOps, taskResultOps } from "./agent-run-canvas-ops";
import { planReviewCorrection } from "./agent-run-review-correction";
import { canRetryLane, isLaneTask, joinLaneResults, laneFanout, laneRetryTask, laneState, refineLanePrompt, runLanePool, type LaneResult } from "./agent-run-lanes";
import { runTaskSelfCheck, SELF_CHECK_MAX_ROUNDS, selfCheckRedoTask, selfCheckWorkflowIssues, shouldRedoAfterSelfCheck } from "./agent-run-self-check";
import { agentModelSupportsVision, extractVideoKeyframes, loadVisionImage, posterUrls, preferredMediaUrl } from "./agent-vision";
import { refundReflectionCall, runAgentReflection } from "./agent-run-reflection";
import { callTokenUsage, createAgentRunUsageMeter, summarizeAgentRunUsage } from "./agent-run-usage";
export { acceptsMediaReference, mergeTaskReferences, requestedTextLimit, reviewCorrection, taskImageUrls, taskReferences, taskResultItems, textConstraintInstruction } from "./agent-run-execution-helpers";
import { taskResultItems } from "./agent-run-execution-helpers";

class AgentChildTaskTerminalError extends Error {}
export const AGENT_TASK_QUEUED_MESSAGE = "排队中：同时生成的任务已达上限，前面的完成后自动开始";

class AgentChildTaskDeferredError extends Error {
    constructor(
        message: string,
        readonly needsReview = false,
    ) {
        super(message);
    }
}

export async function canContinue(id: string, executionId: string) {
    const run = await getAgentRun(id);
    return Boolean(run && run.executionId === executionId && !["paused", "cancelled", "completed"].includes(run.status));
}

/** create_agent_plan 工具：v2 schema（字段带描述、strict、sourcePromptId 原文引用、canvasActions 画布操作）。 */
export const agentPlanTool = agentPlanToolV2;

export function normalizeTasks(
    plan: AgentPlan,
    skills: Awaited<ReturnType<typeof getAuthSettings>>["agentSkills"],
    settings: Awaited<ReturnType<typeof getAuthSettings>>,
    snapshot: unknown,
    requestPrompt: string,
    surface: CreativeSurface,
    referencedAssets: CreativeAsset[],
    requestedImageSize?: string,
    generationPreferences?: CreativeGenerationPreferences,
    promptSources: AgentPromptSource[] = buildAgentPromptSources(requestPrompt),
): AgentRunTask[] {
    // Skill 正文只进规划系统提示（agentPlannerSystemPrompt）；这里只取 Skill 的默认参数。媒体提示词不再拼 Skill 原文与「统一创作约束」块。
    const defaults = Object.assign({}, ...skills.map((skill) => skill.defaultConfig || {})) as Record<string, unknown>;
    // 引用校验（缺失/不存在即拒绝）在规划阶段完成并驱动修复轮；这里只做回填，旧计划没有引用时退回 prompt 字段。
    const resolvedSources = resolvePlanPromptSourcesByTask(plan, promptSources);
    const globalDefaults = settings.generationDefaults;
    const nodes = canvasSnapshotNodes(snapshot);
    const selectedNodeIds = new Set(selectedCanvasNodeIds(snapshot).filter((id) => nodes.has(id)));
    const selectedCanvasReferences = surface === "canvas" ? selectedCanvasReferenceNodes(snapshot) : [];
    const assets = new Map(referencedAssets.map((asset) => [asset.id, asset]));
    const referenceAliases = creativeAssetReferenceAliases(
        referencedAssets,
        referencedAssets.map((asset) => asset.id),
    );
    const configuredImageSize = agentSurfaceImageSize(surface, snapshot);
    const configuredSizeExplicit = surface === "canvas" && Boolean(configuredImageSize);
    const tasks: AgentRunTask[] = plan.deliverables.map((item, index) => {
        const source = resolvedSources[index];
        const optimizedPrompt = taskPromptBody(item, source);
        const preferredSize = item.type === "image" ? generationPreferences?.image?.size : item.type === "video" ? generationPreferences?.video?.size : undefined;
        const preferredQuality = item.type === "image" ? generationPreferences?.image?.quality : item.type === "video" ? generationPreferences?.video?.quality : undefined;
        const smartQuality = isCreativeAutoValue(preferredQuality) || isCreativeAutoValue(item.quality);
        const concretePreferredQuality = preferredQuality && !isCreativeAutoValue(preferredQuality) ? preferredQuality : undefined;
        const concretePlannedQuality = item.quality && !isCreativeAutoValue(item.quality) ? item.quality.trim() : undefined;
        const targetNodeId = surface === "canvas" ? resolveCanvasTaskTargetNodeId(item.targetNodeId, item.type, selectedNodeIds, nodes) : undefined;
        const target = targetNodeId ? nodes.get(targetNodeId) : undefined;
        const canvasReferences = selectedCanvasReferences.filter((reference) => canvasReferenceSupportsTask(reference.type, item.type));
        const frameIds = item.type === "video" ? videoFrameAssetIds(generationPreferences?.video) : [];
        const frameIdSet = new Set(frameIds);
        const explicitFrameAssets = resolveTaskReferences(frameIds, assets, item.type);
        const plannedAssets = target ? [] : resolveTaskReferences(item.assetIds, assets, item.type).filter((asset) => !frameIdSet.has(asset.id));
        const selectedAssets = [...explicitFrameAssets, ...plannedAssets];
        const frameRoles = new Map<string, VideoReferenceRole>([
            ...(generationPreferences?.video?.firstFrameAssetId ? ([[generationPreferences.video.firstFrameAssetId, "first_frame"]] as const) : []),
            ...(generationPreferences?.video?.lastFrameAssetId ? ([[generationPreferences.video.lastFrameAssetId, "last_frame"]] as const) : []),
        ]);
        const references: AgentRunReference[] = [
            ...(canvasReferences.length
                ? canvasReferences.map((reference) => ({ nodeId: reference.nodeId, url: reference.url, type: reference.type }))
                : target?.url && isMediaReferenceType(target.type)
                  ? [{ nodeId: targetNodeId, url: target.url, type: target.type }]
                  : []),
            ...selectedAssets.flatMap((asset) => {
                const url = assetAccessUrl(asset);
                const role = frameRoles.get(asset.id);
                return url && asset.type !== "text" ? [{ assetId: asset.id, url, type: asset.type, ...(role ? { role } : {}) }] : [];
            }),
        ];
        // 规划点名的参考图节点（视频引导：角色设定 / 场景图做分镜图参考，分镜图做视频首帧）。
        const plannedNodeReferences = surface === "canvas" && !target ? plannedCanvasNodeReferences(item.referenceNodeIds, nodes, item.type, new Set(references.map((reference) => reference.nodeId).filter(Boolean) as string[])) : [];
        if (plannedNodeReferences.length) references.splice(canvasReferences.length ? canvasReferences.length : 0, 0, ...plannedNodeReferences);
        const plannedNodeContext = plannedNodeReferences.length
            ? item.type === "video"
                ? `\n\n以参考图「${nodes.get(plannedNodeReferences[0]!.nodeId!)?.title || "分镜图"}」作为首帧，保持画面中人物外形与场景一致。`
                : `\n\n参考图依次为：${plannedNodeReferences.map((reference) => `「${nodes.get(reference.nodeId!)?.title || "参考图"}」`).join("、")}，保持人物外形、服装与场景风格一致。`
            : "";
        const primaryReference = references[0];
        const referenceContext = selectedAssets.map((asset) => mediaPromptAssetContext(asset, referenceAliases.get(asset.id))).filter(Boolean).join("\n");
        const selectedCanvasContext = canvasReferenceContext(canvasReferences);
        const targetContext = target ? canvasTargetEditContext(target, optimizedPrompt) : "";
        return {
            id: item.id?.trim() || `task-${index}`,
            targetNodeId: target ? targetNodeId : undefined,
            referenceAssetId: selectedAssets[0]?.id,
            referenceUrl: primaryReference?.url,
            referenceType: primaryReference?.type,
            references,
            title: item.title.trim(),
            type: item.type,
            model: resolvePlannedModel(settings, item.type, item.model),
            optimizedPrompt,
            ...(source ? { sourcePromptId: source.sourcePromptId, sourcePrompt: source.sourcePrompt, promptStrategy: source.promptStrategy } : {}),
            ...(item.type === "audio" && item.voiceStyle?.trim() ? { voiceStyle: item.voiceStyle.trim() } : {}),
            // 配音只读脚本：TTS 输入只有台词原文，不追加任何上下文。
            prompt:
                item.type === "audio"
                    ? optimizedPrompt
                    : `${optimizedPrompt}${textConstraintInstruction(requestPrompt, item.type)}${targetContext ? `\n\n${targetContext}` : ""}${selectedCanvasContext ? `\n\n使用本轮画布引用：\n${selectedCanvasContext}` : ""}${referenceContext ? `\n\n使用已引用创作资产：${referenceContext}` : ""}${plannedNodeContext}`,
            count: resolveAgentTaskCount(
                item.type,
                item.type === "image" ? generationPreferences?.image?.count || item.count : item.type === "video" ? generationPreferences?.video?.count || item.count : item.count,
                item.type === "video" ? defaults.videoCount || defaults.count : defaults.count,
                item.type === "image" ? globalDefaults.canvasImageCount : undefined,
            ),
            ratio: resolveAgentTaskRatio({
                type: item.type,
                requestPrompt,
                requestedImageSize,
                configuredImageSize: preferredSize !== undefined ? preferredSize : configuredImageSize,
                configuredSizeExplicit: preferredSize !== undefined ? true : configuredSizeExplicit,
                plannedRatio: item.ratio,
                defaultSize: textDefault(defaults.size),
                globalSize: ["image", "video"].includes(item.type) ? globalDefaults.imageSize : undefined,
                reference: target || canvasReferences.find((reference) => reference.type === "image") || (selectedAssets[0]?.type === "image" ? selectedAssets[0] : undefined),
            }),
            quality:
                concretePreferredQuality ||
                concretePlannedQuality ||
                (!smartQuality ? textDefault(item.type === "video" ? defaults.vquality : defaults.quality) || (item.type === "video" ? globalDefaults.videoQuality : item.type === "image" ? globalDefaults.imageQuality : undefined) : "auto"),
            sizeMode: item.type === "image" ? generationPreferences?.image?.sizeMode : undefined,
            resolution: item.type === "image" ? generationPreferences?.image?.resolution : undefined,
            style: item.type === "image" ? generationPreferences?.image?.style : undefined,
            outputFormat: item.type === "image" ? generationPreferences?.image?.outputFormat : undefined,
            background: item.type === "image" ? generationPreferences?.image?.background : undefined,
            moderation: item.type === "image" ? generationPreferences?.image?.moderation : undefined,
            responseFormat: item.type === "image" ? generationPreferences?.image?.responseFormat : undefined,
            seconds: item.type === "video" && generationPreferences?.video?.seconds ? generationPreferences.video.seconds : resolveAgentVideoSeconds(item.type, item.seconds, defaults.videoSeconds, globalDefaults.videoSeconds),
            voice: item.type === "audio" ? generationPreferences?.audio?.voice || item.voice?.trim() || textDefault(defaults.voice) || globalDefaults.audioVoice : item.voice?.trim() || textDefault(defaults.voice),
            format: item.type === "audio" ? generationPreferences?.audio?.format || item.format?.trim() || textDefault(defaults.format) || globalDefaults.audioFormat : item.format?.trim() || textDefault(defaults.format),
            generateAudio: item.type === "video" ? (generationPreferences?.video?.generateAudio ?? item.generateAudio) : undefined,
            watermark: item.type === "video" ? (generationPreferences?.video?.watermark ?? item.watermark) : undefined,
            speed: item.type === "audio" ? (generationPreferences?.audio?.speed ?? item.speed) : undefined,
            dependencies: (item.dependencies || []).map((dependency) => dependency.trim()),
            status: "ready",
            attempts: 0,
        };
    });
    tasks.forEach((task) => assertAgentTaskCapabilities(settings, task));
    // 重画 / 重新生成已有的同类媒体节点：结果原位替换该节点（旧内容进节点版本，可切回），不再在旁边新建。
    // 同一节点只给第一个任务原位替换，其余照常新建，避免两份结果争同一个节点。
    if (surface !== "canvas") return tasks;
    const claimed = new Set<string>();
    return tasks.map((task) => {
        const replaceNodeId = canvasRedrawReplaceNodeId(snapshot, task);
        if (!replaceNodeId || claimed.has(replaceNodeId)) return task;
        claimed.add(replaceNodeId);
        return { ...task, replaceNodeId, count: 1 };
    });
}

export function agentModelOptions(settings: Awaited<ReturnType<typeof getAuthSettings>>) {
    return settings.logicalModels
        .filter((model) => model.enabled && resolveLogicalModel(settings, model.capability, model.id))
        .map((model) => {
            const resolved = resolveLogicalModel(settings, model.capability, model.id);
            return { id: model.id, name: model.name, capability: model.capability, capabilityProfile: resolved?.capabilityProfile };
        });
}

type DirectAgentModelOption = {
    id: string;
    name: string;
    capability: LogicalModelCapability;
    capabilityProfile?: { maxBatchSize?: number };
};

export function directAgentPlan(models: DirectAgentModelOption[], prompt: string, assetIds: string[], preferences?: CreativeGenerationPreferences): AgentPlan {
    if (!models.length || models.some((model) => model.capability === "text")) throw new Error("当前模型不支持直接生成媒体");
    const allocations = directModelAllocations(models, preferences);
    return {
        intent: "generation",
        objective: prompt,
        reply: `已按你的选择使用 ${models.map((model) => `「${model.name}」`).join("、")} 分别执行生成。`,
        decisions: [{ label: "模型", value: models.map((model) => model.name).join("、"), reason: "使用你在模型面板中明确选择的模型，不再由智能规划改选" }],
        foundation: {
            complexity: "simple",
            brief: { objective: prompt, ...(assetIds.length ? { referenceStrategy: "使用已引用素材作为生成参考" } : {}) },
            direction: { summary: "严格执行用户当前描述" },
        },
        deliverables: allocations.map(({ model, count }, index) => ({
            id: `direct-model-task-${index + 1}`,
            title: `${model.name} 生成`,
            type: model.capability as "image" | "video" | "audio",
            model: model.id,
            prompt,
            sourcePromptId: "current",
            promptStrategy: "keep" as const,
            ...(model.capability === "audio" ? { script: prompt } : {}),
            count,
            dependencies: [],
            assetIds,
        })),
    };
}

export function directGenerationPreferences(preferences?: CreativeGenerationPreferences): CreativeGenerationPreferences | undefined {
    if (!preferences) return undefined;
    return {
        ...preferences,
        ...(preferences.image ? { image: { ...preferences.image, count: undefined } } : {}),
        ...(preferences.video ? { video: { ...preferences.video, count: undefined } } : {}),
    };
}

function directModelAllocations(models: DirectAgentModelOption[], preferences?: CreativeGenerationPreferences) {
    const counts = new Map<string, number>();
    for (const capability of ["image", "video", "audio"] as const) {
        const peers = models.filter((model) => model.capability === capability);
        if (!peers.length) continue;
        const requested = capability === "image" ? preferences?.image?.count : capability === "video" ? preferences?.video?.count : undefined;
        for (const allocation of distributeCreativeModelCounts(peers, requested)) counts.set(allocation.model.id, allocation.count);
    }
    return models.map((model) => ({ model, count: counts.get(model.id) || 1 }));
}

function assertAgentTaskCapabilities(settings: Awaited<ReturnType<typeof getAuthSettings>>, task: AgentRunTask) {
    if (!task.model) return;
    const candidates = resolveLogicalModelCandidates(settings, task.type, task.model);
    const references = task.type === "video" ? task.references || [] : [];
    const referenceImageCount = references.filter((reference) => reference.type === "image").length;
    const referenceVideoCount = references.filter((reference) => reference.type === "video").length;
    const referenceAudioCount = references.filter((reference) => reference.type === "audio").length;
    const input = {
        capability: task.type,
        batchSize: task.count,
        durationSeconds: task.seconds,
        aspectRatio: task.ratio,
        resolution: task.resolution || task.quality,
        sizeMode: task.sizeMode,
        imageQuality: task.type === "image" ? task.quality : undefined,
        imageStyle: task.style,
        imageOutputFormat: task.outputFormat,
        imageBackground: task.background,
        imageModeration: task.moderation,
        imageResponseFormat: task.responseFormat,
        ...(task.type === "video"
            ? {
                  referenceImageCount,
                  referenceVideoCount,
                  referenceAudioCount,
                  referenceTotalCount: references.length,
                  hasReferenceImageOrVideo: referenceImageCount + referenceVideoCount > 0,
              }
            : {}),
    } as const;
    if (candidates.some((candidate) => allowsCapability(candidate.capabilityProfile, input))) return;
    assertCapabilityConstraints(candidates[0]?.capabilityProfile, input);
    throw new Error("当前模型没有支持所选生成参数的可用渠道");
}

function allowsCapability(profile: Parameters<typeof assertCapabilityConstraints>[0], input: Parameters<typeof assertCapabilityConstraints>[1]) {
    try {
        assertCapabilityConstraints(profile, input);
        return true;
    } catch {
        return false;
    }
}

function defaultModel(settings: Awaited<ReturnType<typeof getAuthSettings>>, capability: LogicalModelCapability) {
    const model = capability === "image" ? settings.defaultModels.imageModel : capability === "video" ? settings.defaultModels.videoModel : capability === "audio" ? settings.defaultModels.audioModel : settings.defaultModels.textModel;
    return model && resolveLogicalModel(settings, capability, model) ? model : "";
}

export function resolvePlannedModel(settings: Awaited<ReturnType<typeof getAuthSettings>>, capability: LogicalModelCapability, planned: unknown) {
    const model = typeof planned === "string" ? planned.trim() : "";
    if (model && resolveLogicalModel(settings, capability, model)) return model;
    return defaultModel(settings, capability) || undefined;
}

export function agentPlanFallbackExample(models: ReturnType<typeof agentModelOptions>) {
    const sample = models.find((model) => model.capability === "image") || models[0];
    return JSON.stringify({
        intent: "generation",
        objective: "为新品发布制作一套统一视觉",
        audience: "关注产品设计与科技体验的用户",
        reply: "我建议先建立横版主视觉，再基于同一风格生成配套文案，保证主体和传播语一致。",
        decisions: [
            { label: "模型", value: sample?.name || sample?.id || "可用逻辑模型", reason: "匹配当前产物类型和画面表现需求" },
            { label: "画幅", value: "16:9", reason: "适合发布会舞台、网页头图和横屏展示" },
        ],
        foundation: {
            complexity: "complex",
            brief: {
                objective: "为新品发布制作一套统一视觉",
                audience: "关注产品设计与科技体验的用户",
                usage: "发布会、官网与社交传播",
                coreMessage: "突出产品设计和可靠体验",
                constraints: ["不夸大功能"],
                referenceStrategy: "优先保持已有产品素材的外观与颜色",
            },
            direction: {
                summary: "克制、现代、可信",
                style: "纪实科技商业视觉",
                composition: "以产品为中心，保留文案和延展空间",
                colors: ["深灰", "暖白"],
                lighting: "柔和轮廓光与清晰材质光",
                keywords: ["纪实", "高级", "清晰层次"],
                avoid: ["过度赛博", "无关装饰"],
            },
        },
        brand: { summary: "克制、现代、可信", colors: ["深灰", "暖白"], visualKeywords: ["纪实", "高级", "清晰层次"] },
        projectHandoff: null,
        skillIds: [],
        deliverables: [
            {
                id: "main-visual",
                title: "发布会主视觉",
                sourcePromptId: "current",
                promptStrategy: "optimize",
                targetNodeId: null,
                type: sample?.capability || "image",
                model: sample?.id || "",
                prompt: "只描述本任务画面的生成提示词（主体、构图、风格、光线）",
                script: null,
                voiceStyle: null,
                count: 1,
                ratio: "16:9",
                quality: "high",
                seconds: null,
                voice: null,
                format: null,
                generateAudio: null,
                watermark: null,
                speed: null,
                dependencies: [],
                assetIds: [],
                referenceNodeIds: null,
            },
        ],
        canvasActions: [],
        videoWorkflow: null,
    });
}

/** 规划点名的画布参考图节点 → 任务参考：只取有远程地址的图片节点；视频只取第一张并作为首帧，图片最多 4 张。 */
export function plannedCanvasNodeReferences(nodeIds: string[] | undefined, nodes: ReturnType<typeof canvasSnapshotNodes>, type: AgentRunTask["type"], exclude: ReadonlySet<string> = new Set()): AgentRunReference[] {
    if (type !== "image" && type !== "video") return [];
    const references = (nodeIds || []).flatMap((nodeId): AgentRunReference[] => {
        const node = nodes.get(nodeId);
        if (exclude.has(nodeId) || node?.type !== "image" || !node.url || node.url.startsWith("data:")) return [];
        return [{ nodeId, url: node.url, type: "image" }];
    });
    return type === "video" ? references.slice(0, 1).map((reference) => ({ ...reference, role: "first_frame" as const })) : references.slice(0, 4);
}

function textDefault(value: unknown) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
export async function executeTasks(runId: string, origin: string, cookie: string, executionId: string, executionSettings?: Awaited<ReturnType<typeof getAuthSettings>>) {
    const settings = executionSettings || (await getAuthSettings());
    while (await canContinue(runId, executionId)) {
        const run = await getAgentRun(runId);
        if (!run) return;
        const completed = new Set(run.tasks.filter((task) => task.status === "completed").map((task) => task.id));
        const ready = run.tasks.filter((task) => (task.status === "ready" || task.status === "running" || task.status === "needs_review") && task.dependencies.every((id) => completed.has(id))).slice(0, settings.generationConcurrency.agent);
        const dependentVideo = ready.find((task) => task.type === "video" && task.dependencies.length > 0 && !task.videoQuotes?.length);
        if (dependentVideo) {
            const executable = await withDependencyContext(runId, dependentVideo);
            const quotePlan = await quoteAgentVideoTasks({
                run,
                tasks: [executable],
                origin,
                cookie,
                settings,
                taskIds: new Set([executable.id]),
            });
            if (quotePlan.videoQuoteDigest) {
                const tasks = run.tasks.map((task) => (task.id === executable.id ? quotePlan.tasks[0] || task : task));
                const videoQuoteDigest = agentRunVideoQuoteDigest(tasks);
                // 会话打开「自动执行」且这条视频的报价不超过阈值：记下报价直接继续，不停下来等确认。
                if (costlyAutoApproved(run.riskPolicy, agentRunVideoQuoteTotalPoints(quotePlan.tasks), false)) {
                    const approved = await updateAgentRunById(runId, { tasks, videoQuoteDigest }, { type: "run.quote.auto_approved", data: { taskId: executable.id, points: agentRunVideoQuoteTotalPoints(quotePlan.tasks), maxAutoPoints: run.riskPolicy?.maxAutoPoints ?? 0 } }, ["running"], executionId);
                    if (!approved) return;
                    continue;
                }
                const awaiting = await updateAgentRunById(runId, { status: "awaiting_confirmation", executionId: undefined, tasks, videoQuoteDigest }, { type: "run.quote_confirmation_required", data: { quoteDigest: videoQuoteDigest, taskId: executable.id } }, ["running"], executionId);
                if (awaiting) await scheduleGenerationTask("agent", runId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "awaiting_confirmation" });
                return;
            }
        }
        if (!ready.length) {
            if (run.tasks.every((task) => task.status === "completed")) {
                if (!run.reviewed && shouldBlockOnReview(run)) {
                    const review = await reviewCompletedTasks(run, origin, cookie);
                    // 执行阶段自纠偏：复盘要求重做的任务带上修正要求重新执行一次，之后再复盘；超过轮数上限就照常完成并展示建议。
                    // 分路自检已经重画过的任务不再因复盘重做第二次（避免同一张图连续重画）。
                    const redone = new Set(run.tasks.filter((task) => (task.selfCheck?.round || 0) >= SELF_CHECK_MAX_ROUNDS).map((task) => task.id));
                    const correction = planReviewCorrection(run, { ...review, retryTaskIds: review.retryTaskIds.filter((id) => !redone.has(id)) });
                    if (correction) {
                        const correcting = await updateAgentRunById(
                            runId,
                            { tasks: correction.tasks, review, reviewed: false, reviewStatus: "review_completed", correctionRound: correction.round },
                            { type: "run.review.correcting", data: { review, taskIds: correction.taskIds, round: correction.round } },
                            ["running"],
                            executionId,
                        );
                        if (!correcting) return;
                        continue;
                    }
                    await updateAgentRunById(
                        runId,
                        { reviewed: true, review, reviewStatus: review.status === "unavailable" ? "review_unavailable" : "review_completed", timings: { ...(run.timings || { requestAcceptedAt: run.createdAt }), reviewCompletedAt: Date.now() } },
                        { type: review.status === "unavailable" ? "run.review.unavailable" : review.status === "needs_revision" ? "run.review.needs_revision" : "run.review.passed", data: { review } },
                        ["running"],
                        executionId,
                    );
                }
                let completedRun = (await getAgentRun(runId)) || run;
                // 视频工作流：自检没通过的镜头记进工作流状态，下一轮确认本阶段产物时推荐「重画这些镜头」（原有重画路径）。
                const workflowIssues = completedRun.videoWorkflow ? selfCheckWorkflowIssues(completedRun) : [];
                if (completedRun.videoWorkflow && (workflowIssues.length || completedRun.videoWorkflow.selfCheckIssues?.length)) {
                    const noted = await updateAgentRunById(runId, { videoWorkflow: { ...completedRun.videoWorkflow, selfCheckIssues: workflowIssues.length ? workflowIssues : undefined } }, undefined, ["running"], executionId);
                    if (!noted) return;
                    completedRun = noted;
                }
                const projectHandoff = await buildAgentProjectHandoff(completedRun);
                if (projectHandoff && !completedRun.projectHandoffEmitted) {
                    const emitted = await updateAgentRunById(runId, { projectHandoffEmitted: true }, { type: "project.handoff", data: projectHandoff }, ["running"], executionId);
                    if (!emitted) return;
                    completedRun = emitted;
                }
                // 复盘发言：模型看到真实产物后流式说一段收尾话 + 下一步建议；失败或关闭时用原有完成文案。
                const reflection = completedRun.surface === "canvas" && shouldReflectVideoWorkflow(completedRun) ? await runAgentReflection({ run: completedRun, origin, cookie, settings, emit: (event) => updateAgentRunById(runId, {}, event, ["running"], executionId) }) : undefined;
                // 复盘发言的 token 与积分记进本 run 用量（发言没能落库时会退费，下面不再计入）。
                const reflectionUsage = reflection ? createAgentRunUsageMeter(completedRun.usage) : undefined;
                if (reflection && reflectionUsage) {
                    reflectionUsage.addTokens(callTokenUsage(reflection.call.usage, [], reflection.call.arguments));
                    reflectionUsage.addPoints(reflection.call.pointsCost);
                }
                const finalUsage = reflectionUsage ? reflectionUsage.snapshot() : completedRun.usage;
                const usageSummary = await summarizeAgentRunUsage({ ...completedRun, usage: finalUsage });
                const reply = `${reflection?.message || agentRunCompletionReply(completedRun)}${projectHandoff ? `\n\n已创建${projectHandoff.surface === "canvas" ? "画布" : "短剧"}项目「${projectHandoff.title}」，可以从当前对话直接打开。` : ""}`;
                const backgroundReview = !shouldBlockOnReview(completedRun) && !completedRun.reviewed;
                const finished = await updateAgentRunById(
                    runId,
                    {
                        status: "completed",
                        executionId: undefined,
                        ...(finalUsage ? { usage: finalUsage } : {}),
                        ...(backgroundReview ? { reviewStatus: "review_pending" as const, reviewAttempts: completedRun.reviewAttempts || 0 } : {}),
                        timings: { ...(completedRun.timings || { requestAcceptedAt: completedRun.createdAt }), allResultsReadyAt: completedRun.timings?.allResultsReadyAt || Date.now(), runCompletedAt: Date.now() },
                    },
                    { type: "run.completed", data: { completed: completedRun.tasks.length, assetIds: completedRun.assetIds, projectHandoff, reply: videoWorkflowStageReply(completedRun, reply), ...(reflection ? { reflection: { suggestions: reflection.suggestions } } : {}), ...videoWorkflowCompletionData(completedRun), usage: usageSummary } },
                    ["running"],
                    executionId,
                );
                // 发言没能随完成落库（run 已被取消 / 接管）：这次复盘调用不收费。
                if (!finished && reflection) await refundReflectionCall(completedRun.userId, reflection.model, reflection.call).catch((error: unknown) => console.error("Agent reflection refund failed", error instanceof Error ? error.message : error));
                if (finished && backgroundReview) await scheduleGenerationTask("agent", runId, { executionPhase: "review_pending", nextPollAt: Date.now(), lastUpstreamStatus: "review_pending" });
                return;
            }
            const blocked = run.tasks.filter((task) => task.status === "ready");
            const terminalTasks = blocked.length ? run.tasks.map((task) => (task.status === "ready" ? { ...task, status: "failed" as const, error: "前置任务未完成" } : task)) : run.tasks;
            const partialSuccess = Boolean(run.assetIds.length) && terminalTasks.some((task) => task.status === "failed") && terminalTasks.every((task) => task.status === "completed" || task.status === "failed");
            if (partialSuccess) {
                await updateAgentRunById(
                    runId,
                    {
                        status: "completed",
                        executionId: undefined,
                        tasks: terminalTasks,
                        timings: { ...(run.timings || { requestAcceptedAt: run.createdAt }), allResultsReadyAt: run.timings?.allResultsReadyAt || Date.now(), runCompletedAt: Date.now() },
                    },
                    { type: "run.completed", data: { completed: terminalTasks.filter((task) => task.status === "completed").length, partial: true, assetIds: run.assetIds, reply: agentRunFailureMessage(terminalTasks), usage: await summarizeAgentRunUsage(run) } },
                    ["running"],
                    executionId,
                );
                return;
            }
            const failure = agentRunFailureMessage(terminalTasks);
            await updateAgentRunById(runId, { status: "failed", executionId: undefined, tasks: terminalTasks, failure, failureStage: "task_execution" }, { type: "run.failed", data: { message: failure, usage: await summarizeAgentRunUsage(run) } }, ["running"], executionId);
            return;
        }
        // 并行分路：一路做完立刻拉起下一个就绪任务（不再整批等齐）；每路独立重试 / 自检，结果按计划顺序合流。
        const results = await runTaskLanes(runId, ready, origin, cookie, executionId, settings);
        // 运行中的花费：每批任务结束后汇总一次「已花 / 预计」，面板据此更新进度行。
        const usageRun = await getAgentRun(runId);
        if (usageRun) await updateAgentRunById(runId, {}, { type: "run.usage", data: await summarizeAgentRunUsage(usageRun) }, ["running"], executionId);
        if (results.some((result) => result === "needs_review")) {
            const latest = await getAgentRun(runId);
            if (latest?.status === "running") {
                await updateAgentRunById(runId, { status: "paused", executionId: undefined }, { type: "run.paused", data: { message: "上游创建结果待确认，任务已暂停并保留原任务身份" } }, ["running"], executionId);
            }
            return;
        }
        if (results.some((result) => result === "deferred")) return;
    }
}

function shouldBlockOnReview(run: AgentRun) {
    return run.tasks.length > 1 || run.surface === "drama" || /严格检查|高质量模式|完整复盘/u.test(run.prompt);
}

export async function processAgentRunReview(run: AgentRun, origin: string, cookie: string) {
    if (run.status !== "completed" || run.reviewed) return { status: "completed" as const, attempts: run.reviewAttempts || 0 };
    const attempts = (run.reviewAttempts || 0) + 1;
    const started = await updateAgentRunById(run.id, { reviewStatus: "reviewing", reviewAttempts: attempts }, { type: "run.review.started", data: { attempt: attempts } }, ["completed"]);
    if (!started || started.reviewed) return { status: "completed" as const, attempts };
    try {
        const review = await reviewCompletedTasks(started, origin, cookie);
        await updateAgentRunById(
            started.id,
            { reviewed: true, review, reviewStatus: review.status === "unavailable" ? "review_unavailable" : "review_completed", timings: { ...(started.timings || { requestAcceptedAt: started.createdAt }), reviewCompletedAt: Date.now() } },
            { type: "run.review.background", data: { status: review.status, issueCount: review.issues.length } },
            ["completed"],
        );
        return { status: review.status === "unavailable" ? ("unavailable" as const) : ("completed" as const), attempts };
    } catch (error) {
        const message = toSafeGenerationErrorMessage(error, "复盘服务暂时不可用");
        const review: CreativeReview = { mode: "unavailable", status: "unavailable", summary: message, issues: [], retryTaskIds: [] };
        await updateAgentRunById(
            started.id,
            { reviewed: true, review, reviewStatus: "review_unavailable", timings: { ...(started.timings || { requestAcceptedAt: started.createdAt }), reviewCompletedAt: Date.now() } },
            { type: "run.review.background", data: { status: "unavailable", issueCount: 0 } },
            ["completed"],
        );
        return { status: "unavailable" as const, attempts };
    }
}

async function reviewCompletedTasks(run: AgentRun, origin: string, cookie: string) {
    const foundation = run.foundation || {
        complexity: "complex" as const,
        brief: { objective: run.prompt },
        direction: { summary: "保持所有产物的主体、信息和视觉语言一致" },
    };
    return reviewCreativeOutputs({
        origin,
        cookie,
        userId: run.userId,
        billingId: run.id,
        foundation,
        tasks: await reviewTaskInputs(run, origin, cookie),
    });
}

/**
 * 复盘（整套一致性检查）的输入：模型能看图时，图片任务取回内联（本地 / 测试桩地址上游访问不到），视频任务附首 / 尾关键帧，
 * 用于检查多镜头之间的角色一致性；模型不能看图时一张都不附（复盘按文本模式进行，不评价画面）。
 */
async function reviewTaskInputs(run: AgentRun, origin: string, cookie: string) {
    const settings = await getAuthSettings().catch(() => undefined);
    const model = settings?.defaultModels.textModel;
    const candidate = settings && model ? resolveLogicalModelCandidates(settings, "text", model)[0] : undefined;
    const visionSupported = candidate ? agentModelSupportsVision(candidate) : true;
    return Promise.all(
        run.tasks.map(async (task) => {
            const base = { id: task.id, title: task.title, type: task.type, prompt: task.prompt, resultSummary: resultSummary(task.result) };
            if (!visionSupported || task.status !== "completed") return { ...base, imageUrls: [] };
            if (task.type === "image") {
                const urls = taskImageUrls(task.result).slice(0, 2);
                // 公网 https 原样交给复盘服务；其余（http / 内网）在这里取回内联，避免复盘「看不到图」却按视觉模式评价。
                const loaded = await Promise.all(urls.map((url) => (/^https:\/\//iu.test(url) || url.startsWith("/api/") || url.startsWith("data:") ? Promise.resolve(url) : loadVisionImage(url, origin, cookie).catch(() => ""))));
                return { ...base, imageUrls: loaded.filter(Boolean) };
            }
            if (task.type === "video") {
                const item = taskResultItems(task.result)[0];
                const frames = item ? await extractVideoKeyframes({ videoUrl: preferredMediaUrl(item), posterUrls: posterUrls(item), origin, cookie, count: 2, fallbackSeconds: task.seconds }).catch(() => ({ frames: [] as string[] })) : { frames: [] as string[] };
                return { ...base, imageUrls: frames.frames };
            }
            return { ...base, imageUrls: [] };
        }),
    );
}

/**
 * 分路同时跑的路数：不超过 Agent 并发，也不超过这批视觉任务各自类型的用户并发（如视频 2 路），
 * 否则多出来的一路提交时会被「当前用户视频任务已达到并发上限」拒掉。
 */
export function laneConcurrency(limits: { agent?: number; image?: number; video?: number; audio?: number; text?: number }, tasks: Array<Pick<AgentRunTask, "type">>) {
    const types = Array.from(new Set(tasks.map((task) => task.type).filter((type) => type === "image" || type === "video")));
    const typeLimit = types.length ? Math.min(...types.map((type) => limits[type] || 1)) : Infinity;
    return Math.max(1, Math.min(limits.agent || 1, typeLimit));
}

/**
 * 并行分路执行一批就绪任务：最多 generationConcurrency.agent 路同时跑，一路空出来就拉起下一个刚满足依赖的任务。
 * 未报价的依赖视频不在这里领取（交回外层先报价确认）。任何一路需要人工确认（needs_review）或等待（deferred）后不再领新任务。
 */
async function runTaskLanes(runId: string, initial: AgentRunTask[], origin: string, cookie: string, executionId: string, settings: Awaited<ReturnType<typeof getAuthSettings>>): Promise<LaneResult[]> {
    const concurrency = laneConcurrency(settings.generationConcurrency, initial);
    const seen = new Set<string>();
    const queue = [...initial];
    const next = async (): Promise<AgentRunTask | undefined> => {
        while (queue.length) {
            const task = queue.shift()!;
            if (!seen.has(task.id)) {
                seen.add(task.id);
                return task;
            }
        }
        const run = await getAgentRun(runId);
        if (!run || run.executionId !== executionId) return undefined;
        const completed = new Set(run.tasks.filter((task) => task.status === "completed").map((task) => task.id));
        const task = run.tasks.find((item) => !seen.has(item.id) && item.status === "ready" && item.dependencies.every((id) => completed.has(id)) && !(item.type === "video" && item.dependencies.length > 0 && !item.videoQuotes?.length));
        if (task) seen.add(task.id);
        return task;
    };
    const results = await runLanePool<AgentRunTask, LaneResult>({
        concurrency,
        next,
        work: (task) => runLaneTask(runId, task, origin, cookie, executionId, settings, concurrency),
        stop: (result) => result === "needs_review" || result === "deferred",
    });
    const run = await getAgentRun(runId);
    return joinLaneResults(run?.tasks || initial, results).map((item) => item.result);
}

/**
 * 一路：整理提示词 → 生成 → 失败时本路重试 → 看图自检（没通过的图片在本路内按修正要求重画 1 轮）。
 * 非分路模式（少于 2 个视觉任务）或非视觉任务直接生成，行为与原来一致。
 */
async function runLaneTask(runId: string, task: AgentRunTask, origin: string, cookie: string, executionId: string, settings: Awaited<ReturnType<typeof getAuthSettings>>, concurrency: number): Promise<LaneResult> {
    const run = await getAgentRun(runId);
    if (!run || !laneFanout(run) || !isLaneTask(task)) return runTaskWithRetry(runId, task, origin, cookie, executionId, settings);
    const setLane = async (current: AgentRunTask, phase: NonNullable<AgentRunTask["lane"]>["phase"], patch: Partial<AgentRunTask> = {}, retries?: number) => {
        const lane = laneState(run, current, concurrency, phase, retries ?? current.lane?.retries ?? 0);
        const updated = await patchTask(runId, current.id, { ...patch, lane }, "task.lane", executionId);
        return updated?.tasks.find((item) => item.id === current.id) || { ...current, ...patch, lane };
    };
    let current = task;
    // 已提交过的任务（恢复执行）不再整理提示词，直接接着等结果。
    if (!agentTaskHasResumableSubmission(task)) {
        const refined = refineLanePrompt(run, task);
        current = await setLane(current, "refine", refined ? { prompt: refined } : {});
    }
    current = await setLane(current, "generate");
    let result: LaneResult = await runTaskWithRetry(runId, current, origin, cookie, executionId, settings);
    const latest = async () => (await getAgentRun(runId))?.tasks.find((item) => item.id === task.id);
    // 本路失败重试：不影响其他路。
    for (;;) {
        if (result !== "failed" || !(await canContinue(runId, executionId))) break;
        const failed = await latest();
        if (!failed || !canRetryLane(failed)) break;
        current = await setLane(failed, "retry", laneRetryTask(failed), (failed.lane?.retries || 0) + 1);
        result = await runTaskWithRetry(runId, current, origin, cookie, executionId, settings);
    }
    // 看图自检：多镜头 / 批量图片的每一路生成完各自检查；没通过的图片在本路内重画一轮后再检。
    for (let round = 1; result === "completed" && round <= SELF_CHECK_MAX_ROUNDS; round += 1) {
        const done = await latest();
        const freshRun = await getAgentRun(runId);
        if (!done || !freshRun || !(await canContinue(runId, executionId))) break;
        await setLane(done, "check");
        const check = await runTaskSelfCheck({ run: freshRun, task: done, taskIndex: freshRun.tasks.findIndex((item) => item.id === done.id), round, origin, cookie, settings });
        if (!check) break;
        const checked = await patchTask(runId, done.id, { selfCheck: check }, "task.self_check", executionId);
        if (!checked || !shouldRedoAfterSelfCheck(done, check)) break;
        current = await setLane(done, "retry", selfCheckRedoTask(done, check), (done.lane?.retries || 0) + 1);
        result = await runTaskWithRetry(runId, current, origin, cookie, executionId, settings);
    }
    const final = await latest();
    if (final && (await canContinue(runId, executionId))) await setLane(final, result === "completed" ? "done" : result === "failed" ? "failed" : final.lane?.phase || "generate");
    return result;
}

export async function requestFunctionCall(
    origin: string,
    cookie: string,
    candidate: TextPlanningCandidate,
    input: PlanningMessage[],
    tool: { name: string; description: string; parameters: Record<string, unknown>; strict?: boolean },
    name: string,
    signal: AbortSignal,
    userId: string,
    billingModel: string,
    allowNaturalLanguage = false,
    pointsIdempotencyKey?: string,
    stream = false,
    onStreamStart?: (headers?: Headers) => Promise<void> | void,
    hooks: { onReasoningDelta?: (delta: string) => void; onArgumentsDelta?: (delta: string) => void } = {},
) {
    const requestHeaders = runtimeRequestHeaders(cookie, {
        "Content-Type": "application/json",
        ...(pointsIdempotencyKey ? { "Idempotency-Key": pointsIdempotencyKey, "X-Client-Request-Id": pointsIdempotencyKey } : {}),
        ...systemAiBillingHeaders(billingModel, pointsIdempotencyKey, candidate.upstreamModel),
    });
    const call = await requestStructuredText({
        origin,
        cookie,
        candidate,
        messages: input,
        tool: { name: tool.name, description: tool.description, parameters: tool.parameters as Record<string, unknown>, ...(tool.strict ? { strict: true } : {}) },
        headers: requestHeaders,
        signal,
        allowNaturalLanguage,
        stream,
        onStreamStart,
        ...hooks,
        onInvalidResponse: (headers) => refundTextResponse(userId, billingModel, headers),
    });
    return readFunctionCallResult(call.arguments, call.headers, call.protocol, call.elapsedMs, call.transport, call.fallbackReason, call.usage);
}

/**
 * 多轮规划的一步：同一套计费头（每步独立的计费幂等键，由调用方传入），返回模型这一步的工具调用。
 * billing 记录这一步的扣费（pointsCost / pointsRecordId），退费沿用 refundFunctionCall。
 */
export async function requestPlanningStepCall(input: {
    origin: string;
    cookie: string;
    candidate: TextPlanningCandidate;
    messages: PlanningStepMessage[];
    tools: TextPlanningTool[];
    finalTool: string;
    forceTool?: string;
    signal: AbortSignal;
    userId: string;
    billingModel: string;
    pointsIdempotencyKey: string;
    stream?: boolean;
    onStreamStart?: () => Promise<void> | void;
    /** 上游开始返回时交回这一步的计费信息（中途被插话打断时据此退费）。 */
    onCharged?: (billing: AgentFunctionCallResult) => void;
    onReasoningDelta?: (delta: string) => void;
    onToolArgumentsDelta?: (callKey: string, name: string, delta: string) => void;
    onContentDelta?: (delta: string) => void;
}): Promise<{ calls: PlanningToolCall[]; billing: AgentFunctionCallResult; content?: string }> {
    const headers = runtimeRequestHeaders(input.cookie, {
        "Content-Type": "application/json",
        "Idempotency-Key": input.pointsIdempotencyKey,
        "X-Client-Request-Id": input.pointsIdempotencyKey,
        ...systemAiBillingHeaders(input.billingModel, input.pointsIdempotencyKey, input.candidate.upstreamModel),
    });
    const step = await requestPlanningStep({
        origin: input.origin,
        cookie: input.cookie,
        candidate: input.candidate,
        messages: input.messages,
        tools: input.tools,
        finalTool: input.finalTool,
        forceTool: input.forceTool,
        headers,
        signal: input.signal,
        stream: input.stream,
        onStreamStart: (responseHeaders) => {
            if (responseHeaders) input.onCharged?.(readFunctionCallResult("", responseHeaders));
            return input.onStreamStart?.();
        },
        onReasoningDelta: input.onReasoningDelta,
        onToolArgumentsDelta: input.onToolArgumentsDelta,
        onContentDelta: input.onContentDelta,
        onInvalidResponse: (responseHeaders) => refundTextResponse(input.userId, input.billingModel, responseHeaders),
    });
    return { calls: step.calls, billing: readFunctionCallResult(JSON.stringify(step.calls), step.headers, step.protocol, step.elapsedMs, step.transport, step.fallbackReason, step.usage), ...(step.content ? { content: step.content } : {}) };
}

export function responseOutputText(payload: { output_text?: string; output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> }) {
    const direct = payload.output_text?.trim();
    if (direct) return direct;
    return (
        payload.output
            ?.flatMap((item) => item.content || [])
            .find((item) => item.type === "output_text" && item.text?.trim())
            ?.text?.trim() || ""
    );
}

export function readFunctionCallResult(argumentsText: string, headers: Headers, protocol?: AgentFunctionCallResult["protocol"], elapsedMs?: number, transport?: AgentFunctionCallResult["transport"], fallbackReason?: string, usage?: AgentFunctionCallResult["usage"]): AgentFunctionCallResult {
    const pointsRemaining = Number(headers.get("x-vozeb-pro-points-remaining"));
    return {
        ...(usage ? { usage } : {}),
        arguments: argumentsText,
        protocol,
        elapsedMs,
        transport,
        fallbackReason,
        pointsRemaining: Number.isFinite(pointsRemaining) ? pointsRemaining : undefined,
        ...readSystemAiBilling(headers),
    };
}

export async function refundFunctionCall(userId: string, model: string, call: AgentFunctionCallResult) {
    // Planning/review calls are billed to the Agent run itself, never to a generation task's billing record.
    if (hasSystemAiCharge(call)) await refundUserPoints(userId, model, call.pointsCost, "text", 1, undefined, call.pointsRecordId, undefined, { detachedFromTask: true });
}

export async function refundTextResponse(userId: string, model: string, headers: Headers) {
    const billing = readSystemAiBilling(headers);
    if (hasSystemAiCharge(billing)) await refundUserPoints(userId, model, billing.pointsCost, "text", 1, undefined, billing.pointsRecordId, undefined, { detachedFromTask: true });
}

export async function runTaskWithRetry(runId: string, task: AgentRunTask, origin: string, cookie: string, executionId: string, settings?: Awaited<ReturnType<typeof getAuthSettings>>) {
    const resumeExisting = agentTaskHasResumableSubmission(task);
    const attempt = agentTaskExecutionAttempt(task);
    if (!(await canContinue(runId, executionId))) return;
    if (!resumeExisting && !(await patchTask(runId, task.id, { status: "running", attempts: attempt, error: undefined }, "task.running", executionId))) return;
    try {
        const activeRun = await getAgentRun(runId);
        if (!activeRun || activeRun.executionId !== executionId) return;
        const currentTask = activeRun.tasks.find((item) => item.id === task.id) || task;
        const executableTask = await withDependencyContext(runId, currentTask);
        const dispatched = await dispatchTask(executableTask, origin, cookie, settings || (await getAuthSettings()), activeRun, executionId, attempt);
        const result = dispatched.result;
        validateAgentTaskResult(task.type, result);
        await patchTask(runId, task.id, {}, "task.validated", executionId);
        const registeredAssetIds = dispatched.assetIds ?? (await registerAgentTaskAssets(activeRun, { ...executableTask, attempts: attempt, result }, result, dispatched.sourceTaskIds)).map((asset) => asset.id);
        await patchTask(
            runId,
            task.id,
            {
                status: "completed",
                result,
                error: undefined,
                taskId: dispatched.sourceTaskIds.at(-1),
                taskIds: dispatched.sourceTaskIds,
                assetIds: registeredAssetIds,
                referenceAssetId: executableTask.referenceAssetId,
                referenceUrl: executableTask.referenceUrl,
                referenceType: executableTask.referenceType,
                references: executableTask.references,
            },
            "task.completed",
            executionId,
        );
        return "completed" as const;
    } catch (error) {
        if (error instanceof AgentChildTaskDeferredError) {
            const latest = await getAgentRun(runId);
            const latestTask = latest?.tasks.find((item) => item.id === task.id);
            if (error.needsReview && latestTask && (await canContinue(runId, executionId))) {
                const childTasks = latestTask.childTasks?.map((child) => (child.status === "pending" || child.status === "needs_review" ? { ...child, status: "needs_review" as const, error: error.message } : child));
                await patchTask(runId, task.id, { status: "needs_review", error: error.message, ...(childTasks ? { childTasks } : {}) }, "task.needs_review", executionId);
                return "needs_review" as const;
            }
            if (latestTask && latestTask.error !== error.message && (await canContinue(runId, executionId))) {
                await patchTask(runId, task.id, { error: error.message }, "task.waiting", executionId);
            }
            return "deferred" as const;
        }
        const message = toSafeGenerationErrorMessage(error, "生成任务失败");
        if (await canContinue(runId, executionId)) {
            const latest = await getAgentRun(runId);
            const childTasks = latest?.tasks.find((item) => item.id === task.id)?.childTasks?.map((child) => (child.status === "pending" ? { ...child, status: "failed" as const, error: message } : child));
            await patchTask(runId, task.id, { status: "failed", error: message, ...(childTasks ? { childTasks } : {}) }, "task.failed", executionId);
        }
        return "failed" as const;
    }
}

export async function resumeDispatchedTask(run: AgentRun, task: AgentRunTask, taskId: string, attempt: number, origin: string, cookie: string, executionId: string) {
    await linkAgentChildTask(run, task, taskId, attempt);
    return { result: await pollTask(origin, taskPath(task.type), taskId, cookie, run.id, task.type, executionId), sourceTaskIds: [taskId] };
}

export async function withDependencyContext(runId: string, task: AgentRunTask): Promise<AgentRunTask> {
    const run = await getAgentRun(runId);
    if (!run || !task.dependencies.length) return task;
    const dependencies = run?.tasks.filter((item) => task.dependencies.includes(item.id) && item.status === "completed") || [];
    const dependencyAssets = await getCreativeAssetsByIds(Array.from(new Set(dependencies.flatMap((item) => item.assetIds || []))), run?.userId);
    const dependencyReferences = dependencyAssets.flatMap((asset) => {
        const url = assetAccessUrl(asset);
        if (!url || !acceptsMediaReference(task.type, asset.type)) return [];
        return [{ assetId: asset.id, sourceTaskId: asset.sourceTaskId, url, type: asset.type }] satisfies AgentRunReference[];
    });
    const references = mergeTaskReferences(taskReferences(task), dependencyReferences);
    const taskContext = dependencies
        .map((item) => `【${item.title}】${resultSummary(item.result)}`)
        .filter((item) => item.length > 4)
        .join("\n");
    const assetContext = dependencyAssets.map((asset) => mediaPromptAssetContext(asset)).filter(Boolean).join("\n");
    const context = [taskContext, assetContext].filter(Boolean).join("\n");
    const primaryReference = references[0];
    return {
        ...task,
        referenceAssetId: primaryReference?.assetId || task.referenceAssetId,
        referenceUrl: primaryReference?.url || task.referenceUrl,
        referenceType: primaryReference?.type || task.referenceType,
        references,
        // 配音只读脚本：依赖上下文只作为参考媒体，不拼进 TTS 文本。
        prompt: context && task.type !== "audio" ? `${task.prompt}\n\n请保持与以下已完成产物一致，并将依赖媒体作为真实生成参考：\n${context}` : task.prompt,
    };
}

export function taskPath(type: AgentRunTask["type"]) {
    return type === "image" ? "/api/image-tasks" : type === "video" ? "/api/video-tasks" : type === "audio" ? "/api/audio-tasks" : "/api/text-tasks";
}

export async function dispatchTask(task: AgentRunTask, origin: string, cookie: string, settings: Awaited<ReturnType<typeof getAuthSettings>>, run: AgentRun, executionId: string, attempt: number) {
    const directTextContent = run.surface === "canvas" ? directCanvasTextContent(task) : null;
    if (directTextContent) return { result: { content: directTextContent }, sourceTaskIds: [`direct-${run.id}-${task.id}`] };
    const model = resolvePlannedModel(settings, task.type, task.model);
    const resolved = resolveLogicalModel(settings, task.type, model || "");
    const channel = resolved?.channel;
    if (!model || !channel || !resolved) throw new ModelUnavailableError(task.type, `后台尚未配置可用的默认${task.type === "image" ? "图片" : task.type === "video" ? "视频" : task.type === "audio" ? "音频" : "文本"}模型（task=${task.id}, model=${model || "空"}）`);
    const config = {
        apiSource: "system",
        baseUrl: `/api/ai/system/${encodeURIComponent(channel.id)}`,
        apiKey: "",
        apiFormat: channel.apiFormat || "openai",
        model,
        ...(task.type === "image"
            ? {
                  ...(task.quality ? { quality: task.quality } : {}),
                  ...(task.ratio ? { size: task.ratio } : {}),
                  ...(task.sizeMode ? { sizeMode: task.sizeMode } : {}),
                  ...(task.resolution ? { resolution: task.resolution } : {}),
                  ...(task.style ? { style: task.style } : {}),
                  ...(task.outputFormat ? { outputFormat: task.outputFormat } : {}),
                  ...(task.background ? { background: task.background } : {}),
                  ...(task.moderation ? { moderation: task.moderation } : {}),
                  ...(task.responseFormat ? { responseFormat: task.responseFormat } : {}),
              }
            : {}),
        ...(task.type === "video"
            ? {
                  ...(task.ratio ? { size: task.ratio } : {}),
                  ...(task.seconds ? { videoSeconds: String(task.seconds) } : {}),
                  ...(task.quality ? { vquality: task.quality } : {}),
                  ...(task.generateAudio !== undefined ? { videoGenerateAudio: String(task.generateAudio) } : {}),
                  ...(task.watermark !== undefined ? { videoWatermark: String(task.watermark) } : {}),
              }
            : {}),
        ...(task.type === "audio" ? { ...(task.voice ? { voice: task.voice } : {}), ...(task.format ? { format: task.format } : {}), ...(task.speed ? { speed: String(task.speed) } : {}), ...(task.voiceStyle ? { instructions: task.voiceStyle } : {}) } : {}),
    };
    const path = task.type === "image" ? "/api/image-tasks" : task.type === "video" ? "/api/video-generation-tasks" : task.type === "audio" ? "/api/audio-tasks" : "/api/text-tasks";
    const references = taskReferences(task);
    const source = run.surface === "canvas" ? "canvas" : run.surface === "drama" ? "drama" : "agent";
    const context = { conversationId: run.conversationId, runId: run.id, surface: run.surface, projectId: run.projectId, parentTaskId: task.id, attemptNo: attempt, clientRequestId: `${run.clientRequestId}:${task.id}:${attempt}` };
    const body =
        task.type === "image"
            ? {
                  config,
                  prompt: task.prompt,
                  source,
                  title: task.title,
                  kind: references.length ? "edit" : "generation",
                  references: references.filter((item) => item.type === "image").map((item) => ({ dataUrl: "", url: item.url })),
                  context,
              }
            : task.type === "video"
               ? { config, prompt: task.prompt, references: references.map((item) => ({ type: item.type, url: item.url, ...(item.role ? { role: item.role } : {}) })), source, context }
              : task.type === "audio"
                ? { config, prompt: task.prompt, source, context }
                : { config, messages: [{ role: "user", content: task.prompt }] };
    const copies = agentTaskCopies(task.type, task.count);
    const initialChildren = normalizeChildTasks(task);
    const outcomes = await mapWithConcurrency(copies, settings.generationConcurrency[task.type === "image" ? "image" : task.type === "video" ? "video" : task.type === "audio" ? "audio" : "text"], async (index) => {
        if (!(await canContinue(run.id, executionId))) throw new Error("Agent Run 已暂停、取消或已由新执行器接管");
        let child = initialChildren
            .map((item, childIndex) => ({ item, copyIndex: item.copyIndex || childIndex + 1 }))
            .filter((item) => item.copyIndex === index + 1)
            .map(({ item }) => item)
            .sort((left, right) => right.attempt - left.attempt)[0];
        let taskId = child?.id;
        if (!taskId) {
            const bodyForCopy = {
                ...body,
                ...(task.type === "video" && task.videoQuotes?.find((item) => item.copyIndex === index + 1) ? { expectedQuote: task.videoQuotes.find((item) => item.copyIndex === index + 1)!.quote } : {}),
                context: { ...context, clientRequestId: `${run.clientRequestId}:${task.id}:${attempt}:${index + 1}` },
            };
            const response = await fetchInternalApi(`${origin}${path}`, { method: "POST", headers: runtimeRequestHeaders(cookie, { "Content-Type": "application/json" }), body: JSON.stringify(bodyForCopy), cache: "no-store" });
            // 用户同类任务已到并发上限（429）：不算失败，本路先排队，执行循环稍后再提交。
            if (response.status === 429) throw new AgentChildTaskDeferredError(AGENT_TASK_QUEUED_MESSAGE);
            if (!response.ok) throw new Error((await response.text()) || "生成任务创建失败");
            const payload = (await response.json()) as { task?: { id?: string } };
            const createdTaskId = payload.task?.id;
            if (!createdTaskId) throw new Error("生成任务未返回任务 ID");
            taskId = createdTaskId;
            await linkAgentChildTask(run, task, taskId, attempt);
            child = { id: taskId, status: "pending", attempt, copyIndex: index + 1 };
            if (!(await patchTask(run.id, task.id, { taskId, taskIds: [taskId], childTasks: [child] }, "task.created", executionId))) throw new Error("Agent Run 已由新执行器接管");
        }
        try {
            if (child?.status === "completed") {
                const registered = await registerAgentTaskAssets(run, { ...task, title: copies > 1 ? `${task.title} ${index + 1}` : task.title, count: 1, attempts: attempt, result: child.result }, child.result, [taskId]);
                const assetIds = registered.map((asset) => asset.id);
                await patchTask(run.id, task.id, { assetIds }, "task.child.restored", executionId);
                return { index, result: child.result, taskId, assetIds };
            }
            const result = await pollTask(origin, task.type === "video" ? "/api/video-tasks" : path, taskId, cookie, run.id, task.type, executionId, child?.status === "needs_review");
            const registered = await registerAgentTaskAssets(run, { ...task, title: copies > 1 ? `${task.title} ${index + 1}` : task.title, count: 1, attempts: attempt, result }, result, [taskId]);
            const assetIds = registered.map((asset) => asset.id);
            const completedChild = { id: taskId, status: "completed" as const, attempt: child?.attempt || attempt, result };
            if (!(await patchTask(run.id, task.id, { taskId, taskIds: [taskId], childTasks: [completedChild], assetIds }, "task.child.completed", executionId))) throw new Error("Agent Run 已由新执行器接管");
            return { index, result, taskId, assetIds };
        } catch (error) {
            if (error instanceof AgentChildTaskDeferredError) throw error;
            const message = toSafeGenerationErrorMessage(error, "生成任务失败");
            if (taskId) await patchTask(run.id, task.id, { taskIds: [taskId], childTasks: [{ id: taskId, status: "failed", attempt: child?.attempt || attempt, copyIndex: index + 1, error: message }] }, "task.child.failed", executionId);
            throw error;
        }
    });
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    const completed = outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : [])).sort((left, right) => left.index - right.index);
    const results = completed.map((outcome) => outcome.result);
    return {
        result: results.length === 1 ? results[0] : { results },
        sourceTaskIds: Array.from(new Set([...(task.taskIds || []), ...completed.map((outcome) => outcome.taskId)])),
        assetIds: Array.from(new Set([...(task.assetIds || []), ...completed.flatMap((outcome) => outcome.assetIds)])),
    };
}

async function mapWithConcurrency<R>(count: number, concurrency: number, worker: (index: number) => Promise<R>): Promise<Array<PromiseSettledResult<R> & { index: number }>> {
    const results: Array<PromiseSettledResult<R> & { index: number }> = [];
    let cursor = 0;
    await Promise.all(
        Array.from({ length: Math.min(concurrency, count) }, async () => {
            while (cursor < count) {
                const index = cursor++;
                try {
                    results.push({ index, status: "fulfilled", value: await worker(index) });
                } catch (reason) {
                    results.push({ index, status: "rejected", reason });
                }
            }
        }),
    );
    return results;
}

function normalizeChildTasks(task: AgentRunTask): AgentRunChildTask[] {
    if (task.childTasks?.length) return task.childTasks;
    const ids = task.taskIds?.length ? task.taskIds : task.taskId ? [task.taskId] : [];
    return ids.map((id) => ({ id, status: "pending", attempt: Math.max(1, task.attempts) }));
}

export function linkAgentChildTask(run: AgentRun, task: AgentRunTask, taskId: string, attempt: number) {
    return linkStoredGenerationTask(task.type, taskId, {
        conversationId: run.conversationId,
        runId: run.id,
        surface: run.surface,
        projectId: run.projectId,
        parentTaskId: run.id,
        attemptNo: attempt,
    });
}

const CANVAS_TEXT_REWRITE_INTENT = /改写|重写|扩写|缩写|续写|仿写|润色|翻译|译成|译为|精简|简化|优化|改得|改成更|写得更|变得更|更(?:活泼|正式|简洁|生动|口语|专业|有趣|幽默|温柔|有力|吸引)|风格|语气|口吻|版本|总结|概括|提炼|生成|创作|起草|拟一|想一|编一|列出|扩展|丰富/u;

export function directCanvasTextContent(task: AgentRunTask) {
    if (task.type !== "text") return null;
    // 截掉执行器追加的内部上下文段（标记后面可能还有修饰语，如「基于画布已有节点进行局部修改：」）。
    const prompt = task.prompt.split(/\n\n(?:严格输出要求|基于画布已有节点|请保持与以下已完成产物一致|统一创作约束|执行以下已选 Skill 约束|使用本轮画布引用|使用已引用创作资产|以下为内部执行上下文)[^：\n]{0,24}：/u)[0]?.trim() || "";
    // 改写 / 扩写 / 润色 / 翻译 / 续写等是「让模型写」，不是「把内容设成某句话」，交给文本模型。
    // 引号里的是用户要放进节点的原话（可能恰好含「版本」「生成」），不参与意图判断。
    if (CANVAS_TEXT_REWRITE_INTENT.test(prompt.replace(/[“"「『'`][^”"」』'`]{0,500}[”"」』'`]/gu, ""))) return null;
    if (!/(?:文字|文本|内容|文案|标题).{0,16}(?:节点|卡片|便签)|(?:节点|卡片|便签).{0,16}(?:文字|文本|内容|文案|标题)|画布/u.test(prompt)) return null;
    const quoted = prompt.match(/(?:内容|文字|文本|文案|标题)[^“"「『'`]{0,18}(?:写(?:着|成)?|写为|为|是|设置为|设为|改为|改成|填(?:写)?为)[:：\s]*[“"「『'`]([^”"」』'`]{1,500})[”"」』'`]/u);
    if (quoted?.[1]?.trim()) return quoted[1].trim();
    const displayed = prompt.match(/(?:写着|写有|显示|展示)[:：\s]*[“"「『'`]([^”"」』'`]{1,500})[”"」』'`]/u);
    if (displayed?.[1]?.trim()) return displayed[1].trim();
    const plain = prompt.match(/(?:内容|文字|文本|文案|标题)[^，。；;\n]{0,18}(?:写(?:成)?|写为|为|是|设置为|设为|改为|改成|填(?:写)?为)[:：\s]*([^，。；;\n]{1,160})/u);
    return plain?.[1]?.trim() || null;
}

export async function pollTask(origin: string, path: string, taskId: string, cookie: string, runId: string, type: AgentRunTask["type"], executionId: string, recoverNeedsReview = false) {
    void type;
    if (!(await canContinue(runId, executionId))) throw new Error("Agent Run 已暂停、取消或已由新执行器接管");
    let response: Response;
    try {
        response = await fetchInternalApi(`${origin}${path}/${encodeURIComponent(taskId)}`, {
            ...(recoverNeedsReview ? { method: "POST", headers: runtimeRequestHeaders(cookie, { "Content-Type": "application/json" }), body: JSON.stringify({ action: "recover" }) } : { headers: runtimeRequestHeaders(cookie) }),
            cache: "no-store",
        });
    } catch (error) {
        throw new AgentChildTaskDeferredError(error instanceof Error ? error.message : "生成任务查询暂时不可用");
    }
    if (!response.ok) {
        if ([408, 425, 429].includes(response.status) || response.status >= 500) throw new AgentChildTaskDeferredError("生成任务查询暂时不可用");
        throw new AgentChildTaskTerminalError((await response.text()) || "生成任务查询失败");
    }
    let payload: { task?: { status?: string; result?: unknown; error?: string; needsReview?: boolean } };
    try {
        payload = (await response.json()) as typeof payload;
    } catch {
        throw new AgentChildTaskDeferredError("生成任务状态暂时无法解析");
    }
    if (payload.task?.needsReview) throw new AgentChildTaskDeferredError("上游创建状态待确认", true);
    const terminal = agentChildTaskTerminal(payload.task?.status);
    if (terminal === "success") return payload.task?.result;
    if (terminal === "error") throw new AgentChildTaskTerminalError(payload.task?.error || "生成任务失败");
    if (terminal === "cancelled") throw new AgentChildTaskTerminalError(payload.task?.error || "生成任务已取消");
    throw new AgentChildTaskDeferredError("生成任务仍在处理中");
}

export async function patchTask(runId: string, taskId: string, patch: Partial<AgentRunTask>, eventType: string, executionId: string) {
    return updateAgentRunTaskById(runId, taskId, patch, eventType, executionId);
}

function runtimeRequestHeaders(cookie: string, initial?: HeadersInit) {
    const headers = new Headers(initial);
    const workerHeaders = maintenanceWorkerContextHeaders(cookie);
    if (workerHeaders) Object.entries(workerHeaders).forEach(([key, value]) => headers.set(key, value));
    else if (cookie) headers.set("cookie", cookie);
    return headers;
}
