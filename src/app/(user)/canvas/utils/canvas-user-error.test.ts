import { describe, expect, it } from "vitest";

import { CANVAS_REVIEW_DEFAULT_MESSAGE, CANVAS_USER_ERROR_MESSAGES, canvasBatchFailureNotice, canvasErrorReportText, classifyCanvasError, describeCanvasError, describeCanvasReviewReason } from "./canvas-user-error";

describe("classifyCanvasError", () => {
    it.each([
        ["Failed to fetch", "network"],
        ["TypeError: NetworkError when attempting to fetch resource.", "network"],
        ["Load failed", "network"],
        ["积分不足，当前余额 0，需要 2", "insufficient_points"],
        ["Your request was rejected as a result of our safety system (content_policy_violation)", "moderation"],
        ["内容政策审核未通过", "moderation"],
        ["参考图读取失败，请重新上传参考图", "reference"],
        ["读取参考素材失败", "reference"],
        ["生成接口响应超时，请稍后重试或检查模型服务。", "timeout"],
        ["请求过于频繁，请稍后重试", "rate_limit"],
        ["当前模型暂不可用，请联系管理员", "model_unavailable"],
        ["生成渠道暂时无法连接，请稍后重试或联系管理员。", "model_unavailable"],
        ["上游提交结果不确定，未取得可查询的任务 ID；为避免重复生成和扣费，系统已停止自动重试。", "submission_unknown"],
        ["mock image failure (400): 模拟上游失败", "upstream"],
        ["上游服务暂时不可用，请稍后重试", "upstream"],
        ["图片尺寸参数无效", "invalid_input"],
        ["", "unknown"],
    ])("%s → %s", (raw, category) => {
        expect(classifyCanvasError(raw)).toBe(category);
    });

    it("参考图读取超时算参考图问题，不是普通超时", () => {
        expect(classifyCanvasError("参考图读取超时")).toBe("reference");
    });
});

describe("describeCanvasError", () => {
    it("原始上游报错换成人话，原文进详情", () => {
        const error = describeCanvasError("mock image failure (400): 模拟上游失败");
        expect(error.message).toBe(CANVAS_USER_ERROR_MESSAGES.upstream);
        expect(error.message).not.toMatch(/mock|400|上游/);
        expect(error.raw).toBe("mock image failure (400): 模拟上游失败");
        expect(error.hasDetails).toBe(true);
    });

    it("Failed to fetch → 网络中断", () => {
        const error = describeCanvasError("Failed to fetch");
        expect(error.message).toBe("网络连接中断，请检查网络后重试");
        expect(error.hasDetails).toBe(true);
    });

    it("「上游提交结果不确定」不再出现上游/任务 ID 字样", () => {
        const error = describeCanvasError("上游提交结果不确定，未取得可查询的任务 ID；为避免重复生成和扣费，系统已停止自动重试。");
        expect(error.category).toBe("submission_unknown");
        expect(error.message).not.toMatch(/上游|任务\s*ID/);
    });

    it("已经是用户语言的具体原文原样保留，没有多余详情", () => {
        const raw = "参考素材过大，生成未开始。请减少参考图数量或压缩后重试。";
        const error = describeCanvasError(raw);
        expect(error.message).toBe(raw);
        expect(error.hasDetails).toBe(false);
        expect(describeCanvasError("积分不足，当前余额 0，需要 2").message).toBe("积分不足，当前余额 0，需要 2");
    });

    it("英文审核报错给固定文案", () => {
        expect(describeCanvasError("Your request was rejected as a result of our safety system").message).toBe(CANVAS_USER_ERROR_MESSAGES.moderation);
    });

    it("无法归类的英文报错不直出", () => {
        const error = describeCanvasError("TypeError: Cannot read properties of undefined (reading 'url')");
        expect(error.message).toBe(CANVAS_USER_ERROR_MESSAGES.unknown);
        expect(error.hasDetails).toBe(true);
    });

    it("空错误用调用方给的兜底", () => {
        expect(describeCanvasError(undefined, "视频生成失败").message).toBe("视频生成失败");
    });
});

describe("canvasErrorReportText", () => {
    it("包含用户文案、原始信息和任务 ID", () => {
        const text = canvasErrorReportText(describeCanvasError("Failed to fetch"), "task-1");
        expect(text).toContain("网络连接中断");
        expect(text).toContain("原始信息：Failed to fetch");
        expect(text).toContain("任务 ID：task-1");
    });
});

describe("canvasBatchFailureNotice", () => {
    it("单张失败不说「全部」，并带上原因", () => {
        const notice = canvasBatchFailureNotice(1, 1, 0, "mock image failure (400): 模拟上游失败");
        expect(notice).toBe(`图片生成失败：${CANVAS_USER_ERROR_MESSAGES.upstream}`);
        expect(notice).not.toMatch(/全部|mock/);
    });

    it("部分失败说明完成了几张", () => {
        expect(canvasBatchFailureNotice(4, 1, 3)).toBe("1 张图片生成失败，其余 3 张已完成");
    });

    it("没有失败不提示", () => {
        expect(canvasBatchFailureNotice(2, 0, 2)).toBeNull();
    });
});

describe("describeCanvasReviewReason", () => {
    it("待确认原因不套失败文案，术语收进详情", () => {
        const reason = describeCanvasReviewReason("上游创建状态待确认");
        expect(reason.message).toBe(CANVAS_REVIEW_DEFAULT_MESSAGE);
        expect(reason.hasDetails).toBe(true);
    });

    it("提交结果不确定给出不会重复扣费的说明", () => {
        expect(describeCanvasReviewReason("上游提交结果不确定，未取得可查询的任务 ID；为避免重复生成和扣费，系统已停止自动重试。").message).toBe(CANVAS_USER_ERROR_MESSAGES.submission_unknown);
    });

    it("用户语言的原因原样保留", () => {
        expect(describeCanvasReviewReason("视频仍在后台生成，系统会继续查询").message).toBe("视频仍在后台生成，系统会继续查询");
    });
});
