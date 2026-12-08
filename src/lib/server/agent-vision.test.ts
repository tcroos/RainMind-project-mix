import { describe, expect, it, vi } from "vitest";

import { agentModelSupportsVision, agentModelVisionSupport, extractVideoKeyframes, isModelReachableUrl, keyframeTimes, loadVisionImage, preferredMediaUrl } from "./agent-vision";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(16)]);

function response(body: Buffer, type = "") {
    return new Response(new Uint8Array(body), { status: 200, headers: type ? { "content-type": type } : {} });
}

const passthrough = async (dataUrl: string) => dataUrl.replace(/^data:image\/[a-z]+;/u, "data:image/jpeg;");

describe("看图能力判断", () => {
    it("渠道模型配置优先，其次环境变量，再按模型名推断；推断不出时按能看图处理", () => {
        expect(agentModelVisionSupport({ upstreamModel: "deepseek-v4.1-flash" })).toEqual({ supported: false, source: "name" });
        expect(agentModelVisionSupport({ upstreamModel: "gpt-4o-mini" })).toEqual({ supported: true, source: "name" });
        expect(agentModelVisionSupport({ upstreamModel: "qwen2.5-vl-72b-instruct" }).supported).toBe(true);
        expect(agentModelVisionSupport({ upstreamModel: "deepseek-vl2" }).supported).toBe(true);
        expect(agentModelVisionSupport({ upstreamModel: "my-house-model" })).toEqual({ supported: true, source: "default" });
        expect(agentModelVisionSupport({ upstreamModel: "deepseek-v4.1-flash" }, { AGENT_VISION_MODELS: "deepseek-v4" })).toEqual({ supported: true, source: "env" });
        expect(agentModelVisionSupport({ upstreamModel: "gpt-4o" }, { AGENT_TEXT_ONLY_MODELS: "gpt-4o" })).toEqual({ supported: false, source: "env" });
        const channel = { advancedConfig: { supportsImageInput: false } } as never;
        expect(agentModelVisionSupport({ upstreamModel: "gpt-4o", channel })).toEqual({ supported: false, source: "config" });
        expect(agentModelSupportsVision(undefined)).toBe(false);
    });
});

describe("取图", () => {
    it("公网 https 原样返回；本地 / 内网 / 测试桩 http 地址取回后内联为 base64", async () => {
        expect(isModelReachableUrl("https://cdn.example.com/a.png")).toBe(true);
        expect(isModelReachableUrl("http://cdn.example.com/a.png")).toBe(false);
        expect(isModelReachableUrl("https://127.0.0.1:4010/a.png")).toBe(false);
        expect(isModelReachableUrl("https://192.168.1.4/a.png")).toBe(false);
        expect(isModelReachableUrl("https://localhost/a.png")).toBe(false);

        const fetchExternal = vi.fn(async () => response(PNG, "image/png"));
        expect(await loadVisionImage("https://cdn.example.com/a.png", "http://app", "", { fetchExternal, downscale: passthrough })).toBe("https://cdn.example.com/a.png");
        expect(fetchExternal).not.toHaveBeenCalled();

        const inlined = await loadVisionImage("http://127.0.0.1:4010/fixture/a.png", "http://app", "", { fetchExternal, downscale: passthrough });
        expect(inlined).toBe(`data:image/jpeg;base64,${PNG.toString("base64")}`);
        expect(fetchExternal).toHaveBeenCalledTimes(1);

        // inline=true 时公网地址也取回内联（复盘 / 自检要确保模型真的看到图）。
        expect(await loadVisionImage("https://cdn.example.com/a.png", "http://app", "", { fetchExternal, downscale: passthrough, inline: true })).toMatch(/^data:image\/jpeg;base64,/u);
    });

    it("站内 /api/ 地址带会话取回；不是图片、取回失败时返回空串（该图不附）", async () => {
        const fetchInternal = vi.fn(async (_url: string, init: { headers?: Record<string, string> }) => {
            expect(init.headers?.cookie).toBe("sid=1");
            return response(PNG);
        });
        expect(await loadVisionImage("/api/generation-log-assets/a", "http://app", "sid=1", { fetchInternal, downscale: passthrough })).toMatch(/^data:image\/jpeg;base64,/u);
        expect(fetchInternal.mock.calls[0]![0]).toBe("http://app/api/generation-log-assets/a");
        expect(await loadVisionImage("http://127.0.0.1/a.txt", "http://app", "", { fetchExternal: async () => response(Buffer.from("hello"), "text/plain"), downscale: passthrough })).toBe("");
        expect(await loadVisionImage("http://127.0.0.1/a.png", "http://app", "", { fetchExternal: async () => new Response("x", { status: 404 }), downscale: passthrough })).toBe("");
        expect(await loadVisionImage("ftp://x/a.png", "http://app", "", { downscale: passthrough })).toBe("");
    });
});

describe("视频关键帧", () => {
    it("首 / 中 / 尾时间点均匀分布；取不到时长只取首帧", () => {
        expect(keyframeTimes(10, 3)).toEqual([0.1, 4.95, 9.8]);
        expect(keyframeTimes(undefined, 3)).toEqual([0]);
        expect(keyframeTimes(4, 1)).toEqual([0.1]);
    });

    it("有 ffmpeg 时按时长取 3 帧", async () => {
        const grabFrame = vi.fn(async (_file: string, seconds: number) => Buffer.from(`frame-${seconds}`));
        const result = await extractVideoKeyframes(
            { videoUrl: "http://127.0.0.1:4010/v.mp4", posterUrls: ["http://127.0.0.1:4010/p.png"], origin: "http://app", cookie: "" },
            { ffmpegAvailable: async () => true, fetchExternal: async () => response(MP4, "video/mp4"), probeDuration: async () => 6, grabFrame, downscale: async (dataUrl) => dataUrl },
        );
        expect(result.source).toBe("ffmpeg");
        expect(result.frames).toHaveLength(3);
        expect(grabFrame.mock.calls.map((call) => call[1])).toEqual([0.1, 2.95, 5.8]);
    });

    it("没有 ffmpeg（或取帧失败）时退回封面；都没有时返回 none", async () => {
        const fetchExternal = vi.fn(async (url: string) => (url.endsWith(".png") ? response(PNG, "image/png") : response(MP4, "video/mp4")));
        const poster = await extractVideoKeyframes({ videoUrl: "http://127.0.0.1/v.mp4", posterUrls: ["http://127.0.0.1/p.png"], origin: "http://app", cookie: "" }, { ffmpegAvailable: async () => false, fetchExternal, downscale: passthrough });
        expect(poster.source).toBe("poster");
        expect(poster.frames).toHaveLength(1);
        const failedGrab = await extractVideoKeyframes(
            { videoUrl: "http://127.0.0.1/v.mp4", posterUrls: ["http://127.0.0.1/p.png"], origin: "http://app", cookie: "" },
            { ffmpegAvailable: async () => true, fetchExternal, probeDuration: async () => 4, grabFrame: async () => Promise.reject(new Error("bad")), downscale: passthrough },
        );
        expect(failedGrab.source).toBe("poster");
        expect(await extractVideoKeyframes({ videoUrl: undefined, posterUrls: [], origin: "http://app", cookie: "" }, { ffmpegAvailable: async () => false })).toEqual({ frames: [], source: "none" });
    });

    it("结果条目优先站内持久地址，其次 https、http", () => {
        expect(preferredMediaUrl({ url: "http://127.0.0.1/a.png", remoteUrl: "https://cdn/a.png", serverUrl: "/api/x" })).toBe("/api/x");
        expect(preferredMediaUrl({ url: "http://127.0.0.1/a.png", remoteUrl: "https://cdn/a.png" })).toBe("https://cdn/a.png");
        expect(preferredMediaUrl({ url: "http://127.0.0.1/a.png" })).toBe("http://127.0.0.1/a.png");
    });
});
