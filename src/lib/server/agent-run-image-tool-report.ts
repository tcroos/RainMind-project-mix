/**
 * 画布图像工具（run_image_tool）结果回写。
 *
 * 图像工具由浏览器里的画布执行（消除背景、智能分层直接跑；局部重绘、高清放大、多角度要先弹窗等用户确认），
 * 以前失败只在浏览器弹一条 message.error，run 上什么都没留下：历史记录、重放、排障都看不到。现在浏览器把
 * 每个工具的结果回报到 `POST /api/agent/runs/:id/image-tool`，这里负责校验与合并进 run.imageToolResults。
 */
import { AGENT_IMAGE_TOOLS, type AgentImageToolName } from "./agent-plan-schema";
import type { AgentRun, AgentRunImageToolResult } from "./agent-run-store";

export const MAX_IMAGE_TOOL_RESULTS = 20;
const STATUSES = new Set<AgentRunImageToolResult["status"]>(["completed", "failed", "awaiting_user"]);

export type AgentImageToolReport = { nodeId: string; tool: AgentImageToolName; status: AgentRunImageToolResult["status"]; error?: string };

export function normalizeAgentImageToolReport(value: unknown): AgentImageToolReport | string {
    const body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const nodeId = typeof body.nodeId === "string" ? body.nodeId.trim().slice(0, 200) : "";
    const tool = typeof body.tool === "string" ? body.tool.trim() : "";
    const status = typeof body.status === "string" ? body.status.trim() : "";
    const error = typeof body.error === "string" ? body.error.trim().slice(0, 500) : "";
    if (!nodeId) return "缺少图像工具的节点标识";
    if (!(AGENT_IMAGE_TOOLS as readonly string[]).includes(tool)) return "不支持的图像工具";
    if (!STATUSES.has(status as AgentRunImageToolResult["status"])) return "图像工具状态无效";
    return { nodeId, tool: tool as AgentImageToolName, status: status as AgentRunImageToolResult["status"], ...(status === "failed" ? { error: error || "图像工具执行失败" } : {}) };
}

/** 同一节点同一工具只保留最新一条（awaiting_user → completed / failed 覆盖），整体最多保留最近 20 条。 */
export function mergeAgentImageToolResult(current: AgentRun["imageToolResults"], report: AgentImageToolReport, now = Date.now()): AgentRunImageToolResult[] {
    const rest = (current || []).filter((item) => !(item.nodeId === report.nodeId && item.tool === report.tool));
    return [...rest, { ...report, reportedAt: now }].slice(-MAX_IMAGE_TOOL_RESULTS);
}

/** run 是否计划过对该节点执行该工具：防止任意请求往 run 上写不相干的结果。 */
export function agentRunPlannedImageTool(run: Pick<AgentRun, "surface">, events: Array<{ type: string; data?: unknown }>, report: Pick<AgentImageToolReport, "nodeId" | "tool">) {
    if (run.surface !== "canvas") return false;
    return events.some((event) => {
        if (event.type !== "canvas.ops") return false;
        const ops = (event.data as { ops?: unknown } | undefined)?.ops;
        return Array.isArray(ops) && ops.some((op) => op && typeof op === "object" && (op as Record<string, unknown>).type === "run_image_tool" && (op as Record<string, unknown>).nodeId === report.nodeId && (op as Record<string, unknown>).tool === report.tool);
    });
}
