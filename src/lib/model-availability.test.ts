import { afterEach, describe, expect, it, vi } from "vitest";

import { ModelUnavailableError, isModelUnavailableMessage, modelUnavailableMessage, userFacingModelMessage } from "./model-availability";

describe("没有可用模型的用户文案", () => {
    afterEach(() => vi.restoreAllMocks());

    it("用户文案不含后台运维用语", () => {
        expect(modelUnavailableMessage("text")).toBe("暂时没有可用的文本模型，请稍后再试或联系管理员");
        expect(modelUnavailableMessage()).toBe("暂时没有可用的模型，请稍后再试或联系管理员");
        expect(modelUnavailableMessage("video")).not.toMatch(/后台|逻辑模型|渠道/);
    });

    it("新旧两种说法都能识别，旧说法被换成用户语言", () => {
        expect(isModelUnavailableMessage("后台尚未配置可用的默认文本模型")).toBe(true);
        expect(isModelUnavailableMessage("该档位暂无模型，可在后台 → 逻辑模型挂载")).toBe(true);
        expect(isModelUnavailableMessage(modelUnavailableMessage("image"))).toBe(true);
        expect(isModelUnavailableMessage("积分不足")).toBe(false);
        expect(userFacingModelMessage("后台尚未配置可用的默认视频模型")).toBe("暂时没有可用的视频模型，请稍后再试或联系管理员");
        expect(userFacingModelMessage("积分不足")).toBe("积分不足");
    });

    it("服务端错误给用户看用户文案，原始运维信息进日志", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const error = new ModelUnavailableError("text", "后台尚未配置可用的默认文本模型");
        expect(error.message).toBe("暂时没有可用的文本模型，请稍后再试或联系管理员");
        expect(error.adminDetail).toBe("后台尚未配置可用的默认文本模型");
        expect(warn).toHaveBeenCalledWith("[model-unavailable] 后台尚未配置可用的默认文本模型");
    });
});
