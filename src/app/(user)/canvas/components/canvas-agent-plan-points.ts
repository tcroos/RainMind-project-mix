import { requestCreditCost } from "@/constant/credits";
import type { CreativeAgentRun } from "@/services/api/creative";

type PlanPointConfig = Parameters<typeof requestCreditCost>[0];

/**
 * 报价卡里非视频项（图片/音频）的预计积分：公开 run 只带视频报价，图片按模型定价现算，
 * 与节点提示词面板同一套 requestCreditCost（含免费档、清晰度倍率、自定义渠道为 0）。
 * 视频项由服务端报价负责，这里不估；文本或缺模型的项返回 undefined（卡片显示「按实际」）。
 */
export function estimateCanvasPlanTaskPoints(tasks: CreativeAgentRun["tasks"], config: Omit<PlanPointConfig, "model" | "count" | "kind" | "quality">) {
    const points: Record<string, number | undefined> = {};
    for (const task of tasks) {
        if ((task.type !== "image" && task.type !== "audio") || !task.model) continue;
        points[task.id] = requestCreditCost({ ...config, kind: task.type, model: task.model, count: task.type === "image" ? task.count || 1 : 1, quality: task.type === "image" ? task.quality : undefined });
    }
    return points;
}
