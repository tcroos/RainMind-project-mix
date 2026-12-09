/**
 * create_agent_plan v2 schema（工具 v2）。
 *
 * - 每个字段都带 description，规划模型不必猜字段含义。
 * - 满足 OpenAI Structured Outputs strict 约束：所有 object 都 additionalProperties=false，且 properties 全部列入
 *   required；可选字段用 `["<type>", "null"]` 表达，服务端在校验前把 null 归一成「未填写」。
 * - 服务端用同一份 schema 做结构校验（validateAgentPlanSchema），产出带路径的结构化错误，修复轮把这些错误原样
 *   回给模型（formatAgentPlanIssues），而不是一句「计划无效」。
 */

type JsonSchema = Record<string, unknown>;

const str = (description: string): JsonSchema => ({ type: "string", description });
const optStr = (description: string): JsonSchema => ({ type: ["string", "null"], description });
const optNum = (description: string): JsonSchema => ({ type: ["number", "null"], description });
const optInt = (description: string): JsonSchema => ({ type: ["integer", "null"], description });
const optBool = (description: string): JsonSchema => ({ type: ["boolean", "null"], description });
const strArray = (description: string, itemDescription = "字符串项"): JsonSchema => ({ type: "array", description, items: str(itemDescription) });
const optStrArray = (description: string, itemDescription = "字符串项"): JsonSchema => ({ type: ["array", "null"], description, items: str(itemDescription) });
const optEnum = (values: string[], description: string): JsonSchema => ({ type: ["string", "null"], enum: [...values, null], description });

function strictObject(description: string, properties: Record<string, JsonSchema>, nullable = false): JsonSchema {
    return { type: nullable ? ["object", "null"] : "object", description, properties, required: Object.keys(properties), additionalProperties: false };
}

export const AGENT_CANVAS_ACTIONS = ["read_nodes", "create_node", "update_node", "delete_nodes", "move_nodes", "connect_nodes", "group_nodes", "arrange_nodes", "image_tool"] as const;
export type AgentCanvasActionName = (typeof AGENT_CANVAS_ACTIONS)[number];
export const AGENT_IMAGE_TOOLS = ["mask_edit", "remove_background", "upscale", "multi_angle", "split_layers", "reverse_prompt"] as const;
export type AgentImageToolName = (typeof AGENT_IMAGE_TOOLS)[number];
export const AGENT_CANVAS_NODE_TYPES = ["text", "image", "video", "audio"] as const;

export const AGENT_PLAN_SCHEMA_VERSION = "vozeb.agent.plan.v2" as const;

const deliverableSchema = strictObject("一个需要调用生成模型产出的媒体/文本任务。画布结构操作（新建空节点、改名、移动、连线、编组、删除、抠图等）不要写在这里，写进 canvasActions。", {
    id: optStr("任务 ID，在本计划内唯一，用于 dependencies 引用；不填时服务端按顺序生成 task-0、task-1…"),
    title: str("任务标题，简短中文，会作为画布结果节点名"),
    sourcePromptId: str("这个任务所依据的用户原话引用键，只能取 promptSources 里的 id（本轮为 current，历史为 history-N）。服务端会用该原话回填任务，缺失或不存在会被拒绝"),
    promptStrategy: { type: "string", enum: ["keep", "optimize"], description: "keep=用户原话已经是可直接执行的完整描述，服务端原样使用原话作为生成提示词，prompt 可为空字符串；optimize=原话需要拆分、补全或改写，服务端使用 prompt 字段" },
    targetNodeId: optStr("要修改的已有画布节点短 ID（如 n3，见 canvasSnapshot.nodes[].ref）；新建产物时为 null"),
    type: { type: "string", enum: ["text", "image", "video", "audio"], description: "产物类型" },
    model: str("availableModels 中能力匹配的逻辑模型 id"),
    prompt: str("promptStrategy=optimize 时为只描述本任务的生成提示词（主体、动作、构图、风格、光线等），不要写给模型的元指令、内部路径、Skill 原文或「统一约束」块；keep 时可为空字符串"),
    script: optStr("仅 type=audio：需要被朗读的台词/旁白原文，TTS 只会读这段文字；其他类型为 null"),
    voiceStyle: optStr("仅 type=audio：声音风格说明（语气、情绪、语速），不会被朗读；其他类型为 null"),
    count: optInt("生成张数/条数，正整数；不确定填 null 使用默认"),
    ratio: optStr("画幅，如 1:1、16:9、9:16；不确定填 null"),
    quality: optStr("画质；不确定填 null"),
    seconds: optNum("仅视频：时长（秒，正数）；其他为 null"),
    voice: optStr("仅音频：音色 id；不确定填 null"),
    format: optStr("仅音频：输出格式，如 mp3；不确定填 null"),
    generateAudio: optBool("仅视频：是否同时生成声音；不确定填 null"),
    watermark: optBool("仅视频：是否带水印；不确定填 null"),
    speed: optNum("仅音频：语速倍率（>0）；不确定填 null"),
    dependencies: optStrArray("本任务依赖的前序任务 id（会把前序产物作为参考）；无依赖填 null 或 []", "前序任务 id"),
    assetIds: optStrArray("要作为参考的 referencedAssets 资产 id；无填 null 或 []", "资产 id"),
    referenceNodeIds: optStrArray("仅画布：作为参考图的已有图片节点短 ID（如角色设定图、场景图；视频任务第一个会作为首帧）；无填 null", "图片节点短 ID，如 n4"),
});

const VIDEO_WORKFLOW_STAGE_VALUES = ["direction", "story", "characters", "scenes", "storyboard", "frames", "video", "wrapup"];
const videoWorkflowShotSchema = strictObject("一个镜头", {
    title: str("镜头标题"),
    content: str("画面内容"),
    shotSize: optStr("景别"),
    camera: optStr("运镜"),
    seconds: { type: "number", description: "时长（秒）" },
    dialogue: optStr("台词或旁白"),
});
const videoWorkflowSchema = strictObject(
    "仅在走「视频引导创作」内置工作流时填写，记录本轮阶段与累积状态；其他情况为 null",
    {
        stage: { type: "string", enum: VIDEO_WORKFLOW_STAGE_VALUES, description: "本轮产出产物（或完成提问）的阶段" },
        nextStage: optEnum(VIDEO_WORKFLOW_STAGE_VALUES, "下一步要进入的阶段；流程结束为 null"),
        completedStages: strArray("到目前为止已完成的阶段", "阶段"),
        skippedStages: strArray("因需求已回答而跳过的阶段", "阶段"),
        autopilot: { type: "boolean", description: "用户是否说了「剩下的你定」（之后不再提问）" },
        brief: optStr("累积的创作简报：类型、时长、画幅、梗概、风格、角色与场景设定"),
        shots: { type: ["array", "null"], description: "当前分镜（分镜表阶段之后填写）；没有为 null", items: videoWorkflowShotSchema },
    },
    true,
);

const canvasActionSchema = strictObject("一个画布结构操作。多个操作按数组顺序批量执行（apply_ops），任何一个参数非法则整批拒绝并返回错误。", {
    action: {
        type: "string",
        enum: [...AGENT_CANVAS_ACTIONS],
        description:
            "read_nodes=读取节点完整内容后在回复里说明；create_node=新建文本/空白节点；update_node=修改节点标题或文本内容；delete_nodes=删除节点（服务端强制用户二次确认；删除后用户可用「撤销本次」恢复，回复里不要说删除不可撤销）；move_nodes=移动节点到坐标；connect_nodes=从 fromNodeId 连线到 toNodeId；group_nodes=把 nodeIds 编成一组；arrange_nodes=整理排版（服务端按节点尺寸与连线自动算坐标，nodeIds 为空或 null=整理画布全部节点）；image_tool=对图片节点调用画布已有图像工具",
    },
    nodeIds: optStrArray("操作对象节点短 ID 列表（read_nodes/update_node/delete_nodes/move_nodes/group_nodes/image_tool 必填，update_node 与 image_tool 只能 1 个）", "节点短 ID，如 n2"),
    nodeType: optEnum([...AGENT_CANVAS_NODE_TYPES], "create_node 的节点类型；其他操作为 null"),
    layout: optEnum(["flow", "grid", "row", "column"], "arrange_nodes 的版式：flow=按连线从左到右分层（有连线的工作流首选），grid=网格（素材、图集），row=横排一行，column=竖排一列；不确定填 null（有连线用 flow，否则 grid）；其他操作为 null"),
    title: optStr("create_node/update_node 的节点标题；group_nodes 的组名；其他为 null"),
    content: optStr("create_node/update_node 的文本内容（仅 text 节点）；其他为 null"),
    position: strictObject(
        "create_node/move_nodes 的目标画布坐标（左上角，单位像素）；move_nodes 多个节点时依次向右排开；arrange_nodes 可选，整理后这批节点的左上角（null=保持原来的左上角）；其他为 null",
        { x: { type: "number", description: "画布 x 坐标" }, y: { type: "number", description: "画布 y 坐标" } },
        true,
    ),
    fromNodeId: optStr("connect_nodes 的起点节点短 ID；其他为 null"),
    toNodeId: optStr("connect_nodes 的终点节点短 ID；其他为 null"),
    tool: optEnum([...AGENT_IMAGE_TOOLS], "image_tool 使用的画布图像工具：mask_edit=局部重绘(打开蒙版编辑，需用户涂抹区域)、remove_background=抠图/消除背景、upscale=放大/超分、multi_angle=多角度、split_layers=智能分层、reverse_prompt=反推提示词；其他操作为 null"),
    instruction: optStr("image_tool 的补充说明（如局部重绘要改成什么）；其他为 null"),
    confirmNodeTitles: optStrArray("delete_nodes 必填：逐个写出要删除节点在画布上显示的名称，必须与 nodeIds 一一对应，服务端会核对并请用户二次确认；其他为 null", "节点显示名称"),
});

export const agentPlanToolV2 = {
    type: "function",
    name: "create_agent_plan",
    description:
        "为画布/创作 Agent 生成一次完整的执行计划：判断是对话还是生成；生成时给出创作基础(foundation)、需要调用模型的任务(deliverables，必须用 sourcePromptId 引用用户原话)与画布结构操作(canvasActions)。只输出参数，不暴露思维链。",
    strict: true,
    parameters: strictObject("create_agent_plan 的参数", {
        intent: { type: "string", enum: ["conversation", "generation"], description: "conversation=问候、闲聊、咨询、知识问答，不产生任何任务和画布操作；generation=需要生成产物或操作画布" },
        objective: str("用一句话概括本轮目标"),
        audience: optStr("目标受众；不确定填 null"),
        reply: str("给用户看的自然中文回复：conversation 时直接回答；generation 时概括将要做什么"),
        skillIds: strArray("本轮使用的 Skill id，只能取 requestedSkillIds；没有填 []", "Skill id"),
        decisions: {
            type: "array",
            description: "2–6 项关键创作决策摘要（画幅、构图、风格、文案策略等选择了什么、为什么），会展示给用户；不要把选用哪个模型写成决策；conversation 时为 []",
            items: strictObject("一项决策", { label: str("决策项名称"), value: str("选择的值"), reason: str("选择理由") }),
        },
        foundation: strictObject("创作基础：brief 说明目标与约束，direction 给出一个明确推荐的视觉方向", {
            complexity: { type: "string", enum: ["simple", "complex"], description: "simple=单一产物；complex=系列、多物料或有依赖" },
            brief: strictObject("创作简报", {
                objective: str("目标"),
                audience: optStr("受众"),
                usage: optStr("使用场景"),
                coreMessage: optStr("核心信息"),
                constraints: optStrArray("约束条件", "约束"),
                referenceStrategy: optStr("参考素材使用策略"),
            }),
            direction: strictObject("视觉方向", {
                summary: str("方向概述"),
                style: optStr("风格"),
                composition: optStr("构图/镜头"),
                colors: optStrArray("色彩", "颜色"),
                lighting: optStr("光线"),
                keywords: optStrArray("视觉关键词", "关键词"),
                avoid: optStrArray("需要避免的内容", "避免项"),
            }),
        }),
        brand: strictObject(
            "品牌信息；无则 null",
            { summary: optStr("品牌概述"), colors: optStrArray("品牌色", "颜色"), visualKeywords: optStrArray("品牌视觉关键词", "关键词") },
            true,
        ),
        projectHandoff: strictObject(
            "仅聊天入口且用户明确要求建项目时填写；画布入口必须为 null",
            {
                surface: { type: "string", enum: ["canvas", "drama"], description: "交接目标" },
                title: str("项目标题"),
                summary: optStr("项目概述"),
                style: optStr("风格"),
                ratio: optEnum(["9:16", "16:9"], "画幅"),
                assetIds: optStrArray("带入项目的资产 id", "资产 id"),
            },
            true,
        ),
        deliverables: { type: "array", description: "需要调用生成模型的任务；只做画布结构操作时为 []", items: deliverableSchema },
        canvasActions: { type: "array", description: "画布结构操作（工具 v2），按顺序批量执行；不需要时为 []。仅画布入口可用", items: canvasActionSchema },
        videoWorkflow: videoWorkflowSchema,
    }),
} as const;

export type AgentPlanSchemaIssue = { path: string; code: "type" | "enum" | "required" | "unknown_field" | "invalid"; message: string };

/** Structural validation against the v2 schema (subset of JSON Schema the schema above uses). */
export function validateAgentPlanSchema(value: unknown, schema: JsonSchema = agentPlanToolV2.parameters as JsonSchema): AgentPlanSchemaIssue[] {
    const issues: AgentPlanSchemaIssue[] = [];
    visit(value, schema, "$", issues, { lenientRequired: true });
    return issues.slice(0, 20);
}

function visit(value: unknown, schema: JsonSchema, path: string, issues: AgentPlanSchemaIssue[], options: { lenientRequired: boolean }) {
    const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    if (value === null || value === undefined) {
        // Strict schemas list every field as required; older/looser providers omit nullable fields. Missing nullable = null.
        if (types.includes("null")) return;
        issues.push({ path, code: "required", message: `${path} 为必填字段` });
        return;
    }
    const actual = Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
    const typeOk = types.some((type) => type === actual || (type === "number" && actual === "integer"));
    if (!typeOk) {
        issues.push({ path, code: "type", message: `${path} 类型应为 ${types.filter((type) => type !== "null").join("/")}，实际为 ${actual}` });
        return;
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        issues.push({ path, code: "enum", message: `${path} 取值 ${JSON.stringify(value)} 不在允许范围 ${(schema.enum as unknown[]).filter((item) => item !== null).join("、")} 内` });
        return;
    }
    if (actual === "array") {
        const items = schema.items as JsonSchema | undefined;
        if (items) (value as unknown[]).forEach((item, index) => visit(item, items, `${path}[${index}]`, issues, options));
        return;
    }
    if (actual === "object") {
        const properties = (schema.properties || {}) as Record<string, JsonSchema>;
        const record = value as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (!(key in properties) && schema.additionalProperties === false) issues.push({ path: `${path}.${key}`, code: "unknown_field", message: `${path}.${key} 不是允许的字段` });
        }
        for (const [key, child] of Object.entries(properties)) visit(record[key], child, `${path}.${key}`, issues, options);
    }
}

/** Turn strict-mode `null` placeholders back into omitted fields so downstream code keeps its optional semantics. */
export function stripNullFields<T>(value: T): T {
    if (Array.isArray(value)) return value.map((item) => stripNullFields(item)) as T;
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .filter(([, item]) => item !== null)
                .map(([key, item]) => [key, stripNullFields(item)]),
        ) as T;
    }
    return value;
}

/** Plan-level semantic error with structured issues, used to drive the repair round with concrete feedback. */
export class AgentPlanValidationError extends Error {
    readonly issues: AgentPlanSchemaIssue[];
    constructor(issues: AgentPlanSchemaIssue[], fallback = "模型返回的创作计划无效") {
        super(issues.length ? `${fallback}：${issues.map((issue) => issue.message).join("；")}` : fallback);
        this.name = "AgentPlanValidationError";
        this.issues = issues;
    }
}

export function formatAgentPlanIssues(issues: AgentPlanSchemaIssue[]) {
    return issues.map((issue, index) => `${index + 1}. [${issue.code}] ${issue.path}：${issue.message}`).join("\n");
}

/** 只用于配音任务的 deliverable 字段（全部可空）：本轮不涉及配音时不发给模型，校验时缺失按 null 处理。 */
const AUDIO_ONLY_DELIVERABLE_FIELDS = ["script", "voiceStyle", "voice", "format", "speed"] as const;

export type AgentPlanToolScope = {
    /** 走视频引导工作流：保留 videoWorkflow 字段。 */
    videoGuided: boolean;
    /** 本轮可能涉及配音：保留配音专用字段。 */
    audio: boolean;
    /** 聊天入口：保留 projectHandoff（其他入口必须为 null，不发给模型）。 */
    projectHandoff: boolean;
};

/**
 * 按本轮请求裁剪 create_agent_plan 的工具定义（规划提示词里体积最大的一块）：只删可空字段，删掉的字段同时从
 * required 里去掉，仍满足 strict 约束；服务端校验沿用完整 schema（缺失的可空字段等同 null），解析不受影响。
 */
export function agentPlanToolFor(scope: AgentPlanToolScope) {
    const parameters = structuredClone(agentPlanToolV2.parameters) as JsonSchema & { properties: Record<string, JsonSchema>; required: string[] };
    const drop = (schema: { properties: Record<string, JsonSchema>; required: string[] }, key: string) => {
        delete schema.properties[key];
        schema.required = schema.required.filter((item) => item !== key);
    };
    if (!scope.videoGuided) drop(parameters, "videoWorkflow");
    if (!scope.projectHandoff) drop(parameters, "projectHandoff");
    if (!scope.audio) {
        const deliverable = (parameters.properties.deliverables as { items: { properties: Record<string, JsonSchema>; required: string[] } }).items;
        for (const key of AUDIO_ONLY_DELIVERABLE_FIELDS) drop(deliverable, key);
    }
    return { ...agentPlanToolV2, parameters } as unknown as typeof agentPlanToolV2;
}

/** 本轮是否可能涉及配音 / 音频产物（按用户原话与本轮选择的产物类型判断）。 */
export function agentPlanMentionsAudio(prompt: string, generationMode?: string) {
    return generationMode === "audio" || /配音|旁白|解说|音频|语音|朗读|念|播报|音乐|配乐|音效|声音|歌|tts|podcast|播客|audio|voice|narrat/iu.test(prompt);
}
