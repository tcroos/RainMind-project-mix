import { describe, expect, it } from "vitest";
import { MAX_IMAGE_TOOL_RESULTS, agentRunPlannedImageTool, mergeAgentImageToolResult, normalizeAgentImageToolReport } from "./agent-run-image-tool-report";

describe("agent image tool report", () => {
    it("validates node, tool and status, and defaults a failure message", () => {
        expect(normalizeAgentImageToolReport({ nodeId: "n1", tool: "remove_background", status: "failed" })).toEqual({ nodeId: "n1", tool: "remove_background", status: "failed", error: "图像工具执行失败" });
        expect(normalizeAgentImageToolReport({ nodeId: "n1", tool: "upscale", status: "awaiting_user", error: "ignored" })).toEqual({ nodeId: "n1", tool: "upscale", status: "awaiting_user" });
        expect(normalizeAgentImageToolReport({ nodeId: "", tool: "upscale", status: "completed" })).toBe("缺少图像工具的节点标识");
        expect(normalizeAgentImageToolReport({ nodeId: "n1", tool: "rm -rf", status: "completed" })).toBe("不支持的图像工具");
        expect(normalizeAgentImageToolReport({ nodeId: "n1", tool: "upscale", status: "done" })).toBe("图像工具状态无效");
    });

    it("keeps the latest result per node and tool and caps the history", () => {
        const first = mergeAgentImageToolResult(undefined, { nodeId: "n1", tool: "upscale", status: "awaiting_user" }, 1);
        const second = mergeAgentImageToolResult(first, { nodeId: "n1", tool: "upscale", status: "failed", error: "超时" }, 2);
        expect(second).toEqual([{ nodeId: "n1", tool: "upscale", status: "failed", error: "超时", reportedAt: 2 }]);
        let many = second;
        for (let index = 0; index < 30; index += 1) many = mergeAgentImageToolResult(many, { nodeId: `n${index + 2}`, tool: "upscale", status: "completed" }, index + 3);
        expect(many).toHaveLength(MAX_IMAGE_TOOL_RESULTS);
        expect(many.at(-1)?.nodeId).toBe("n31");
    });

    it("only accepts reports for image tools the run actually planned on the canvas", () => {
        const events = [{ type: "canvas.ops", data: { ops: [{ type: "run_image_tool", nodeId: "n1", tool: "split_layers" }] } }];
        expect(agentRunPlannedImageTool({ surface: "canvas" }, events, { nodeId: "n1", tool: "split_layers" })).toBe(true);
        expect(agentRunPlannedImageTool({ surface: "canvas" }, events, { nodeId: "n2", tool: "split_layers" })).toBe(false);
        expect(agentRunPlannedImageTool({ surface: "chat" }, events, { nodeId: "n1", tool: "split_layers" })).toBe(false);
    });
});
