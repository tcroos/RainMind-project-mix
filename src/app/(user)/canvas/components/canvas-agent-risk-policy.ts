import { CREATIVE_RUN_MAX_AUTO_POINTS, normalizeCreativeRunRiskPolicy, type CreativeRunRiskPolicy } from "@/lib/creative-runtime-contract";

/**
 * 每个对话的「自动执行」：打开后，计价生成（图片 / 视频报价）合计不超过阈值时 Agent 直接开始生成，不再停下来等报价确认。
 * 删除节点、覆盖你自己的节点等破坏性操作不受影响，始终弹确认卡。
 */
export const CANVAS_AGENT_AUTO_POINTS_PRESETS = [20, 50, 100, 300] as const;
export const CANVAS_AGENT_DEFAULT_AUTO_POINTS = 50;

export function canvasAgentRiskPolicy(value: unknown): CreativeRunRiskPolicy {
    return normalizeCreativeRunRiskPolicy(value) || { autoExecuteCostly: false, maxAutoPoints: CANVAS_AGENT_DEFAULT_AUTO_POINTS };
}

/** 发给服务端的风险策略：关闭时不带（服务端默认每次报价都确认）。 */
export function canvasAgentRunRiskPolicy(value: unknown): CreativeRunRiskPolicy | undefined {
    const policy = canvasAgentRiskPolicy(value);
    return policy.autoExecuteCostly ? policy : undefined;
}

export function updateCanvasAgentRiskPolicy(current: unknown, patch: Partial<CreativeRunRiskPolicy>): CreativeRunRiskPolicy {
    const base = canvasAgentRiskPolicy(current);
    const points = patch.maxAutoPoints === undefined ? base.maxAutoPoints : Number(patch.maxAutoPoints);
    return { autoExecuteCostly: patch.autoExecuteCostly ?? base.autoExecuteCostly, maxAutoPoints: Number.isFinite(points) ? Math.min(CREATIVE_RUN_MAX_AUTO_POINTS, Math.max(0, Math.round(points))) : base.maxAutoPoints };
}

/** 工具行按钮上的短文案：关闭时只显示闪电图标（空串），打开时显示阈值点数（工具行很窄，完整说明在提示与弹层里）。 */
export function canvasAgentRiskPolicyLabel(value: unknown) {
    const policy = canvasAgentRiskPolicy(value);
    return policy.autoExecuteCostly ? `≤${policy.maxAutoPoints}` : "";
}
