import type { CanvasImageLayerBox, CanvasImageLayerKind } from "@/lib/canvas-image-decomposition";
import type { CreativeVideoReferenceMode, VideoReferenceRole } from "@/lib/video-reference-contract";
import type { CanvasAgentProcess } from "./components/canvas-agent-process";

export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Panorama = "panorama",
    Text = "text",
    Config = "config",
    Video = "video",
    Audio = "audio",
    Brief = "brief",
    Task = "task",
    BrandKit = "brand-kit",
}

export function isCanvasImageNodeType(type: CanvasNodeType | null | undefined) {
    return type === CanvasNodeType.Image || type === CanvasNodeType.Panorama;
}

type CanvasNodeStatus = "idle" | "success" | "loading" | "error" | "needs_review" | "cancelled";
export type CanvasGenerationMode = "text" | "image" | "video" | "audio";
export type CanvasImageGenerationType = "generation" | "edit";

export type CameraControlOptions = {
    enabled: boolean;
    camera: string;
    lens: string;
    focalLength: number;
    aperture: number;
};

export type CanvasVideoFrameSelection = {
    nodeId?: string;
    title: string;
    source: string;
    previewUrl?: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    mimeType?: string;
    width?: number;
    height?: number;
};

export type CanvasVideoReferenceSnapshot = {
    type: "image" | "video" | "audio";
    role: VideoReferenceRole;
    id: string;
    name: string;
    mimeType: string;
    source: string;
    previewUrl?: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    bytes?: number;
    width?: number;
    height?: number;
    durationMs?: number;
};

export type CanvasNodeTaskStatus = "pending" | "running" | "success" | "error" | "cancelled";
export type CanvasNodeTaskRefundStatus = "pending" | "refunded" | "not_required" | "failed";

export type CanvasNodeTaskState = {
    taskId?: string;
    attemptToken?: string;
    power?: number;
    billed?: boolean;
    status?: CanvasNodeTaskStatus;
    progressPercent?: number;
    error?: string;
    refundStatus?: CanvasNodeTaskRefundStatus;
    updatedAt?: number;
};

export type CanvasNodeMetadata = {
    agentRunId?: string;
    agentTaskId?: string;
    agentGenerationTaskIds?: string[];
    agentTaskStatus?: "ready" | "pending" | "running" | "paused" | "waiting_user" | "completed" | "failed" | "cancelled";
    agentTaskType?: CanvasGenerationMode;
    agentTaskDependencies?: string[];
    agentTaskOutputNodeIds?: string[];
    agentTaskAttempts?: number;
    agentTaskError?: string;
    agentBrief?: {
        objective: string;
        audience?: string;
        usage?: string;
        coreMessage?: string;
        referenceStrategy?: string;
        tone?: string[];
        deliverables?: Array<{ type: string; title: string; count?: number; ratio?: string; requirements?: string[] }>;
        constraints?: string[];
    };
    brandKit?: {
        summary?: string;
        style?: string;
        composition?: string;
        colors?: string[];
        lighting?: string;
        keywords?: string[];
        visualKeywords?: string[];
        avoid?: string[];
        typography?: string[];
        approvedNodeIds?: string[];
        rejectedNodeIds?: string[];
    };
    content?: string;
    composerContent?: string;
    prompt?: string;
    sourcePrompt?: string;
    status?: CanvasNodeStatus;
    task?: CanvasNodeTaskState;
    uploadState?: "uploading" | "failed";
    errorDetails?: string;
    fontSize?: number;
    configDetailsOpen?: boolean;
    generationMode?: CanvasGenerationMode;
    generationType?: CanvasImageGenerationType;
    model?: string;
    size?: string;
    imageSizeMode?: "auto" | "ratio" | "custom";
    imageResolution?: string;
    imageStyle?: string;
    imageOutputFormat?: string;
    imageBackground?: "auto" | "opaque" | "transparent";
    imageModeration?: string;
    imageResponseFormat?: "url" | "b64_json";
    sizeLocked?: boolean;
    quality?: string;
    count?: number;
    seconds?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    videoTier?: string;
    imageTier?: string;
    videoReferenceMode?: CreativeVideoReferenceMode;
    videoFirstFrame?: CanvasVideoFrameSelection;
    videoLastFrame?: CanvasVideoFrameSelection;
    videoReferences?: CanvasVideoReferenceSnapshot[];
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    layerName?: string;
    layerVisible?: boolean;
    sourceLayerNodeId?: string;
    imageLayerTaskId?: string;
    imageLayerResultIndex?: number;
    imageLayer?: {
        kind: CanvasImageLayerKind;
        bbox: CanvasImageLayerBox;
        zIndex: number;
        groupId?: string;
        sourceWidth: number;
        sourceHeight: number;
    };
    imageEditMask?: {
        storageKey: string;
        serverUrl?: string;
        mimeType?: string;
        width?: number;
        height?: number;
    };
    imageEditValidationMask?: {
        storageKey: string;
        serverUrl?: string;
        mimeType?: string;
        width?: number;
        height?: number;
    };
    preserveUnmaskedPixels?: boolean;
    imageOutputBackground?: "opaque" | "transparent";
    imageOutputMode?: "layers";
    imageLayerBatch?: { grant: string; slotId: string };
    internalOnly?: boolean;
    cameraControl?: CameraControlOptions;
    panoramaProjection?: "equirectangular";
    panoramaSourcePrompt?: string;
    references?: string[];
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    isBatchRoot?: boolean;
    batchRootId?: string;
    batchChildIds?: string[];
    batchUsesReferenceImages?: boolean;
    /* 手动打组：同一 groupId 的节点作为一个整体被选中和拖动（区别于批量生成产生的 batchChildIds） */
    groupId?: string;
    /* 组的显示名（用户双击组标题改的名）：写在每个成员上，组解散时一起清掉；缺省显示「组 N」 */
    groupName?: string;
    /* 节点版本：Agent 重画已有节点时原位替换，旧内容留在这里（含当前一版），versionIndex 指向当前展示的一版（见 utils/canvas-node-versions.ts） */
    versions?: import("./utils/canvas-node-versions").CanvasNodeVersion[];
    versionIndex?: number;
    /* Agent 重画进行中：哪个 run 在替换这个节点（完成或撤销后清掉），用于服务端写回判定可写 */
    agentRedrawRunId?: string;
    /* 用户手动改过节点名：重新生成时保留 title，不再用提示词覆盖 */
    titleCustom?: boolean;
    primaryImageId?: string;
    imageBatchExpanded?: boolean;
    storageKey?: string;
    remoteUrl?: string;
    videoStorageDiagnostic?: import("@/services/api/video-storage-diagnostic").VideoStorageDiagnostic;
    serverUrl?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    videoTaskRequest?: {
        clientRequestId: string;
        attemptNo: number;
    };
    videoTask?: {
        id: string;
        provider: "openai" | "seedance" | "generation";
        model: string;
        pollPath?: string;
    };
    imageTask?: {
        id: string;
        kind: CanvasImageGenerationType;
        model: string;
    };
    textTask?: {
        id: string;
        model: string;
    };
    audioTask?: {
        id: string;
        model: string;
    };
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeType;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type CanvasAssistantReference = {
    id: string;
    type: CanvasNodeType;
    title: string;
    dataUrl?: string;
    storageKey?: string;
    text?: string;
};

export type CanvasAssistantImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    prompt: string;
};

export type CanvasAssistantMessage = {
    id: string;
    runId?: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: unknown;
    references?: CanvasAssistantReference[];
    /** Agent 计划回执附带的决策摘要（折叠展示） */
    decisions?: CanvasAssistantDecision[];
    /** Agent 复盘建议（needs_revision 时） */
    review?: CanvasAssistantReviewSuggestion;
    /** Agent 规划过程区：流式思考、读取画布步骤、计划草稿（由 SSE 事件归约，整体替换） */
    process?: CanvasAgentProcess;
    /** 规划模型写给用户的回复（打算怎么做、为什么），计划到达时显示，结果出来后保留 */
    reply?: string;
    /** 「撤销本次」的结果：回退了几个节点、哪些因用户之后改过而跳过 */
    canvasUndo?: { revertedCount: number; conflicts: Array<{ title: string; reason: string }> };
};

export type CanvasAssistantDecision = { label: string; value: string; reason?: string };
export type CanvasAssistantReviewSuggestion = { summary?: string; issues: Array<{ message: string }> };

export type CanvasAssistantSession = {
    id: string;
    conversationId?: string;
    title: string;
    /** 本对话的 Agent 预算（积分）：数字=本对话预算；null=明确不限；不设=跟随默认（见 components/canvas-agent-budget.ts） */
    budgetPoints?: number | null;
    messages: CanvasAssistantMessage[];
    createdAt: string;
    updatedAt: string;
    /** 本对话的「自动执行」：计价生成合计不超过阈值时直接开始（破坏性操作始终确认）。 */
    riskPolicy?: { autoExecuteCostly: boolean; maxAutoPoints: number };
};

export type ConnectionHandle = {
    nodeId: string;
    handleType: "source" | "target";
};

export type SelectionBox = {
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState =
    | {
          type: "node";
          x: number;
          y: number;
          nodeId: string;
      }
    | {
          type: "connection";
          x: number;
          y: number;
          connectionId: string;
      };
