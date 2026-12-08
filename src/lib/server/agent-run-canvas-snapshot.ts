const CANVAS_SNAPSHOT_VERSION = 1 as const;

export type AgentRunCanvasSnapshotNode = {
    id: string;
    /** 稳定短 ID（n1、n2…），按画布可见节点顺序编号，规划模型只用它指代节点。 */
    ref?: string;
    /** 画布角标同名的资源别名（图片1、视频2…），与输入框 @图片N 一致。 */
    label?: string;
    type: string;
    title: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    groupId?: string;
    /** 有选区时的非焦点节点：只保留轮廓，便于规划模型按短 ID 指代，不带文本内容。 */
    outline?: boolean;
    metadata: {
        size?: string;
        content?: string;
        url?: string;
        naturalWidth?: number;
        naturalHeight?: number;
        /** 生成出来的媒体节点（不是用户上传的素材）：重画时原位替换并保留旧版本。 */
        generated?: true;
        /** 视频节点的封面 / 海报（看图工具在没有 ffmpeg 时用它兜底）。 */
        posterUrl?: string;
        /** Agent 产出的节点（metadata.agentRunId）；不是用户自己的节点，覆盖时不需要风险确认。 */
        agentCreated?: boolean;
    };
};

export type AgentRunCanvasSnapshotConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type AgentRunCanvasSnapshot = {
    canvasSnapshotVersion: typeof CANVAS_SNAPSHOT_VERSION;
    projectId: string;
    title: string;
    imageSize: string;
    selectedNodeIds: string[];
    nodes: AgentRunCanvasSnapshotNode[];
    connections: AgentRunCanvasSnapshotConnection[];
    analysis: {
        nodeCount: number;
        selectedNodeTypes: string[];
    };
};

export function normalizeAgentRunCanvasSnapshot(snapshot: unknown, authoritativeProjectId?: string): AgentRunCanvasSnapshot {
    const source = record(snapshot);
    const selectedNodeIds = uniqueStrings(source.selectedNodeIds);
    const selected = new Set(selectedNodeIds);
    const retainedNodeIds = new Set(selectedNodeIds);
    const keepAll = selected.size === 0;
    const connections: AgentRunCanvasSnapshotConnection[] = [];

    for (const value of array(source.connections)) {
        const connection = record(value);
        const fromNodeId = text(connection.fromNodeId);
        const toNodeId = text(connection.toNodeId);
        if (!fromNodeId || !toNodeId || (!keepAll && !selected.has(fromNodeId) && !selected.has(toNodeId))) continue;
        retainedNodeIds.add(fromNodeId);
        retainedNodeIds.add(toNodeId);
        connections.push({ id: text(connection.id), fromNodeId, toNodeId });
    }

    const nodes: AgentRunCanvasSnapshotNode[] = [];
    const selectedNodeTypes = new Set<string>();
    const seenNodeIds = new Set<string>();
    let nodeCount = 0;
    let visibleIndex = 0;
    for (const value of array(source.nodes)) {
        const node = record(value);
        const id = text(node.id);
        const type = text(node.type);
        if (!id || seenNodeIds.has(id)) continue;
        seenNodeIds.add(id);
        nodeCount += 1;
        if (selected.has(id) && type) selectedNodeTypes.add(type);
        if (!INTERNAL_NODE_TYPES.has(type)) visibleIndex += 1;
        const normalized = normalizeNode(node, id, type, INTERNAL_NODE_TYPES.has(type) ? undefined : `n${visibleIndex}`);
        // 有选区时，选中节点 + 一跳关联 + 配置节点保留全文；其余可见节点只留轮廓（短 ID / 角标 / 类型 / 标题 / 坐标 / 分组 / 是否有媒体），不带文本内容。
        // 媒体地址保留在服务端快照里只用于判断「有图」与执行图像工具，规划模型只看到 hasMedia。
        // 以前直接丢掉，导致选中任一节点（包括 Agent 刚生成后自动选中的结果）后，用户说「反推第二张图」时短 ID 解析不到（impl3 端到端发现）。
        if (!keepAll && !retainedNodeIds.has(id) && type !== "config") {
            if (!INTERNAL_NODE_TYPES.has(type)) nodes.push({ ...normalized, metadata: { ...(normalized.metadata.url ? { url: normalized.metadata.url } : {}), ...(normalized.metadata.agentCreated ? { agentCreated: true } : {}) }, outline: true });
            continue;
        }
        nodes.push(normalized);
    }

    return {
        canvasSnapshotVersion: CANVAS_SNAPSHOT_VERSION,
        projectId: text(authoritativeProjectId) || text(source.projectId),
        title: text(source.title),
        imageSize: text(source.imageSize),
        selectedNodeIds,
        nodes,
        connections,
        analysis: { nodeCount, selectedNodeTypes: Array.from(selectedNodeTypes) },
    };
}

/**
 * 只读工具用的完整快照：按「无选区」规则归一化（保留全部节点文本），再把选区写回。
 * 没有选区时与规划快照相同，返回 undefined 以免重复存储。
 */
export function canvasFullReadSnapshot(snapshot: unknown, authoritativeProjectId?: string): AgentRunCanvasSnapshot | undefined {
    const source = record(snapshot);
    const selectedNodeIds = uniqueStrings(source.selectedNodeIds);
    if (!selectedNodeIds.length) return undefined;
    const full = normalizeAgentRunCanvasSnapshot({ ...source, selectedNodeIds: [] }, authoritativeProjectId);
    const present = new Set(full.nodes.map((node) => node.id));
    const selectedNodeTypes = Array.from(new Set(full.nodes.filter((node) => selectedNodeIds.includes(node.id)).map((node) => node.type)));
    return { ...full, selectedNodeIds: selectedNodeIds.filter((id) => present.has(id)), analysis: { ...full.analysis, selectedNodeTypes } };
}

/** 规划期间浏览器推送的画布：与提交时的完整快照同一套归一化（不按选区裁剪），节点为空或格式不对时返回 undefined。 */
export function normalizeLiveCanvasSnapshot(snapshot: unknown, authoritativeProjectId?: string): AgentRunCanvasSnapshot | undefined {
    const source = record(snapshot);
    if (!Array.isArray(source.nodes)) return undefined;
    return normalizeAgentRunCanvasSnapshot({ ...source, selectedNodeIds: [] }, authoritativeProjectId);
}

export function agentRunCanvasSnapshot(snapshot: unknown): AgentRunCanvasSnapshot {
    return isAgentRunCanvasSnapshot(snapshot) ? snapshot : normalizeAgentRunCanvasSnapshot(snapshot);
}

export function canvasSnapshotPlannerView(snapshot: unknown) {
    const normalized = agentRunCanvasSnapshot(snapshot);
    return {
        projectId: normalized.projectId,
        title: normalized.title,
        imageSize: normalized.imageSize,
        selectedNodeIds: normalized.selectedNodeIds,
        nodes: normalized.nodes,
        connections: normalized.connections,
    };
}

export function canvasSnapshotPlanningFacts(snapshot: unknown) {
    return agentRunCanvasSnapshot(snapshot).analysis;
}

export function selectedCanvasNodeIds(snapshot: unknown) {
    return agentRunCanvasSnapshot(snapshot).selectedNodeIds;
}

function isAgentRunCanvasSnapshot(value: unknown): value is AgentRunCanvasSnapshot {
    const source = record(value);
    const analysis = record(source.analysis);
    return (
        source.canvasSnapshotVersion === CANVAS_SNAPSHOT_VERSION &&
        Array.isArray(source.selectedNodeIds) &&
        Array.isArray(source.nodes) &&
        Array.isArray(source.connections) &&
        Number.isSafeInteger(analysis.nodeCount) &&
        Array.isArray(analysis.selectedNodeTypes)
    );
}

const INTERNAL_NODE_TYPES = new Set(["task", "brief", "brand-kit"]);
const SHORT_REF = /^n[1-9]\d{0,5}$/u;
const RESOURCE_LABEL = /^(?:图片|视频|音频|文本)[1-9]\d{0,4}$/u;

function normalizeNode(node: Record<string, unknown>, id: string, type: string, fallbackRef?: string): AgentRunCanvasSnapshotNode {
    const metadata = record(node.metadata);
    const position = record(node.position);
    const clientRef = text(node.ref);
    const label = text(node.label);
    return {
        id,
        // 客户端按完整画布编号（选区裁剪前），优先采用；旧客户端没有时按快照顺序兜底。
        ...(SHORT_REF.test(clientRef) ? { ref: clientRef } : fallbackRef ? { ref: fallbackRef } : {}),
        ...(RESOURCE_LABEL.test(label) ? { label } : {}),
        type,
        title: text(node.title),
        ...(finiteNumber(node.x ?? position.x) !== undefined ? { x: Math.round(finiteNumber(node.x ?? position.x)!) } : {}),
        ...(finiteNumber(node.y ?? position.y) !== undefined ? { y: Math.round(finiteNumber(node.y ?? position.y)!) } : {}),
        width: positiveNumber(node.width),
        height: positiveNumber(node.height),
        ...(optionalText(node.groupId) ? { groupId: optionalText(node.groupId) } : {}),
        metadata: {
            size: optionalText(metadata.size),
            content: safeNodeContent(metadata.content) || safeNodeContent(metadata.prompt),
            url: safeMediaUrl(metadata.serverUrl) || safeMediaUrl(metadata.remoteUrl) || safeMediaUrl(metadata.url),
            naturalWidth: positiveNumber(metadata.naturalWidth),
            naturalHeight: positiveNumber(metadata.naturalHeight),
            ...(metadata.generated === true ? { generated: true as const } : {}),
            ...(safeMediaUrl(metadata.posterUrl) || safeMediaUrl(metadata.coverUrl) || safeMediaUrl(metadata.thumbnailUrl) ? { posterUrl: safeMediaUrl(metadata.posterUrl) || safeMediaUrl(metadata.coverUrl) || safeMediaUrl(metadata.thumbnailUrl) } : {}),
            ...(text(metadata.agentRunId) || metadata.agentCreated === true ? { agentCreated: true } : {}),
        },
    };
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function array(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function uniqueStrings(value: unknown) {
    return Array.from(new Set(array(value).flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : []))));
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function optionalText(value: unknown) {
    return text(value) || undefined;
}

function safeMediaUrl(value: unknown) {
    const url = optionalText(value);
    return url && (url.startsWith("/api/reference-assets/") || url.startsWith("/api/generation-log-assets/")) ? url : undefined;
}

function safeNodeContent(value: unknown) {
    const content = optionalText(value);
    return content && !content.startsWith("data:") && !content.startsWith("blob:") ? content : undefined;
}

function finiteNumber(value: unknown) {
    if (value === null || value === undefined || value === "") return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}

function positiveNumber(value: unknown) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
