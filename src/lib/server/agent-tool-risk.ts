/**
 * 画布 Agent 工具的风险分级：
 * - safe（自动执行）：只读（read_canvas / read_nodes / view_*）、提问、排版与结构（新建 / 移动 / 连线 / 编组 / 整理）、文本撰写；
 * - costly（计价）：图片 / 视频 / 音频生成、画布图像工具——走原有报价确认流程；会话打开「自动执行」且本轮计价合计不超过阈值时直接执行；
 * - destructive（破坏性）：删除节点、覆盖用户自己节点的内容——始终弹确认卡，逐个列出受影响的节点，「自动执行」不豁免。
 *
 * 「用户自己的节点」= 不是 Agent 产出的节点（快照 metadata.agentCreated 为假）。本轮用户明确选中的节点被改写属于用户指定的编辑，
 * 不算误伤，不弹确认（删除除外：删除始终确认）。
 */
import type { AgentRunCanvasSnapshotNode } from "./agent-run-canvas-snapshot";
import type { AgentRunRiskPolicy, AgentRunTask } from "./agent-run-store";

export type AgentToolRisk = "safe" | "costly" | "destructive";

export const AGENT_TOOL_RISK: Readonly<Record<string, AgentToolRisk>> = {
    // 规划只读工具 / 交互
    read_canvas: "safe",
    read_nodes: "safe",
    view_images: "safe",
    view_media: "safe",
    ask_user: "safe",
    // 画布结构操作（canvasActions）
    create_node: "safe",
    update_node: "safe",
    move_nodes: "safe",
    connect_nodes: "safe",
    group_nodes: "safe",
    arrange_nodes: "safe",
    image_tool: "costly",
    delete_nodes: "destructive",
    // 生成产物（deliverables）
    generate_text: "safe",
    generate_image: "costly",
    generate_video: "costly",
    generate_audio: "costly",
};

const RISK_ORDER: Record<AgentToolRisk, number> = { safe: 0, costly: 1, destructive: 2 };

export function agentToolRisk(name: string): AgentToolRisk {
    return AGENT_TOOL_RISK[name] ?? "costly";
}

export function maxRisk(...risks: AgentToolRisk[]): AgentToolRisk {
    return risks.reduce<AgentToolRisk>((highest, risk) => (RISK_ORDER[risk] > RISK_ORDER[highest] ? risk : highest), "safe");
}

export function deliverableRisk(type: AgentRunTask["type"]): AgentToolRisk {
    return agentToolRisk(`generate_${type}`);
}

/** 节点是不是用户自己的（不是 Agent 产出的）。 */
export function isUserOwnedNode(node: Pick<AgentRunCanvasSnapshotNode, "metadata"> | undefined) {
    return Boolean(node) && !node!.metadata.agentCreated;
}

/**
 * update_node 的实际风险：改用户自己、且本轮没被选中的节点的正文 = 覆盖（destructive）；改标题、改 Agent 产出的节点、改选中节点 = safe。
 */
export function updateNodeRisk(input: { node: AgentRunCanvasSnapshotNode | undefined; changesContent: boolean; selected: boolean }): AgentToolRisk {
    if (!input.changesContent || input.selected || !isUserOwnedNode(input.node)) return "safe";
    return "destructive";
}

export type DestructiveNode = { id: string; ref?: string; title: string; type: string; action: "delete" | "overwrite" };

/**
 * 文本任务原位改写用户自己的、本轮未选中的文本节点（targetNodeId）= 覆盖：返回需要确认的节点。
 * 媒体任务的 targetNodeId 只是「基于它新建」，不覆盖原节点。
 */
export function taskOverwriteTargets(tasks: ReadonlyArray<Pick<AgentRunTask, "type" | "targetNodeId">>, nodes: ReadonlyMap<string, AgentRunCanvasSnapshotNode>, selected: ReadonlySet<string>): DestructiveNode[] {
    const seen = new Set<string>();
    return tasks.flatMap((task) => {
        if (task.type !== "text" || !task.targetNodeId || selected.has(task.targetNodeId) || seen.has(task.targetNodeId)) return [];
        const node = nodes.get(task.targetNodeId);
        if (!node || node.type !== "text" || !isUserOwnedNode(node)) return [];
        seen.add(task.targetNodeId);
        return [{ id: node.id, ...(node.ref ? { ref: node.ref } : {}), title: node.title || node.label || node.ref || node.id, type: node.type, action: "overwrite" as const }];
    });
}

/**
 * 计价任务能否免确认直接执行：会话打开「自动执行」、本轮没有破坏性操作、计价合计不超过阈值。
 * totalPoints 未知（报价缺失）时不自动执行。
 */
export function costlyAutoApproved(policy: AgentRunRiskPolicy | undefined, totalPoints: number | undefined, hasDestructive: boolean) {
    if (!policy?.autoExecuteCostly || hasDestructive) return false;
    if (totalPoints === undefined || !Number.isFinite(totalPoints) || totalPoints < 0) return false;
    return totalPoints <= policy.maxAutoPoints;
}

/** 风险确认卡的说明文字：分别写出删除与覆盖的节点。 */
export function destructiveConfirmationText(nodes: ReadonlyArray<Pick<DestructiveNode, "title" | "action">>) {
    const deleted = nodes.filter((node) => node.action !== "overwrite");
    const overwritten = nodes.filter((node) => node.action === "overwrite");
    const parts = [
        deleted.length ? `将删除 ${deleted.length} 个节点：${deleted.map((node) => `「${node.title}」`).join("、")}` : "",
        overwritten.length ? `将覆盖 ${overwritten.length} 个你自己的节点的内容：${overwritten.map((node) => `「${node.title}」`).join("、")}` : "",
    ].filter(Boolean);
    return `${parts.join("；")}。可用撤销恢复，确认后才会执行。`;
}
