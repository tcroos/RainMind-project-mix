import { describe, expect, it } from "vitest";
import { formatAgentMessageText, friendlyAgentError } from "@/components/agent/agent-message-format";

describe("Canvas Agent 消息清理", () => {
    it("hides upstream JSON errors", () => {
        expect(formatAgentMessageText('{"error":{"message":"not available","code":"convert_request_failed"}}')).toBe("当前模型暂不可用，请切换模型或稍后重试。");
        expect(formatAgentMessageText('{"error":{"message":"/backend-api/conversation failed: status=422, body="}}')).toBe("当前请求参数不被模型支持，请检查模型与生成参数。");
        expect(formatAgentMessageText("<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>")).toBe("当前模型暂不可用，请切换模型或稍后重试。");
    });

    it("maps Relay request-body memory protection without changing ordinary errors", () => {
        expect(friendlyAgentError("Relay request body memory protection: request body exceeds configured memory limit")).toBe("参考素材过大，生成未开始。请减少参考图数量或压缩后重试。");
        expect(friendlyAgentError("Relay 请求体内存保护")).toBe("参考素材过大，生成未开始。请减少参考图数量或压缩后重试。");
        expect(friendlyAgentError({ error: { message: "Relay 请求体内存保护" }, request_id: "req-real" })).toContain("request_id: req-real");
        expect(friendlyAgentError("Relay 请求体内存保护 request_id=not-structured")).not.toContain("not-structured");
        expect(formatAgentMessageText(JSON.stringify({ error: { message: "Relay 请求体内存保护" }, request_id: "req-json" }))).toContain("request_id: req-json");
        expect(friendlyAgentError("普通错误")).toBe("普通错误");
    });

    it("shows actionable point errors from provider-safe JSON envelopes", () => {
        expect(formatAgentMessageText('{"error":"积分不足，当前余额 0，需要 1"}')).toBe("积分不足");
        expect(friendlyAgentError('{"error":{"message":"积分不足，当前余额 2，需要 3"}}')).toBe("积分不足");
    });

    it("shows a safe fix for protocol mismatches", () => {
        expect(formatAgentMessageText('{"error":{"message":"MetaJing video requests must use application/json"}}')).toBe("当前视频模型的接口配置有误，暂时无法生成，请换一个模型或联系管理员。");
    });

    it("replaces legacy task internals", () => {
        expect(formatAgentMessageText("正在执行任务 task-0（第 3 次）…")).toBe("正在执行创作任务…");
        expect(friendlyAgentError("任务依赖无法继续执行")).toBe("部分创作任务未能完成，请调整需求后重试。");
    });

    it("collapses legacy text-only completion messages to the actual result", () => {
        expect(formatAgentMessageText("已完成 1 个创作任务。\n\n「品牌口号」已完成：\n**声创未来**\n\n- 很长的解释")).toBe("声创未来");
    });

    it("hides legacy per-task media completion lines", () => {
        expect(formatAgentMessageText("已完成 3 个创作任务。\n\n「肖像版」已生成。\n\n「生活方式版」已生成。\n\n「电影感版」已生成。")).toBe("已完成 3 个创作任务。");
    });

    it("removes historical planning details from visible chat", () => {
        expect(formatAgentMessageText("我会直接调整当前画面。\n\n我的选择：\n- 模型：gpt-image\n\n已安排 1 个任务")).toBe("我会直接调整当前画面。");
    });

    it("Agent 计划无效不被「参数无效」规则误判成渠道拒绝", () => {
        for (const raw of ["模型返回的任务参数无效", "模型返回的项目交接参数无效", "模型返回的创作计划无效"]) {
            expect(friendlyAgentError(raw)).toBe("Agent 这次没能整理出可执行的创作计划，请重试或换个说法。");
            expect(friendlyAgentError(new Error(raw))).not.toContain("渠道");
            expect(formatAgentMessageText(JSON.stringify({ error: raw }))).toBe("Agent 这次没能整理出可执行的创作计划，请重试或换个说法。");
        }
    });

    it("本地参数错误保留原文，不甩锅给渠道/管理员", () => {
        expect(friendlyAgentError("图片尺寸参数无效")).toBe("图片尺寸参数无效");
        expect(friendlyAgentError("视频计费参数无效")).toBe("视频计费参数无效");
    });

    it("真正的渠道参数错误仍然提示管理员核对", () => {
        expect(friendlyAgentError("invalid parameter: size")).toBe("当前渠道拒绝了请求参数，请管理员核对所选协议与模型能力。");
        expect(friendlyAgentError("上游返回：参数无效")).toBe("当前渠道拒绝了请求参数，请管理员核对所选协议与模型能力。");
    });

    it("租约失效换成用户能懂的话", () => {
        expect(friendlyAgentError("任务租约已失效，旧执行器不能提交或退款")).toBe("这次运行中断了，请重试。");
    });

    it("后端新的计划无效文案原样展示（含退款说明）", () => {
        const text = "Agent 这次没能整理出可执行的创作计划（模型输出的计划格式不对），本次规划费用已退回，请重试或换个说法";
        expect(friendlyAgentError(text)).toBe(text);
    });
});
