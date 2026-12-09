import type { AgentRun } from "./agent-run-store";

export type VideoRequoteValues = Partial<Pick<AgentRun["tasks"][number], "model" | "seconds" | "ratio" | "quality">>;

/** 视频确认卡改参数的请求体校验：taskId 必填，model / seconds / ratio / quality 至少一项。 */
export function normalizeVideoRequotePatch(input: Record<string, unknown>):
    | { ok: true; taskId: string; values: VideoRequoteValues }
    | { ok: false; message: string } {
    const taskId = typeof input.taskId === "string" ? input.taskId.trim() : "";
    if (!taskId) return { ok: false, message: "缺少要修改的视频任务" };
    const values: VideoRequoteValues = {};
    if (input.model !== undefined) {
        if (typeof input.model !== "string" || !input.model.trim() || input.model.length > 120) return { ok: false, message: "视频模型无效" };
        values.model = input.model.trim();
    }
    if (input.seconds !== undefined) {
        const seconds = Number(input.seconds);
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) return { ok: false, message: "视频时长无效" };
        values.seconds = seconds;
    }
    if (input.ratio !== undefined) {
        if (typeof input.ratio !== "string" || !/^(auto|\d{1,2}:\d{1,2}|\d{2,5}x\d{2,5})$/u.test(input.ratio.trim())) return { ok: false, message: "画幅比例无效" };
        values.ratio = input.ratio.trim();
    }
    if (input.quality !== undefined) {
        if (typeof input.quality !== "string" || !/^[a-z0-9_-]{1,16}$/iu.test(input.quality.trim())) return { ok: false, message: "清晰度无效" };
        values.quality = input.quality.trim();
    }
    if (!Object.keys(values).length) return { ok: false, message: "没有需要修改的参数" };
    return { ok: true, taskId, values };
}

