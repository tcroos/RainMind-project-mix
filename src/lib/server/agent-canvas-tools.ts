/**
 * 画布 Agent 工具 v2：上下文视图（短 ID / 角标别名 / 坐标 / 预算）与 canvasActions → 画布 ops 的服务端校验与翻译。
 *
 * 规划模型只看到短 ID（n1、n2…）；服务端在这里把短 ID 映射回真实节点 ID，任何未知节点、缺参数、删除名称不符
 * 都变成带路径的结构化错误（AgentPlanSchemaIssue），由修复轮回给模型。
 */
import { createHash } from "node:crypto";

import { agentRunCanvasSnapshot, type AgentRunCanvasSnapshotNode } from "./agent-run-canvas-snapshot";
import { AGENT_ARRANGE_LAYOUTS, arrangeCanvasNodes, arrangeNodeSize, type AgentArrangeLayout } from "./agent-canvas-arrange";
import type { AgentCanvasActionName, AgentImageToolName, AgentPlanSchemaIssue } from "./agent-plan-schema";
import { cleanCanvasNodePrompt } from "./agent-run-task-input";
import { destructiveConfirmationText, updateNodeRisk } from "./agent-tool-risk";

export type AgentCanvasAction = {
    action: AgentCanvasActionName;
    nodeIds?: string[];
    nodeType?: "text" | "image" | "video" | "audio";
    title?: string;
    content?: string;
    position?: { x: number; y: number };
    fromNodeId?: string;
    toNodeId?: string;
    tool?: AgentImageToolName;
    instruction?: string;
    confirmNodeTitles?: string[];
    layout?: AgentArrangeLayout;
};

/** 破坏性操作确认（删除 / 覆盖用户自己的节点）。nodes[].action 缺省为 delete（旧数据）。 */
export type AgentCanvasDeleteConfirmation = { digest: string; nodes: Array<{ id: string; ref?: string; title: string; type: string; action?: "delete" | "overwrite" }> };

export type AgentCanvasActionPlan = {
    ops: Array<Record<string, unknown>>;
    /** read_nodes 的读取结果，拼进回复。 */
    readSummaries: string[];
    deleteConfirmation?: AgentCanvasDeleteConfirmation;
    imageTools: Array<{ tool: AgentImageToolName; nodeId: string }>;
};

/** 规划上下文预算：节点数与单节点文本长度上限，超出部分按「选中优先、近处优先」省略并告诉模型省略了多少。 */
/**
 * 规划上下文预算：节点数与单节点文本长度上限。
 * 真实分镜画布容易破百节点，这里允许用环境变量按部署规模调整（只放宽上限，不改默认值）。
 */
function boundedBudgetInt(value: string | undefined, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export const CANVAS_CONTEXT_BUDGET = {
    maxNodes: boundedBudgetInt(process.env.VOZEB_PRO_AGENT_CANVAS_MAX_NODES, 60, 10, 400),
    maxContentChars: boundedBudgetInt(process.env.VOZEB_PRO_AGENT_CANVAS_MAX_CONTENT_CHARS, 600, 100, 8000),
    maxConnections: boundedBudgetInt(process.env.VOZEB_PRO_AGENT_CANVAS_MAX_CONNECTIONS, 120, 10, 2000),
} as const;

export function canvasNodeRefs(snapshot: unknown) {
    const nodes = agentRunCanvasSnapshot(snapshot).nodes;
    const refToId = new Map<string, string>();
    const idToRef = new Map<string, string>();
    for (const node of nodes) {
        if (!node.ref || refToId.has(node.ref)) continue;
        refToId.set(node.ref, node.id);
        idToRef.set(node.id, node.ref);
    }
    return { refToId, idToRef, nodes: new Map(nodes.map((node) => [node.id, node])) };
}

/** 把模型给出的节点引用（短 ID、角标别名或真实 ID）解析成真实节点 ID。 */
export function resolveCanvasNodeRef(value: string | undefined, refs: ReturnType<typeof canvasNodeRefs>) {
    const key = (value || "").trim().replace(/^@/u, "");
    if (!key) return undefined;
    if (refs.refToId.has(key)) return refs.refToId.get(key);
    if (refs.nodes.has(key)) return key;
    const byLabel = Array.from(refs.nodes.values()).find((node) => node.label === key);
    return byLabel?.id;
}

export function canvasPlannerContext(snapshot: unknown, budget: { maxNodes: number; maxContentChars: number; maxConnections: number } = CANVAS_CONTEXT_BUDGET) {
    const normalized = agentRunCanvasSnapshot(snapshot);
    const selected = new Set(normalized.selectedNodeIds);
    const visible = normalized.nodes.filter((node) => node.ref);
    const ranked = [...visible].sort((left, right) => Number(selected.has(right.id)) - Number(selected.has(left.id)) || refNumber(right.ref) - refNumber(left.ref));
    // 选中即上下文：本轮选中的节点是用户明确附件，始终保留且内容不截断；预算只作用于其余节点。
    const kept = new Set([...visible.filter((node) => selected.has(node.id)).map((node) => node.id), ...ranked.filter((node) => !selected.has(node.id)).slice(0, Math.max(0, budget.maxNodes - selected.size)).map((node) => node.id)]);
    const idToRef = new Map(visible.map((node) => [node.id, node.ref!]));
    const nodes = visible.filter((node) => kept.has(node.id)).map((node) => plannerNode(node, selected.has(node.id), selected.has(node.id) ? Infinity : budget.maxContentChars));
    const connections = normalized.connections
        .filter((connection) => kept.has(connection.fromNodeId) && kept.has(connection.toNodeId))
        .slice(0, budget.maxConnections)
        .map((connection) => ({ from: idToRef.get(connection.fromNodeId)!, to: idToRef.get(connection.toNodeId)! }));
    return {
        title: normalized.title,
        imageSize: normalized.imageSize,
        selectedNodeRefs: normalized.selectedNodeIds.flatMap((id) => (idToRef.has(id) ? [idToRef.get(id)!] : [])),
        nodes,
        connections,
        coordinateSystem: "x 向右、y 向下，单位像素；x/y 是节点左上角",
        budget: { totalNodes: normalized.analysis.nodeCount, shownNodes: nodes.length, omittedNodes: Math.max(0, visible.length - nodes.length), maxContentChars: budget.maxContentChars },
    };
}

function plannerNode(node: AgentRunCanvasSnapshotNode, selected: boolean, maxContentChars: number) {
    // 节点里存的可能是上一轮完整执行提示词：去掉统一约束块、内部素材路径后再给规划模型。
    const content = cleanCanvasNodePrompt(node.metadata.content);
    return {
        ref: node.ref,
        ...(node.label ? { label: `@${node.label}` } : {}),
        type: node.type,
        title: node.title,
        ...(selected ? { selected: true } : {}),
        ...(node.outline ? { outline: true } : {}),
        ...(node.x !== undefined && node.y !== undefined ? { x: node.x, y: node.y } : {}),
        ...(node.width && node.height ? { width: Math.round(node.width), height: Math.round(node.height) } : {}),
        ...(node.groupId ? { group: node.groupId } : {}),
        ...(content ? { content: content.length > maxContentChars ? `${content.slice(0, maxContentChars)}…（已截断，共 ${content.length} 字）` : content } : {}),
        ...(node.metadata.url ? { hasMedia: true } : {}),
    };
}

function refNumber(ref?: string) {
    return Number(ref?.slice(1)) || 0;
}

/**
 * 校验并翻译 canvasActions。任何问题都返回 issues（整批拒绝，交给修复轮），没有问题时返回可直接下发的 ops。
 */
export function planCanvasActions(actions: AgentCanvasAction[] | undefined, snapshot: unknown, runId: string): { issues: AgentPlanSchemaIssue[]; plan: AgentCanvasActionPlan } {
    const issues: AgentPlanSchemaIssue[] = [];
    const plan: AgentCanvasActionPlan = { ops: [], readSummaries: [], imageTools: [] };
    if (!actions?.length) return { issues, plan };
    const refs = canvasNodeRefs(snapshot);
    const selected = new Set(agentRunCanvasSnapshot(snapshot).selectedNodeIds);
    const createdIds = new Map<number, string>();
    const deleteNodes: AgentCanvasDeleteConfirmation["nodes"] = [];
    // 已有节点占的位置：模型给的 create_node 坐标压在已有节点上时（实测分镜表落在 (0,300) 压住创意简报）往下挪到空处。
    const occupied = Array.from(refs.nodes.values()).flatMap((node) => (Number.isFinite(node.x) && Number.isFinite(node.y) ? [{ x: node.x!, y: node.y!, ...arrangeNodeSize(node) }] : []));
    const issue = (index: number, field: string, code: AgentPlanSchemaIssue["code"], message: string) => issues.push({ path: `$.canvasActions[${index}]${field ? `.${field}` : ""}`, code, message });
    const resolveList = (index: number, field: "nodeIds", values: string[] | undefined, min: number, max = Infinity) => {
        const list = values || [];
        if (list.length < min) issue(index, field, "required", `${actions[index]!.action} 至少需要 ${min} 个节点`);
        if (list.length > max) issue(index, field, "invalid", `${actions[index]!.action} 只能操作 ${max} 个节点`);
        return list.flatMap((value, itemIndex) => {
            const id = resolveCanvasNodeRef(value, refs) || createdRef(value, createdIds);
            if (!id) {
                issues.push({ path: `$.canvasActions[${index}].${field}[${itemIndex}]`, code: "invalid", message: `节点 ${JSON.stringify(value)} 不在画布上：已有节点用 canvasSnapshot.nodes[].ref 里的短 ID；引用本轮 create_node 新建的节点请写 new-<该 create_node 在 canvasActions 中的下标>` });
                return [];
            }
            return [id];
        });
    };
    const resolveOne = (index: number, field: "fromNodeId" | "toNodeId", value: string | undefined) => {
        if (!value) {
            issue(index, field, "required", `${actions[index]!.action} 缺少 ${field}`);
            return undefined;
        }
        const id = resolveCanvasNodeRef(value, refs) || createdRef(value, createdIds);
        if (!id) issue(index, field, "invalid", `节点 ${JSON.stringify(value)} 不在画布上：已有节点用 canvasSnapshot.nodes[].ref 里的短 ID；引用本轮 create_node 新建的节点请写 new-<该 create_node 在 canvasActions 中的下标>`);
        return id;
    };

    actions.forEach((action, index) => {
        switch (action.action) {
            case "read_nodes": {
                for (const id of resolveList(index, "nodeIds", action.nodeIds, 1, 20)) {
                    const node = refs.nodes.get(id);
                    if (node) plan.readSummaries.push(readSummary(node));
                }
                break;
            }
            case "create_node": {
                if (!action.nodeType) issue(index, "nodeType", "required", "create_node 需要 nodeType");
                if (action.nodeType && action.nodeType !== "text" && action.content) issue(index, "content", "invalid", "只有 text 节点可以写 content；媒体请改用 deliverables 生成");
                const id = `agent-node-${runId}-${index}`;
                createdIds.set(index, id);
                plan.ops.push({
                    type: "add_node",
                    id,
                    nodeType: action.nodeType || "text",
                    title: action.title?.trim() || undefined,
                    ...(action.position ? { position: freeCreatePosition(action.position, action.nodeType || "text", occupied) } : {}),
                    metadata: { agentRunId: runId, agentCreated: true, ...(action.content ? { content: action.content, prompt: action.content } : {}) },
                });
                break;
            }
            case "update_node": {
                const [id] = resolveList(index, "nodeIds", action.nodeIds, 1, 1);
                if (!action.title?.trim() && action.content === undefined) issue(index, "", "required", "update_node 需要 title 或 content");
                const node = id ? refs.nodes.get(id) : undefined;
                if (node && action.content !== undefined && node.type !== "text") issue(index, "content", "invalid", `节点 ${node.ref} 是 ${node.type}，只有文本节点可以改 content；改图请用 deliverables 或 image_tool`);
                if (id) plan.ops.push({ type: "update_node", id, ...(action.title?.trim() ? { patch: { title: action.title.trim() } } : {}), ...(action.content !== undefined ? { metadata: { content: action.content, prompt: action.content } } : {}) });
                // 覆盖用户自己的、本轮没选中的节点正文：破坏性，和删除一样先请用户确认。
                if (id && node && !deleteNodes.some((item) => item.id === id) && updateNodeRisk({ node, changesContent: action.content !== undefined, selected: selected.has(id) }) === "destructive")
                    deleteNodes.push({ id, ref: node.ref, title: node.title || node.label || node.ref || id, type: node.type, action: "overwrite" });
                break;
            }
            case "delete_nodes": {
                const ids = resolveList(index, "nodeIds", action.nodeIds, 1, 50);
                const titles = action.confirmNodeTitles || [];
                if (titles.length !== (action.nodeIds || []).length) issue(index, "confirmNodeTitles", "required", "delete_nodes 必须为每个节点写出画布显示名称（confirmNodeTitles 与 nodeIds 一一对应）");
                ids.forEach((id, itemIndex) => {
                    const node = refs.nodes.get(id);
                    if (!node) return;
                    const expected = node.title || node.label || node.ref || id;
                    if (titles[itemIndex] !== undefined && titles[itemIndex]!.trim() !== expected) issues.push({ path: `$.canvasActions[${index}].confirmNodeTitles[${itemIndex}]`, code: "invalid", message: `节点 ${node.ref} 在画布上的名称是「${expected}」，不是「${titles[itemIndex]}」；请核对后再删除` });
                    deleteNodes.push({ id, ref: node.ref, title: expected, type: node.type, action: "delete" });
                });
                if (ids.length) plan.ops.push({ type: "delete_node", ids });
                break;
            }
            case "move_nodes": {
                const ids = resolveList(index, "nodeIds", action.nodeIds, 1, 50);
                if (!action.position) issue(index, "position", "required", "move_nodes 需要 position");
                if (action.position)
                    ids.forEach((id, itemIndex) => {
                        const node = refs.nodes.get(id);
                        const offset = itemIndex * ((node?.width || 320) + 40);
                        plan.ops.push({ type: "update_node", id, patch: { position: { x: Math.round(action.position!.x + offset), y: Math.round(action.position!.y) } } });
                    });
                break;
            }
            case "connect_nodes": {
                const from = resolveOne(index, "fromNodeId", action.fromNodeId);
                const to = resolveOne(index, "toNodeId", action.toNodeId);
                if (from && to && from === to) issue(index, "toNodeId", "invalid", "不能把节点连到自己");
                if (from && to && from !== to) plan.ops.push({ type: "connect_nodes", fromNodeId: from, toNodeId: to });
                break;
            }
            case "group_nodes": {
                const ids = resolveList(index, "nodeIds", action.nodeIds, 2, 100);
                if (ids.length >= 2) plan.ops.push({ type: "group_nodes", ids, groupId: `group-agent-${runId}-${index}`, ...(action.title?.trim() ? { groupName: action.title.trim() } : {}) });
                break;
            }
            case "arrange_nodes": {
                // nodeIds 为空 = 整理画布上全部可见节点（有短 ID 的节点；Agent 内部节点没有短 ID，不参与）。
                const all = !(action.nodeIds || []).length;
                const ids = all ? Array.from(refs.nodes.values()).filter((node) => node.ref).map((node) => node.id) : resolveList(index, "nodeIds", action.nodeIds, 2, 200);
                if (action.layout && !AGENT_ARRANGE_LAYOUTS.includes(action.layout)) issue(index, "layout", "enum", `不支持的版式 ${JSON.stringify(action.layout)}`);
                const targets = ids.flatMap((id) => (refs.nodes.has(id) ? [refs.nodes.get(id)!] : []));
                // 画布上不足 2 个节点时没有可整理的，直接忽略（不当作错误，免得为此多跑一轮修复）。本轮新产物由服务端自动排版。
                if (targets.length < 2) break;
                const connections = agentRunCanvasSnapshot(snapshot).connections;
                const linked = connections.some((edge) => ids.includes(edge.fromNodeId) && ids.includes(edge.toNodeId));
                const layout = action.layout && AGENT_ARRANGE_LAYOUTS.includes(action.layout) ? action.layout : linked ? "flow" : "grid";
                const positions = arrangeCanvasNodes(targets, connections, layout, action.position);
                for (const node of targets) {
                    const position = positions.get(node.id);
                    if (position && (position.x !== node.x || position.y !== node.y)) plan.ops.push({ type: "update_node", id: node.id, patch: { position } });
                }
                break;
            }
            case "image_tool": {
                const [id] = resolveList(index, "nodeIds", action.nodeIds, 1, 1);
                if (!action.tool) issue(index, "tool", "required", "image_tool 需要 tool");
                const node = id ? refs.nodes.get(id) : undefined;
                if (node && node.type !== "image" && node.type !== "panorama") issue(index, "nodeIds", "invalid", `节点 ${node.ref} 是 ${node.type}，图像工具只能用于图片节点`);
                if (node && !node.metadata.url && node.type === "image") issue(index, "nodeIds", "invalid", `图片节点 ${node.ref} 还没有图片内容`);
                if (id && action.tool) {
                    plan.imageTools.push({ tool: action.tool, nodeId: id });
                    plan.ops.push({ type: "run_image_tool", nodeId: id, tool: action.tool, ...(action.instruction?.trim() ? { instruction: action.instruction.trim() } : {}) });
                }
                break;
            }
            default:
                issue(index, "action", "enum", `不支持的画布操作 ${JSON.stringify((action as { action?: unknown }).action)}`);
        }
    });
    if (deleteNodes.length) plan.deleteConfirmation = { nodes: deleteNodes, digest: deleteConfirmationDigest(runId, deleteNodes) };
    return { issues, plan };
}

/** 允许 connect/group 引用同一批 create_node 新建的节点（写作 "new-<index>"）。 */
function createdRef(value: string, created: Map<number, string>) {
    const match = /^new-(\d+)$/u.exec(value.trim());
    return match ? created.get(Number(match[1])) : undefined;
}

function readSummary(node: AgentRunCanvasSnapshotNode) {
    const parts = [`${node.ref || node.id}${node.label ? `（@${node.label}）` : ""}「${node.title || "未命名"}」，类型 ${node.type}`];
    if (node.x !== undefined && node.y !== undefined) parts.push(`位置 (${node.x}, ${node.y})`);
    const content = cleanCanvasNodePrompt(node.metadata.content);
    if (content) parts.push(`内容：${content}`);
    else if (node.metadata.url) parts.push("包含媒体文件");
    return parts.join("；");
}

export function deleteConfirmationDigest(runId: string, nodes: AgentCanvasDeleteConfirmation["nodes"]) {
    // 只有删除时摘要与旧版一致；含覆盖时把操作类型一并绑定。
    const overwrite = nodes.some((node) => node.action === "overwrite");
    return createHash("sha256")
        .update(JSON.stringify([runId, nodes.map((node) => (overwrite ? [node.id, node.title, node.action || "delete"] : [node.id, node.title]))]))
        .digest("hex")
        .slice(0, 32);
}

export function deleteConfirmationText(confirmation: AgentCanvasDeleteConfirmation) {
    if (confirmation.nodes.some((node) => node.action === "overwrite")) return destructiveConfirmationText(confirmation.nodes.map((node) => ({ title: node.title, action: node.action || "delete" })));
    return `将删除 ${confirmation.nodes.length} 个节点：${confirmation.nodes.map((node) => `「${node.title}」`).join("、")}。删除后可用撤销恢复，确认后才会执行。`;
}

export const IMAGE_TOOL_LABELS: Record<AgentImageToolName, string> = {
    mask_edit: "局部重绘",
    remove_background: "消除背景",
    upscale: "放大/超分",
    multi_angle: "多角度",
    split_layers: "智能分层",
    reverse_prompt: "反推提示词",
};

const CREATE_NODE_GAP = 48;

/** create_node 的落点：与已有节点（及本批先建的节点）重叠时沿纵向往下挪到第一个空处；不重叠原样返回。会把结果记进 occupied。 */
export function freeCreatePosition(position: { x: number; y: number }, nodeType: string, occupied: Array<{ x: number; y: number; width: number; height: number }>) {
    const size = arrangeNodeSize({ id: "", type: nodeType });
    const rect = { x: Math.round(position.x), y: Math.round(position.y), ...size };
    for (let guard = 0; guard < 200; guard += 1) {
        const hit = occupied.find((item) => rect.x < item.x + item.width && rect.x + rect.width > item.x && rect.y < item.y + item.height && rect.y + rect.height > item.y);
        if (!hit) break;
        rect.y = Math.round(hit.y + hit.height + CREATE_NODE_GAP);
    }
    occupied.push(rect);
    return { x: rect.x, y: rect.y };
}
