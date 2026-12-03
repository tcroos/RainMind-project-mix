import { renderToStaticMarkup } from "react-dom/server";
import { App } from "antd";
import { describe, expect, it, vi } from "vitest";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import { canvasAgentResultMedia } from "./canvas-agent-result-media";
import { AgentChatMessage } from "./canvas-agent-chat-ui";
import { canvasThemes } from "@/lib/canvas-theme";

const node = (patch: Partial<CanvasNodeData> & { metadata?: CanvasNodeData["metadata"] }): CanvasNodeData => ({ id: "n1", type: CanvasNodeType.Image, title: "海报 1", position: { x: 0, y: 0 }, width: 200, height: 200, ...patch }) as CanvasNodeData;

describe("canvasAgentResultMedia", () => {
    it("returns a preview for finished image/video nodes only", () => {
        expect(canvasAgentResultMedia(node({ metadata: { content: "https://cdn/x.png", status: "success" } }))).toEqual({ url: "https://cdn/x.png", type: "image", title: "海报 1" });
        expect(canvasAgentResultMedia(node({ type: CanvasNodeType.Video, metadata: { serverUrl: "/api/media/v.mp4" } }))?.type).toBe("video");
        expect(canvasAgentResultMedia(node({ metadata: { content: "", status: "loading" } }))).toBeUndefined();
        expect(canvasAgentResultMedia(node({ metadata: { content: "https://cdn/x.png", status: "error" } }))).toBeUndefined();
        expect(canvasAgentResultMedia(node({ type: CanvasNodeType.Text, metadata: { content: "hello" } }))).toBeUndefined();
        expect(canvasAgentResultMedia(undefined)).toBeUndefined();
    });
});

describe("AgentChatMessage result thumbnails", () => {
    it("renders a clickable thumbnail per finished result and keeps locate buttons for the rest", () => {
        const html = renderToStaticMarkup(
            <App>
                <AgentChatMessage
                    item={{ id: "m", role: "assistant", text: "生成结果：成功 2 项", detail: { nodeIds: ["a", "b", "c"], taskType: "image" } }}
                    theme={canvasThemes.light}
                    user={null}
                    onLocateNode={vi.fn()}
                    resolveResultMedia={(id) => (id === "c" ? undefined : { url: `https://cdn/${id}.png`, type: "image", title: id })}
                />
            </App>,
        );
        expect(html.match(/data-agent-result-thumb=/g)).toHaveLength(2);
        expect(html).toContain('data-agent-result-thumb="a"');
        expect(html).toContain("定位结果 1：a");
        expect(html).toContain(`aria-label="定位到画布结果"`);
    });
});
