import type { AuthSettings } from "@/lib/auth/store";
import type { PlannerPreviousReview } from "./agent-run-review-correction";
import type { CreativeAsset, CreativeConversationContext, CreativeSurface } from "@/lib/creative-runtime-contract";
import { creativeAssetReferenceAliases, orderCreativeAssetsByIds } from "@/lib/creative-asset-references";
import { resolveSiteTitle } from "@/lib/site-brand";
import type { AgentRun, AgentRunPlannerContextSummary, AgentRunTask } from "@/lib/server/agent-run-store";
import type { AgentPlan } from "@/lib/server/agent-run-validation";
import { resolveAgentPlanningProfile } from "@/lib/server/agent-run-planning-profile";
import { canvasSnapshotPlannerView, selectedCanvasNodeIds } from "./agent-run-canvas-snapshot";
import { canvasPlannerContext } from "./agent-canvas-tools";
import { buildAgentPromptSources } from "./agent-prompt-sources";
import { resolveDramaPlannerSnapshot } from "./agent-context-resolver";
import { contextSummaryOmittedCount, trimContextSummary } from "./creative-context-summary";

export function availableAgentSkills(settings: AuthSettings, surface: CreativeSurface) {
    const workspaces = surface === "canvas" ? new Set(["canvas"]) : surface === "drama" ? new Set(["drama"]) : new Set(["image", "video", "drama"]);
    return settings.agentSkills.filter((skill) => skill.enabled && (skill.workspaces || ["image"]).some((workspace) => workspaces.has(workspace)));
}

export function selectAgentSkills(settings: AuthSettings, surface: CreativeSurface, requestedSkillIds: string[] = []) {
    const available = new Map(availableAgentSkills(settings, surface).map((skill) => [skill.id, skill]));
    return Array.from(new Set(requestedSkillIds.map((id) => id.trim()).filter(Boolean))).flatMap((id) => (available.has(id) ? [available.get(id)!] : []));
}

/**
 * Requested Skill ids that this entry cannot run. Silently dropping them made the user's chosen Skill (e.g. 图片动效 from
 * the home page) vanish and produce an unrelated static image, so the run route rejects them with a clear message instead.
 */
export function unavailableRequestedAgentSkills(settings: AuthSettings, surface: CreativeSurface, requestedSkillIds: string[] = []) {
    if (!requestedSkillIds.some((id) => id.trim())) return [];
    const available = new Set(availableAgentSkills(settings, surface).map((skill) => skill.id));
    return Array.from(new Set(requestedSkillIds.map((id) => id.trim()).filter(Boolean)))
        .filter((id) => !available.has(id))
        .map((id) => {
            const skill = (settings.agentSkills || []).find((item) => item.id === id);
            return { id, name: skill?.name || id, reason: !skill ? ("missing" as const) : !skill.enabled ? ("disabled" as const) : ("surface" as const) };
        });
}

export function unavailableAgentSkillMessage(surface: CreativeSurface, skills: ReturnType<typeof unavailableRequestedAgentSkills>) {
    const entry = surface === "canvas" ? "画布" : surface === "drama" ? "短剧项目" : "当前入口";
    const names = skills.map((skill) => `「${skill.name}」`).join("、");
    if (skills.every((skill) => skill.reason === "missing")) return `所选 Skill ${names} 不存在或已被删除，请重新选择`;
    if (skills.every((skill) => skill.reason === "disabled")) return `所选 Skill ${names} 已被停用，请重新选择`;
    return `所选 Skill ${names} 暂不支持在${entry}中使用，请换一个 Skill 或去对应入口使用`;
}

export function plannerAgentSkills(settings: AuthSettings, run: Pick<AgentRun, "surface" | "selectedSkillIds">) {
    return selectAgentSkills(settings, run.surface, run.selectedSkillIds || []);
}

/**
 * 规划提示词的按需裁剪：给出 scope 时只保留与本轮请求相关的规则（没有附图就不讲看图规则、没有引用素材就不讲
 * 引用规则、不涉及配音就不讲 TTS 字段、原生工具调用时不附 JSON 兜底示例）。不给 scope = 完整提示词（旧行为）。
 */
export type AgentPlannerPromptScope = {
    /** 渠道支持原生工具调用（多轮规划）：不附带 JSON 兜底示例。 */
    nativeTools?: boolean;
    /** 用户本轮已指定生成模型：规划仍要做（拆任务、写提示词），但模型选择必须尊重用户指定。 */
    requestedModels?: boolean;
    visualInputs?: boolean;
    referencedAssets?: boolean;
    audio?: boolean;
    generationPreferences?: boolean;
    videoReferenceMode?: boolean;
};

export function agentPlannerSystemPrompt(
    surface: CreativeSurface,
    fallbackExample: string,
    siteTitle: string,
    skills: Array<Pick<AuthSettings["agentSkills"][number], "id" | "name" | "instructions">> = [],
    scope?: AgentPlannerPromptScope,
    /** 用户本轮指定的生成模型 id；非画布入口也按它补规则（scope 只裁剪画布入口）。 */
    requestedModelIds: string[] = [],
) {
    // 只增不改：现有 include() 仍只看 scope；用户指定生成模型时单独补一条规则，不裁剪其他规则。
    const requestedModelsRule = (scope?.requestedModels ?? requestedModelIds.length > 0)
        ? `用户本轮已指定生成模型（references.requestedModelIds）：你仍然负责理解需求、拆分任务和写提示词，但模型选择必须尊重用户指定——能力匹配的任务一律用 requestedModelIds 里的模型 id，不得改选其他模型，也不得因此少规划或多规划任务。只有 requestedModelIds 里确实没有该能力（如要配旁白但用户只选了图片模型）时，才从 availableModels 里补一个能力匹配的模型。`
        : "";
    const brand = resolveSiteTitle(siteTitle);
    const identity =
        surface === "canvas"
            ? `你是 ${brand} 画布创作 Agent，也能进行普通对话。`
            : surface === "drama"
              ? `你是 ${brand} 短剧项目创作 Agent，负责围绕当前项目规划文本、图片、视频和音频产物，也能进行普通对话。`
              : `你是 ${brand} 统一创作 Agent，负责通过一个对话入口规划并生成文本、图片、视频和音频产物，也能进行普通对话。`;
    const surfaceRules =
        surface === "canvas"
            ? "明确要求创建、修改、删除、移动、连接、编组画布节点，对图片做抠图/放大/局部重绘等画布图像处理，或生成媒体产物时为 generation。画布节点一律用短 ID 指代（canvasSnapshot.nodes[].ref，如 n3），用户正文中的 @图片N 对应节点的 label。用户要求修改已有画布产物时 targetNodeId 填该节点短 ID。选中文本/提示词节点并要求修改、优化或改写时，只规划一个 type=text 的原位编辑任务，targetNodeId 必须是该文本节点；除非用户同时明确要求生成媒体，否则禁止规划图片、视频或音频任务。canvasSnapshot.selectedNodeRefs 是用户本轮明确选中并展示在输入框中的附件（选中即上下文）：非空时，当前编辑任务必须优先且只能从这些节点选择 targetNodeId，禁止被 conversationContext 的上一张、旧主体或其他未选中画布节点覆盖；只有本轮没有选中节点时，才允许结合会话记忆选择旧节点。不需要调用生成模型的画布结构操作（新建空白/文本节点、改名、改文本、移动、连线、编组、删除、读取节点、画布图像工具）写进 canvasActions，不要写进 deliverables：delete_nodes 必须在 confirmNodeTitles 里逐个写出节点在画布上显示的名称，服务端会请用户二次确认后才删除；用户要求整理、排版、对齐、排整齐画布时用 arrange_nodes（nodeIds 为空=整理全部节点；layout：有连线的工作流用 flow，素材图集用 grid，明确要求一行/一列时用 row/column），服务端会按节点尺寸和连线算坐标，不要逐个 move_nodes 自己算坐标；arrange_nodes 只整理画布上已有的节点，本轮 deliverables 的产物服务端会自动整齐排版，不要为它们写 arrange_nodes；move_nodes/create_node 的 position 参考节点 x/y/width/height 摆放，避免与已有节点重叠；同一批 create_node 新建的节点可在后续操作中写作 new-<该操作在 canvasActions 中的下标>。canvasSnapshot.budget.omittedNodes>0 表示还有节点因上下文预算未列出；有选区时未选中的节点带 outline=true，只列短 ID、类型、标题和位置（不带文本内容）。需要这些节点的内容时：能调用只读工具时先用 read_canvas / read_nodes / view_images 观察后再出计划；不能调用工具时在 canvasActions 写 read_nodes，服务端会把原文回给你再规划。用户在正文里点名它们（如「第二张图」「n2」）做画布操作时照常按短 ID 写进 canvasActions。"
            : "明确要求生成或修改文本、图片、视频、音频产物时为 generation。禁止创建、更新、删除或连接任何 Canvas 节点，targetNodeId 必须省略。";
    const projectRule =
        surface === "drama"
            ? "projectSnapshot 是本次短剧生产的权威上下文：必须遵循其中 currentStage、project.ratio、project.style、episode、shots、characters、scenes、props、clues 和 currentTurnReferences。所有生成任务必须服务于当前项目与当前集，沿用项目画幅、视觉设定、角色/场景/道具基准和镜头连续性；不得把短剧入口当成脱离项目的通用图片或视频工作台。短剧项目中的角色、场景、多镜头和依赖生产默认是 complex。"
            : surface === "canvas"
              ? "Canvas 的品牌系列、多物料和依赖生产默认是 complex。"
              : "多物料、系列内容和依赖生产默认是 complex。";
    const handoffRule =
        surface === "chat"
            ? "只有用户原文明确要求创建、建立或整理成画布/短剧项目时才填写 projectHandoff；生成短视频、短片、图片或系列媒体不等于创建项目，必须省略 projectHandoff。只做明确项目交接且无需新产物时允许 deliverables=[]。projectHandoff.assetIds 只能引用 referencedAssets，当前 Run 新生成的资产会由服务端自动合并。"
            : "当前入口不得填写 projectHandoff。";
    const skillRule = skills.length
        ? `本轮用户选择了以下 Skill，它们是你的规划工作流，只用于指导你如何理解需求、拆分任务和写各任务提示词；Skill 原文不得复制进任何 deliverable.prompt：\n${skills.map((skill) => `【${skill.name}（${skill.id}）】\n${skill.instructions.trim()}`).join("\n\n")}\n\n`
        : "";
    const visualRule = "visualInputs 非空时，本条消息按顺序附带了这些图片（第 index 张即对应 label 的素材），规划前先看图理解主体、构图和风格，再决定如何拆分任务与写提示词；不要在 reply 里描述内部字段。";
    const sourcePromptRule =
        "用户原话引用：promptSources 列出了本轮原话（id=current）和近期用户消息（id=history-N）。每个 deliverable 必须用 sourcePromptId 引用其中一条，服务端会用该原话回填任务；引用缺失或不存在的 id 会被拒绝。promptStrategy 二选一：原话已经是可直接执行的完整生成描述（尤其是用户给出的长提示词、或对已有图片的修改指令）用 keep，服务端原样使用原话，prompt 可为空字符串，禁止扩写或改写；需要拆分成多个子任务、补全主体或改写时用 optimize，prompt 只写本任务自身的画面/内容描述，不要写给模型的元指令、内部字段、Skill 原文或「统一创作约束」块。";
    const audioRule = "配音（type=audio）必须在 script 中给出要朗读的台词原文，TTS 只读 script；语气、情绪、语速写在 voiceStyle，不会被朗读。";
    const include = (flag: boolean | undefined) => !scope || flag === true;
    return [
        skillRule,
        identity,
        sourcePromptRule,
        include(scope?.audio) ? audioRule : "",
        include(scope?.visualInputs) ? visualRule : "",
        `先结合 conversationContext 的长期摘要和近期消息理解用户的自然语言、指代和连续创作关系，再判断 intent：问候、闲聊、能力咨询、使用说明和知识问答为 conversation；${surfaceRules}conversation 必须 deliverables=[]、decisions=[]，直接在 reply 回答。回答能力咨询时用 3–5 句自然语言概括能做什么，不要罗列编号清单，也不要复述自我介绍模板。任何情况下都不得复述 canvasSnapshot、projectSnapshot、conversationContext、referencedAssets 里的内部字段名、像素尺寸、版本号或其他元数据；需要提到素材时用「你选中的这张图」「上一轮那张」这类自然指代。`,
        include(scope?.generationPreferences) ? `generationPreferences.mode 非空时代表用户本轮明确选择的产物类型，必须按该类型执行 generation，deliverables 只能使用该媒体类型；generationPreferences 中该类型的尺寸、画质、时长、音色和格式是用户本轮明确参数，不得改选。` : "",
        include(scope?.videoReferenceMode) ? `视频 generationPreferences.referenceMode、firstFrameAssetId 和 lastFrameAssetId 是用户显式指定的首尾帧角色，必须规划视频任务且不得猜测、交换、删除或改成普通参考图；服务端会强制注入对应资产。` : "",
        `generation 必须先形成 foundation：brief 说明目标、受众、使用场景、核心信息、约束和参考素材策略；direction 给出一个明确推荐的风格、构图/镜头、色彩、光线、视觉关键词和避免事项。${projectRule}${handoffRule}requestedSkillIds 非空时必须使用且只使用这些技能；requestedSkillIds 为空时 skillIds 必须为空，不得自动选择任何普通 Skill。没有 Skill 时仍需执行提示词优化、视觉方向、模型选择和参数规划。`,
        include(scope?.referencedAssets) ? `referenceContext.source=current-turn-explicit 表示 referencedAssets 是本轮用户明确附件，必须优先且排他；其中 alias 是用户正文中的通用引用名，必须严格按 alias 对应的真实 id 理解“@图片1 做什么、@图片2 做什么”等逐素材指令，不得按标题、数组偶然顺序或文本相似度猜测。source=conversation-memory-candidates 表示它们只是同会话最近成功媒体候选，只有自然语义明确延续、修改、变体或保持上一轮主体/场景时，才把确需使用的资产 ID 写入 deliverable.assetIds，新主题、独立创作或无法确认时不得引用。` : "",
        requestedModelsRule,
        `随后规划整套 deliverables 和依赖顺序，并主动从 availableModels 中为每个产物选择能力匹配的逻辑模型，决定画幅、质量、数量、时长、音色或格式。只能引用 referencedAssets 中存在的资产 ID；需要使用一个或多个资产时，将它们写入对应 deliverable.assetIds。每个 optimize 任务的 prompt 必须执行同一 foundation，保持主体、信息、色彩和视觉语言一致。不要盲目照抄默认值，默认值只在没有更明确判断时作为兜底。reply 用自然中文概括推荐方向；decisions 用 2–6 项说明“选择了什么、为什么”；每个 deliverable 必须填写 model。`,
        scope?.nativeTools ? "计划只通过调用 create_agent_plan 工具提交，参数严格按工具定义填写；参数 JSON 的第一个字段写 reply（给用户的回复会边生成边显示给用户），然后再写 decisions、foundation、deliverables 等其他字段。" : `优先调用 create_agent_plan；若渠道不支持工具调用，必须直接返回与函数参数完全一致的单个 JSON 对象，不要 Markdown 或额外文本，严格仿照这个完整结构：${fallbackExample}。`,
        `不得暴露隐藏思维链，只输出可验证的决策摘要。`,
    ].join("");
}

export function agentPlannerInput(
    run: AgentRun,
    conversationContext: CreativeConversationContext,
    referencedAssets: CreativeAsset[],
    referenceSource: "current-turn-explicit" | "conversation-memory-candidates" | "none",
    availableSkills: AuthSettings["agentSkills"],
    availableModels: Array<{ id: string; name: string; capability: string }>,
    settings: AuthSettings,
) {
    return buildAgentPlannerInput(run, conversationContext, referencedAssets, referenceSource, availableSkills, availableModels, settings).input;
}

export function buildAgentPlannerInput(
    run: AgentRun,
    conversationContext: CreativeConversationContext,
    referencedAssets: CreativeAsset[],
    referenceSource: "current-turn-explicit" | "conversation-memory-candidates" | "none",
    availableSkills: AuthSettings["agentSkills"],
    availableModels: Array<{ id: string; name: string; capability: string }>,
    settings: AuthSettings,
    /** 同会话上一轮复盘仍未解决的问题（执行阶段自纠偏的「下一轮回织」）；没有时不写入规划输入。 */
    previousReview?: PlannerPreviousReview,
): { input: Record<string, unknown>; summary: AgentRunPlannerContextSummary } {
    const selectedNodeIds = run.surface === "canvas" ? selectedCanvasNodeIds(run.snapshot) : [];
    const prioritizedModels = prioritizeAgentPlannerModels(availableModels, run, settings);
    const orderedAssets = orderCreativeAssetsByIds(referencedAssets, run.referencedAssetIds || []);
    const referenceAliases = referenceSource === "current-turn-explicit" ? creativeAssetReferenceAliases(orderedAssets, run.referencedAssetIds || []) : new Map<string, string>();
    const canvasView = run.surface === "canvas" ? canvasPlannerContext(run.snapshot) : undefined;
    // 存量会话的摘要可能是截断规则上线前写入的长文本：进规划前再按同一规则截一次（幂等）。
    const contextSummary = trimContextSummary(conversationContext.summary || "");
    const summaryMessageCount = contextSummaryOmittedCount(contextSummary);
    const payload = {
        requirement: run.prompt,
        promptSources: buildAgentPromptSources(run.prompt, conversationContext),
        conversationContext: {
            summary: contextSummary,
            recentMessages: conversationContext.recentMessages.map((item) => ({ role: item.role, content: item.content, sequence: item.sequence })),
        },
        surface: run.surface,
        ...(run.projectId ? { projectId: run.projectId } : {}),
        ...(canvasView ? { canvasSnapshot: canvasView } : run.surface === "drama" ? { projectSnapshot: compactProjectSnapshot(run.snapshot) } : {}),
        ...(selectedNodeIds.length ? { currentTurnSelection: { selectedNodeRefs: canvasView?.selectedNodeRefs || [], rule: "这些节点是本轮明确附件；编辑任务不得改用历史节点" } } : {}),
        ...(previousReview ? { previousReview } : {}),
        referenceContext: { source: referenceSource },
        referencedAssets: orderedAssets.map((asset) => plannerAssetSummary(asset, referenceAliases.get(asset.id))),
        requestedSkillIds: run.selectedSkillIds || [],
        ...(run.generationPreferences ? { generationPreferences: run.generationPreferences } : {}),
        availableSkills: availableSkills.map(plannerSkillSummary),
        availableModels: prioritizedModels,
        defaultModels: settings.defaultModels,
        generationDefaults: settings.generationDefaults,
    };
    const kept = plannerContextIds(payload);
    return {
        input: payload,
        summary: {
            serializedChars: serializedLength(payload),
            kept,
            omitted: { modelIds: [], skillIds: [], assetIds: [], recentMessageSequences: [], ...(summaryMessageCount ? { summaryMessageCount } : {}) },
        },
    };
}

export function prioritizeAgentPlannerModels<T extends { id: string; capability: string }>(models: T[], run: Pick<AgentRun, "requestedModelIds" | "surface" | "prompt" | "snapshot" | "generationPreferences">, settings: AuthSettings) {
    const profile = resolveAgentPlanningProfile(run);
    const requestedOrder = new Map((run.requestedModelIds || []).map((id, index) => [id, index]));
    const defaultOrder = new Map(defaultPlannerModelIds(settings, profile.capabilities).map((id, index) => [id, index]));
    return models
        .map((model, index) => ({ model, index }))
        .sort((left, right) => modelPriority(left.model.id, requestedOrder, defaultOrder) - modelPriority(right.model.id, requestedOrder, defaultOrder) || left.index - right.index)
        .map(({ model }) => model);
}

function plannerSkillSummary(skill: AuthSettings["agentSkills"][number]) {
    return {
        id: skill.id,
        name: skill.name,
        plannerSummary: skill.plannerSummary || skill.description || skill.instructions,
        workspaces: skill.workspaces || ["image"],
    };
}

export function compactCanvasSnapshot(snapshot: unknown) {
    return canvasSnapshotPlannerView(snapshot);
}

function compactProjectSnapshot(snapshot: unknown) {
    return resolveDramaPlannerSnapshot(snapshot);
}

function defaultPlannerModelIds(settings: AuthSettings, capabilities: Set<string>) {
    return [
        ["text", settings.defaultModels.textModel],
        ["image", settings.defaultModels.imageModel],
        ["video", settings.defaultModels.videoModel],
        ["audio", settings.defaultModels.audioModel],
    ].flatMap(([capability, id]) => (capabilities.has(capability) && id ? [id] : []));
}

function modelPriority(id: string, requested: Map<string, number>, defaults: Map<string, number>) {
    if (requested.has(id)) return requested.get(id)!;
    if (defaults.has(id)) return requested.size + defaults.get(id)!;
    return requested.size + defaults.size;
}

function plannerContextIds(input: Record<string, unknown>) {
    return {
        modelIds: records(input.availableModels)
            .map((item) => text(item.id))
            .filter(Boolean),
        skillIds: records(input.availableSkills)
            .map((item) => text(item.id))
            .filter(Boolean),
        assetIds: records(input.referencedAssets)
            .map((item) => text(item.id))
            .filter(Boolean),
        recentMessageSequences: records(record(input.conversationContext).recentMessages)
            .map((item) => Number(item.sequence))
            .filter((value) => Number.isFinite(value)),
    };
}

function serializedLength(value: unknown) {
    return JSON.stringify(value).length;
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function records(value: unknown): Array<Record<string, unknown>> {
    return Array.isArray(value) ? value.map(record) : [];
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

export { selectedCanvasNodeIds } from "./agent-run-canvas-snapshot";

export function taskPlanSummary(task: AgentRunTask) {
    return { id: task.id, title: task.title, type: task.type, model: task.model, dependencies: task.dependencies, referenceAssetIds: task.references?.map((item) => item.assetId).filter(Boolean) || [] };
}

export function conversationFallbackReply(surface: CreativeSurface) {
    if (surface === "canvas") return "在的，你可以直接告诉我想了解什么，或让我操作当前画布。";
    if (surface === "drama") return "在的，你可以直接询问当前项目，也可以让我继续创作角色、场景、分镜或媒体产物。";
    return "在的，你可以直接告诉我想了解什么，或描述你想创作的内容。";
}

export function resolveTaskReference(requestedIds: string[] | undefined, assets: Map<string, CreativeAsset>, taskType: AgentRunTask["type"]) {
    return resolveTaskReferences(requestedIds, assets, taskType)[0];
}

export function resolveTaskReferences(requestedIds: string[] | undefined, assets: Map<string, CreativeAsset>, taskType: AgentRunTask["type"]) {
    const requested = Array.from(new Set((requestedIds || []).map((id) => id.trim()).filter(Boolean)))
        .map((id) => assets.get(id))
        .filter((asset): asset is CreativeAsset => Boolean(asset));
    return requested.filter((asset) => {
        if (taskType === "image") return asset.type === "image" && Boolean(assetAccessUrl(asset));
        if (taskType === "video") return asset.type !== "text" && Boolean(assetAccessUrl(asset));
        if (taskType === "audio") return asset.type === "audio" || asset.type === "text";
        return true;
    });
}

export function assetAccessUrl(asset?: CreativeAsset) {
    if (!asset) return undefined;
    return [asset.remoteUrl, asset.serverUrl].find((value) => typeof value === "string" && value.trim() && !value.startsWith("data:"))?.trim();
}

export function creativeAssetContext(asset: CreativeAsset, alias?: string) {
    const content = asset.textContent?.trim();
    const url = assetAccessUrl(asset);
    return [alias ? `引用别名：@${alias}` : "", `资产 ID：${asset.id}`, `类型：${asset.type}`, `标题：${asset.title}`, content ? `文本：${content}` : "", url ? `媒体地址：${url}` : ""].filter(Boolean).join("；");
}

export function agentPlanReply(plan: AgentPlan, tasks: AgentRunTask[], surface: CreativeSurface) {
    const hasReferences = tasks.some((task) => task.targetNodeId || task.references?.length);
    if (surface === "canvas" && tasks.length === 1 && tasks[0]?.type === "text" && tasks[0].targetNodeId) return "已收到，我会直接修改当前提示词节点，不会自动生成图片。";
    /* 规划模型写了回复（打算怎么做、为什么）就用它；模板只做兜底——以前一律换成模板，对话里看不到 Agent 的思路 */
    const modelReply = plan.reply?.trim();
    if (modelReply && Array.from(modelReply).length >= 4) return Array.from(modelReply).slice(0, 600).join("");
    if (surface === "canvas") return hasReferences ? "已收到，我会基于当前参考素材完成这次画布创作。" : "已收到，我会按你的要求完成这次画布创作。";
    if (surface === "drama") return hasReferences ? "已收到，我会基于当前项目素材继续创作。" : "已收到，我会按你的要求继续完成项目创作。";
    return hasReferences ? "已收到，我会基于当前参考素材完成这次创作。" : "已收到，我会按你的要求完成这次创作。";
}

function plannerAssetSummary(asset: CreativeAsset, alias?: string) {
    return {
        id: asset.id,
        ...(alias ? { alias: `@${alias}` } : {}),
        type: asset.type,
        title: asset.title,
        ...(asset.textContent ? { textContent: asset.textContent } : {}),
        ...(assetAccessUrl(asset) ? { url: assetAccessUrl(asset) } : {}),
        ...(asset.mimeType ? { mimeType: asset.mimeType } : {}),
    };
}
