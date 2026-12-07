/**
 * 规划阶段的只读工具（ReAct 观察）：read_canvas / read_nodes / view_images。
 *
 * 数据来源 = 提交时前端完整快照（不受 60 节点规划预算裁剪；有选区时也保留选区外节点的文本，见 run.canvasReadSnapshot），
 * 若数据库里的画布在提交之后又保存过更新版本，则以数据库版本为准（每次工具调用都重新读取）。
 * 短 ID 始终沿用提交快照的编号：计划校验用的是提交快照，提交后新增的节点没有短 ID、本轮计划不能引用。
 * 工具只读：不改画布、不改 run，结果只回灌给模型；对外只发简短摘要（见 run.planning.tool_call / tool_result）。
 */
import type { CanvasProject } from "@/lib/canvas-project-contract";
import type { TextPlanningTool } from "@/lib/server/text-planning-runtime";
import { agentRunCanvasSnapshot, normalizeAgentRunCanvasSnapshot, type AgentRunCanvasSnapshot, type AgentRunCanvasSnapshotNode } from "./agent-run-canvas-snapshot";
import { cleanCanvasNodePrompt } from "./agent-run-task-input";

export const AGENT_PLANNER_READ_TOOL_NAMES = ["read_canvas", "read_nodes", "view_images", "view_media"] as const;
/** 需要模型能看图的工具：模型不能看图时不提供（见 agentPlannerTools）。 */
export const AGENT_PLANNER_VISION_TOOL_NAMES: ReadonlySet<string> = new Set(["view_images", "view_media"]);
export type AgentPlannerReadToolName = (typeof AGENT_PLANNER_READ_TOOL_NAMES)[number];

export const PLANNER_TOOL_LIMITS = { pageSize: 30, maxPageSize: 60, previewChars: 120, readNodes: 10, nodeContentChars: 6000, readTotalChars: 24_000, images: 4, mediaNodes: 4, framesPerVideo: 3, mediaImages: 8 } as const;

const nullableInt = (description: string) => ({ type: ["integer", "null"], description });
const nodeIdList = (description: string, max: number) => ({ type: "array", description: `${description}（1–${max} 个，使用 canvasSnapshot.nodes[].ref 短 ID，如 n3）`, items: { type: "string", description: "节点短 ID" } });

export const agentPlannerReadTools: TextPlanningTool[] = [
    {
        name: "read_canvas",
        description: "分页浏览当前画布全部节点的概览（短 ID、角标、类型、标题、位置、内容前 120 字、连线）。规划上下文里的 canvasSnapshot 因预算省略了节点、或需要了解整体布局时使用。只读。",
        strict: true,
        parameters: {
            type: "object",
            properties: {
                page: nullableInt("页码，从 1 开始；不确定填 null"),
                pageSize: nullableInt(`每页节点数，默认 ${PLANNER_TOOL_LIMITS.pageSize}，最大 ${PLANNER_TOOL_LIMITS.maxPageSize}；不确定填 null`),
                nodeType: { type: ["string", "null"], enum: ["text", "image", "video", "audio", null], description: "只看某类节点；不筛选填 null" },
            },
            required: ["page", "pageSize", "nodeType"],
            additionalProperties: false,
        },
    },
    {
        name: "read_nodes",
        description: "读取指定节点的完整内容（文本全文、提示词、位置与尺寸）。要改写或引用某个节点但上下文里只有截断内容或轮廓时使用。只读。",
        strict: true,
        parameters: { type: "object", properties: { nodeIds: nodeIdList("要读取的节点", PLANNER_TOOL_LIMITS.readNodes) }, required: ["nodeIds"], additionalProperties: false },
    },
    {
        name: "view_images",
        description: "查看指定图片节点的图片内容（最多 4 张），图片会随工具结果附在下一条消息里。需要理解未选中图片的主体、构图或风格时使用。只读。",
        strict: true,
        parameters: { type: "object", properties: { nodeIds: nodeIdList("要查看的图片节点", PLANNER_TOOL_LIMITS.images) }, required: ["nodeIds"], additionalProperties: false },
    },
    {
        name: "view_media",
        description: "查看画布上图片或视频节点的画面（最多 4 个节点）：图片按原图附上，视频取首 / 中 / 尾关键帧附上；图片与关键帧随工具结果附在下一条消息里。需要判断画面内容、角色是否一致、视频是否符合分镜时使用。只读。",
        strict: true,
        parameters: { type: "object", properties: { nodeIds: nodeIdList("要查看的图片或视频节点", PLANNER_TOOL_LIMITS.mediaNodes) }, required: ["nodeIds"], additionalProperties: false },
    },
];

/** 本轮可用的只读工具：模型不能看图时去掉 view_images / view_media。 */
export function agentPlannerTools(visionSupported = true): TextPlanningTool[] {
    return visionSupported ? agentPlannerReadTools : agentPlannerReadTools.filter((tool) => !AGENT_PLANNER_VISION_TOOL_NAMES.has(tool.name));
}

export function isAgentPlannerReadTool(name: string): name is AgentPlannerReadToolName {
    return (AGENT_PLANNER_READ_TOOL_NAMES as readonly string[]).includes(name);
}

export type PlannerCanvasNode = AgentRunCanvasSnapshotNode & { addedAfterSubmit?: boolean };
export type PlannerCanvasView = {
    /** submitted＝提交时快照；saved＝之后保存的数据库版本；live＝浏览器在规划期间推送的未保存画布（三者取最新）。 */
    source: "submitted" | "saved" | "live";
    savedAt?: string;
    title: string;
    selectedNodeRefs: string[];
    nodes: PlannerCanvasNode[];
    connections: AgentRunCanvasSnapshot["connections"];
    removedNodeRefs: string[];
};

type RunLike = { snapshot?: unknown; canvasReadSnapshot?: unknown; liveCanvas?: { snapshot: unknown; reportedAt: number }; projectId?: string; userId: string; createdAt: number };
export type PlannerCanvasLoader = (projectId: string, userId: string) => Promise<Pick<CanvasProject, "updatedAt" | "title" | "nodes" | "connections"> | null>;

/** 组装工具读取的画布视图：提交时完整快照；数据库版本保存时间晚于提交时间时改用数据库版本（短 ID 沿用提交快照）。 */
export async function loadPlannerCanvasView(run: RunLike, loadProject?: PlannerCanvasLoader): Promise<PlannerCanvasView> {
    const submitted = agentRunCanvasSnapshot(run.canvasReadSnapshot ?? run.snapshot);
    const refById = new Map(submitted.nodes.flatMap((node) => (node.ref ? [[node.id, node] as const] : [])));
    const selectedNodeRefs = submitted.selectedNodeIds.flatMap((id) => (refById.get(id)?.ref ? [refById.get(id)!.ref!] : []));
    const base: PlannerCanvasView = { source: "submitted", title: submitted.title, selectedNodeRefs, nodes: submitted.nodes, connections: submitted.connections, removedNodeRefs: [] };
    const live = run.liveCanvas && Number.isFinite(run.liveCanvas.reportedAt) && run.liveCanvas.reportedAt > run.createdAt ? run.liveCanvas : undefined;
    const fromLatest = (latest: AgentRunCanvasSnapshot, source: "saved" | "live", savedAt: string): PlannerCanvasView => {
        const latestIds = new Set(latest.nodes.map((node) => node.id));
        const nodes = latest.nodes.map((node): PlannerCanvasNode => {
            const known = refById.get(node.id);
            const { ref: _ref, label: _label, ...rest } = node;
            return known ? { ...rest, ref: known.ref, ...(known.label ? { label: known.label } : {}) } : { ...rest, addedAfterSubmit: true };
        });
        return {
            source,
            savedAt,
            title: latest.title || submitted.title,
            selectedNodeRefs,
            nodes,
            connections: latest.connections,
            removedNodeRefs: submitted.nodes.filter((node) => node.ref && !latestIds.has(node.id)).map((node) => node.ref!),
        };
    };
    const liveView = () => fromLatest(normalizeAgentRunCanvasSnapshot({ ...record(live!.snapshot), selectedNodeIds: [] }), "live", new Date(live!.reportedAt).toISOString());
    if (!loadProject || !run.projectId) return live ? liveView() : base;
    let project: Awaited<ReturnType<PlannerCanvasLoader>> = null;
    try {
        project = await loadProject(run.projectId, run.userId);
    } catch (error) {
        console.warn("Agent planner canvas reload failed, using the submitted snapshot", error instanceof Error ? error.message : error);
        return live ? liveView() : base;
    }
    const savedAt = project ? Date.parse(project.updatedAt) : NaN;
    const savedIsNewer = Boolean(project) && Number.isFinite(savedAt) && savedAt > run.createdAt;
    // 浏览器推送的未保存画布比数据库版本新时优先用它（读到用户刚改、还没自动保存的内容）。
    if (live && (!savedIsNewer || live.reportedAt >= savedAt)) return liveView();
    if (!project || !savedIsNewer) return base;
    const saved = normalizeAgentRunCanvasSnapshot({ title: project.title, selectedNodeIds: [], nodes: (project.nodes || []).map(projectNodeRecord), connections: project.connections || [] });
    return fromLatest(saved, "saved", project.updatedAt);
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function projectNodeRecord(node: CanvasProject["nodes"][number]) {
    const metadata = (node.metadata || {}) as Record<string, unknown>;
    const type = String(node.type || "");
    const textual = !["image", "video", "audio", "panorama"].includes(type);
    const pick = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && Boolean(value.trim()));
    const content = textual ? pick(metadata.content, metadata.prompt, metadata.composerContent) : pick(metadata.prompt, metadata.composerContent);
    const contentUrl = typeof metadata.content === "string" && metadata.content.startsWith("/api/") ? metadata.content : undefined;
    return {
        id: node.id,
        type,
        title: node.title,
        position: node.position,
        width: node.width,
        height: node.height,
        ...(typeof metadata.groupId === "string" ? { groupId: metadata.groupId } : {}),
        metadata: { content, size: metadata.size, naturalWidth: metadata.naturalWidth, naturalHeight: metadata.naturalHeight, serverUrl: metadata.serverUrl, remoteUrl: metadata.remoteUrl, url: contentUrl },
    };
}

export type PlannerToolResult = {
    ok: boolean;
    /** 回灌给模型的工具结果（JSON 文本）。 */
    content: string;
    /** 对外摘要（不含原文）。 */
    summary: string;
    /** view_images 取到的图片（data: / https:），随下一条消息发给模型。 */
    images?: string[];
    /** read_nodes 实际读到的节点真实 ID（用于合并 B5：计划里再 read_nodes 这些节点时不必再观察一轮）。 */
    readNodeIds?: string[];
};

export type PlannerToolContext = {
    loadView: () => Promise<PlannerCanvasView>;
    loadImage: (url: string) => Promise<string>;
    /** 视频关键帧（data: 图片）；不提供时视频节点只能用封面兜底。 */
    loadVideoFrames?: (node: PlannerCanvasNode) => Promise<string[]>;
    /** 当前模型能否看图；false 时看图工具直接返回「看不到」，不取图。默认 true。 */
    visionSupported?: boolean;
};

/** 工具调用的对外摘要：工具名 + 参数概要，不含节点原文。 */
export function plannerToolCallSummary(name: string, argumentsText: string) {
    const args = parseArguments(argumentsText);
    const ids = stringList(args.nodeIds);
    if (name === "read_canvas") {
        const page = positiveInt(args.page) || 1;
        const type = typeof args.nodeType === "string" ? NODE_TYPE_LABELS[args.nodeType] || "" : "";
        return `浏览画布${type ? `${type}节点` : ""}概览（第 ${page} 页）`;
    }
    // 模型没给节点（调用会失败）时不显示「读取画布 0 个节点」这种怪话。
    if (!ids.length && (name === "read_nodes" || name === "view_images" || name === "view_media")) return name === "read_nodes" ? "读取节点内容" : "查看节点画面";
    if (name === "read_nodes") return `读取画布 ${ids.length} 个节点${ids.length ? `：${ids.slice(0, 6).join("、")}${ids.length > 6 ? "…" : ""}` : ""}`;
    if (name === "view_images") return `查看 ${ids.length} 张节点图片${ids.length ? `：${ids.slice(0, 4).join("、")}` : ""}`;
    if (name === "view_media") return `查看 ${ids.length} 个节点画面${ids.length ? `：${ids.slice(0, 4).join("、")}` : ""}`;
    return `调用 ${name}`;
}

export async function executePlannerReadTool(name: string, argumentsText: string, context: PlannerToolContext): Promise<PlannerToolResult> {
    if (!isAgentPlannerReadTool(name)) return failure(`未知工具 ${name}，只能调用 read_canvas / read_nodes / view_images / view_media 或 create_agent_plan`, "工具不可用");
    if (AGENT_PLANNER_VISION_TOOL_NAMES.has(name) && context.visionSupported === false) return failure("当前模型不能查看图片或视频画面，请根据节点标题与文本内容判断，不要描述画面细节", "当前模型不能看图");
    const args = parseArguments(argumentsText);
    const view = await context.loadView();
    if (name === "read_canvas") return readCanvas(view, args);
    const requested = stringList(args.nodeIds);
    const max = name === "read_nodes" ? PLANNER_TOOL_LIMITS.readNodes : name === "view_media" ? PLANNER_TOOL_LIMITS.mediaNodes : PLANNER_TOOL_LIMITS.images;
    if (!requested.length) return failure("nodeIds 不能为空", "参数无效：未指定节点");
    if (requested.length > max) return failure(`${name} 一次最多 ${max} 个节点`, `参数无效：超过 ${max} 个节点`);
    const resolved = requested.map((value) => ({ value, node: resolveViewNode(view, value) }));
    const notFound = resolved.filter((item) => !item.node).map((item) => item.value);
    const found = resolved.flatMap((item) => (item.node ? [item.node] : []));
    if (name === "read_nodes") return readNodes(view, found, notFound);
    if (name === "view_media") return viewMedia(found, notFound, context);
    return viewImages(found, notFound, context);
}

function readCanvas(view: PlannerCanvasView, args: Record<string, unknown>): PlannerToolResult {
    const nodeType = typeof args.nodeType === "string" && NODE_TYPE_LABELS[args.nodeType] ? args.nodeType : undefined;
    const visible = view.nodes.filter((node) => !nodeType || node.type === nodeType);
    const pageSize = Math.min(PLANNER_TOOL_LIMITS.maxPageSize, positiveInt(args.pageSize) || PLANNER_TOOL_LIMITS.pageSize);
    const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
    const page = Math.min(pageCount, positiveInt(args.page) || 1);
    const items = visible.slice((page - 1) * pageSize, page * pageSize);
    const pageIds = new Set(items.map((node) => node.id));
    const refOf = new Map(view.nodes.map((node) => [node.id, node.ref || node.id]));
    const payload = {
        source: sourceNote(view),
        title: view.title,
        totalNodes: visible.length,
        page,
        pageCount,
        selectedNodeRefs: view.selectedNodeRefs,
        ...(view.removedNodeRefs.length ? { removedSinceSubmit: view.removedNodeRefs } : {}),
        nodes: items.map((node) => nodeOverview(node)),
        connections: view.connections.filter((item) => pageIds.has(item.fromNodeId) && pageIds.has(item.toNodeId)).map((item) => ({ from: refOf.get(item.fromNodeId), to: refOf.get(item.toNodeId) })),
    };
    return { ok: true, content: JSON.stringify(payload), summary: `已浏览第 ${page}/${pageCount} 页，${items.length} 个节点${view.source === "saved" ? "（画布已保存的最新版本）" : view.source === "live" ? "（画布当前未保存的最新内容）" : ""}` };
}

function readNodes(view: PlannerCanvasView, nodes: PlannerCanvasNode[], notFound: string[]): PlannerToolResult {
    let budget: number = PLANNER_TOOL_LIMITS.readTotalChars;
    const items = nodes.map((node) => {
        const content = cleanCanvasNodePrompt(node.metadata.content);
        const limit = Math.max(0, Math.min(PLANNER_TOOL_LIMITS.nodeContentChars, budget));
        const shown = content.slice(0, limit);
        budget -= shown.length;
        return {
            ...nodeIdentity(node),
            ...(node.x !== undefined && node.y !== undefined ? { x: node.x, y: node.y } : {}),
            ...(node.width && node.height ? { width: Math.round(node.width), height: Math.round(node.height) } : {}),
            ...(node.groupId ? { group: node.groupId } : {}),
            ...(content ? { content: shown.length < content.length ? `${shown}…（已截断，共 ${content.length} 字）` : shown } : {}),
            ...(node.metadata.url ? { hasMedia: true } : {}),
        };
    });
    const payload = { source: sourceNote(view), nodes: items, ...(notFound.length ? { notFound, hint: "这些节点不在画布上，请用 read_canvas 查看短 ID" } : {}) };
    return {
        ok: items.length > 0,
        content: JSON.stringify(payload),
        summary: items.length ? `已读取 ${items.length} 个节点${notFound.length ? `，${notFound.length} 个未找到` : ""}` : `未找到节点：${notFound.slice(0, 4).join("、")}`,
        readNodeIds: nodes.map((node) => node.id),
    };
}

async function viewImages(nodes: PlannerCanvasNode[], notFound: string[], context: PlannerToolContext): Promise<PlannerToolResult> {
    const candidates = nodes.filter((node) => (node.type === "image" || node.type === "panorama") && node.metadata.url);
    const notImage = nodes.filter((node) => !candidates.includes(node)).map((node) => node.ref || node.id);
    const loaded = await Promise.all(candidates.map(async (node) => ({ node, url: await context.loadImage(node.metadata.url!).catch(() => "") })));
    const images = loaded.filter((item) => item.url);
    const failed = loaded.filter((item) => !item.url).map((item) => item.node.ref || item.node.id);
    const payload = {
        attached: images.map(({ node }, index) => ({ index: index + 1, ...nodeIdentity(node) })),
        ...(images.length ? { note: "图片按 attached 顺序附在下一条用户消息里" } : {}),
        ...(notFound.length ? { notFound } : {}),
        ...(notImage.length ? { notImage } : {}),
        ...(failed.length ? { unavailable: failed } : {}),
    };
    return {
        ok: images.length > 0,
        content: JSON.stringify(payload),
        summary: images.length ? `已查看 ${images.length} 张图片${failed.length + notImage.length + notFound.length ? `，${failed.length + notImage.length + notFound.length} 个节点无法查看` : ""}` : "没有可查看的图片",
        images: images.map((item) => item.url),
    };
}

/** view_media：图片节点附原图，视频节点附关键帧（ffmpeg 不可用时用封面）；总图数 ≤ mediaImages。 */
async function viewMedia(nodes: PlannerCanvasNode[], notFound: string[], context: PlannerToolContext): Promise<PlannerToolResult> {
    const visual = nodes.filter((node) => ["image", "panorama", "video"].includes(node.type) && (node.metadata.url || node.metadata.posterUrl));
    const unsupported = nodes.filter((node) => !visual.includes(node)).map((node) => node.ref || node.id);
    const loaded = await Promise.all(
        visual.map(async (node) => {
            if (node.type !== "video") return { node, frames: [await context.loadImage(node.metadata.url!).catch(() => "")].filter(Boolean) };
            const frames = context.loadVideoFrames ? await context.loadVideoFrames(node).catch(() => [] as string[]) : [];
            if (frames.length) return { node, frames: frames.slice(0, PLANNER_TOOL_LIMITS.framesPerVideo) };
            const poster = node.metadata.posterUrl ? await context.loadImage(node.metadata.posterUrl).catch(() => "") : "";
            return { node, frames: poster ? [poster] : [], posterOnly: true };
        }),
    );
    const images: string[] = [];
    const attached: Array<Record<string, unknown>> = [];
    const failed: string[] = [];
    for (const item of loaded) {
        const room = PLANNER_TOOL_LIMITS.mediaImages - images.length;
        const frames = item.frames.slice(0, Math.max(0, room));
        if (!frames.length) {
            failed.push(item.node.ref || item.node.id);
            continue;
        }
        const from = images.length + 1;
        images.push(...frames);
        attached.push({ ...nodeIdentity(item.node), images: frames.length > 1 ? `第 ${from}–${from + frames.length - 1} 张` : `第 ${from} 张`, ...(item.node.type === "video" ? { frames: "posterOnly" in item && item.posterOnly ? "封面" : "首 / 中 / 尾关键帧" } : {}) });
    }
    const payload = {
        attached,
        ...(images.length ? { note: "画面按 attached 的顺序附在下一条用户消息里；只描述你真正看到的内容" } : {}),
        ...(notFound.length ? { notFound } : {}),
        ...(unsupported.length ? { notMedia: unsupported } : {}),
        ...(failed.length ? { unavailable: failed } : {}),
    };
    const skipped = failed.length + unsupported.length + notFound.length;
    return {
        ok: images.length > 0,
        content: JSON.stringify(payload),
        summary: images.length ? `已查看 ${attached.length} 个节点（${images.length} 张画面）${skipped ? `，${skipped} 个节点无法查看` : ""}` : "没有可查看的画面",
        images,
    };
}

function resolveViewNode(view: PlannerCanvasView, value: string) {
    const key = value.trim().replace(/^@/u, "");
    return view.nodes.find((node) => node.ref === key) || view.nodes.find((node) => node.label === key) || view.nodes.find((node) => node.id === key);
}

function nodeIdentity(node: PlannerCanvasNode) {
    return {
        ref: node.ref || null,
        ...(node.label ? { label: `@${node.label}` } : {}),
        type: node.type,
        title: node.title,
        ...(node.addedAfterSubmit ? { addedAfterSubmit: true, note: "提交后新增，本轮计划不能引用" } : {}),
    };
}

function nodeOverview(node: PlannerCanvasNode) {
    const content = cleanCanvasNodePrompt(node.metadata.content);
    return {
        ...nodeIdentity(node),
        ...(node.x !== undefined && node.y !== undefined ? { x: node.x, y: node.y } : {}),
        ...(node.width && node.height ? { width: Math.round(node.width), height: Math.round(node.height) } : {}),
        ...(node.groupId ? { group: node.groupId } : {}),
        ...(content ? { preview: content.length > PLANNER_TOOL_LIMITS.previewChars ? `${content.slice(0, PLANNER_TOOL_LIMITS.previewChars)}…（共 ${content.length} 字）` : content } : {}),
        ...(node.metadata.url ? { hasMedia: true } : {}),
    };
}

function sourceNote(view: PlannerCanvasView) {
    if (view.source === "live") return "用户在提交后又编辑了画布（尚未保存），以下为浏览器同步来的最新内容";
    return view.source === "saved" ? "画布在提交后已保存了更新版本，以下为最新保存的内容" : "提交时的画布";
}

function failure(message: string, summary: string): PlannerToolResult {
    return { ok: false, content: JSON.stringify({ error: message }), summary };
}

const NODE_TYPE_LABELS: Record<string, string> = { text: "文本", image: "图片", video: "视频", audio: "音频" };

function parseArguments(value: string): Record<string, unknown> {
    try {
        const parsed = JSON.parse(value || "{}") as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

function stringList(value: unknown) {
    return Array.from(new Set((Array.isArray(value) ? value : []).flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : []))));
}

function positiveInt(value: unknown) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : 0;
}
