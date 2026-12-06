import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/logical-model-router", () => ({
    resolveLogicalModelCandidates: () => [{ channel: { id: "ch-1", apiFormat: "openai" }, upstreamModel: "deepseek-x", logicalModelId: "text-default" }],
}));

import { TextPlanningRequestError, type StructuredTextRequest } from "@/lib/server/text-planning-runtime";
import type { AgentRun } from "./agent-run-store";
import { agentReflectionEnabled, createJsonStringFieldStreamer, parseAgentReflection, reflectionInput, runAgentReflection } from "./agent-run-reflection";

const settings = { defaultModels: { textModel: "text-default" } } as unknown as Parameters<typeof runAgentReflection>[0]["settings"];

function run(overrides: Partial<AgentRun> = {}): AgentRun {
    return {
        id: "run-1",
        userId: "user-1",
        surface: "canvas",
        prompt: "画一张赛博朋克风格的猫，再写一段配文",
        tasks: [
            { id: "t1", title: "赛博朋克猫", type: "image", status: "completed", prompt: "霓虹灯下的猫", result: { url: "/api/generation-log-assets/cat.png" }, dependencies: [], attempts: 1, count: 1 },
            { id: "t2", title: "配文", type: "text", status: "completed", prompt: "写配文", result: { content: "霓虹深处，一只猫守着整座城。" }, dependencies: [], attempts: 1, count: 1 },
        ],
        ...overrides,
    } as unknown as AgentRun;
}

function okResponse(args: string, pointsCost = 0.5) {
    return { arguments: args, headers: new Headers({ "x-vozeb-pro-points-cost": String(pointsCost), "x-vozeb-pro-points-record-id": "rec-1" }), protocol: "chat" as const, elapsedMs: 10, transport: "stream" as const };
}

describe("执行后复盘发言", () => {
    beforeEach(() => vi.stubEnv("AGENT_REFLECTION", "1"));
    afterEach(() => vi.unstubAllEnvs());

    it("AGENT_REFLECTION=0 关闭；单测环境默认关闭", () => {
        expect(agentReflectionEnabled({ AGENT_REFLECTION: "0" })).toBe(false);
        expect(agentReflectionEnabled({ VITEST: "true" })).toBe(false);
        expect(agentReflectionEnabled({ VITEST: "true", AGENT_REFLECTION: "1" })).toBe(true);
        expect(agentReflectionEnabled({})).toBe(true);
    });

    it("把 message 字段边到达边解码（跨块转义 / \\uXXXX），其它字段忽略", () => {
        const out: string[] = [];
        const streamer = createJsonStringFieldStreamer("message", (delta) => out.push(delta));
        ['{"sugg', 'estions":["x"],"mes', 'sage" : "第一句\\', 'n第二\\u4e', "0a句\\\"引号\\\"", '","other":"不要"}'].forEach((chunk) => streamer.push(chunk));
        expect(out.join("")).toBe('第一句\n第二上句"引号"');
    });

    it("parseAgentReflection：消息必填，建议去重、截断、最多 3 条", () => {
        expect(parseAgentReflection("not json")).toBeUndefined();
        expect(parseAgentReflection(JSON.stringify({ message: " ", suggestions: [] }))).toBeUndefined();
        expect(parseAgentReflection(JSON.stringify({ message: "好", suggestions: ["再画一张", "再画一张", "a", "换成侧脸", "加上文字", "第四条"] }))).toEqual({ message: "好", suggestions: ["再画一张", "换成侧脸", "加上文字"] });
    });

    it("复盘输入：文本给原文、图片按顺序附图、失败任务写明原因", async () => {
        const failed = run();
        failed.tasks.push({ id: "t3", title: "短视频", type: "video", status: "failed", error: "上游超时", dependencies: [], attempts: 1, count: 1 } as unknown as AgentRun["tasks"][number]);
        const { text, images } = await reflectionInput(failed, "http://x", "", async (url) => `data:image/jpeg;base64,${Buffer.from(url).toString("base64")}`);
        expect(images).toHaveLength(1);
        expect(text).toContain("霓虹深处，一只猫守着整座城。");
        expect(text).toContain("对应附图第 1 张");
        expect(text).toContain("失败：上游超时");
    });

    it("成功：started → 流式正文（id=reflection）→ completed(suggestions)，返回发言与计费", async () => {
        const events: Array<{ type: string; data?: unknown }> = [];
        const request = vi.fn(async (input: StructuredTextRequest) => {
            const args = JSON.stringify({ message: "我画了一只霓虹猫，并配了一句文案。构图偏满，可以留白。", suggestions: ["把猫改成侧脸再画一张", "配文改成英文"] });
            for (let index = 0; index < args.length; index += 7) input.onArgumentsDelta?.(args.slice(index, index + 7));
            return okResponse(args);
        });
        const refund = vi.fn(async () => undefined);
        const result = await runAgentReflection({ run: run(), origin: "http://x", cookie: "c", settings, emit: async (event) => void events.push(event) }, { request, refund, loadImage: async () => "data:image/jpeg;base64,AAAA" });
        expect(result?.message).toContain("霓虹猫");
        expect(result?.suggestions).toEqual(["把猫改成侧脸再画一张", "配文改成英文"]);
        expect(refund).not.toHaveBeenCalled();
        const call = request.mock.calls[0]![0];
        expect(call.allowRepair).toBe(false);
        expect(call.messages.at(-1)?.images).toEqual(["data:image/jpeg;base64,AAAA"]);
        expect(new Headers(call.headers).get("idempotency-key")).toContain("agent-reflection");
        expect(events[0]).toEqual({ type: "run.reflection.started" });
        expect(events.filter((event) => event.type === "run.agent.text").map((event) => (event.data as { text: string; id: string }).text).join("")).toBe("我画了一只霓虹猫，并配了一句文案。构图偏满，可以留白。");
        expect(events.filter((event) => event.type === "run.agent.text").every((event) => (event.data as { id: string }).id === "reflection")).toBe(true);
        expect(events.at(-1)).toEqual({ type: "run.reflection.completed", data: { suggestions: ["把猫改成侧脸再画一张", "配文改成英文"] } });
    });

    it("结果不可用时退回本次扣费、发 failed 事件并返回 undefined（调用方回退到原完成文案）", async () => {
        const events: Array<{ type: string }> = [];
        const request = vi.fn(async () => okResponse(JSON.stringify({ message: "", suggestions: [] })));
        const refund = vi.fn(async () => undefined);
        const result = await runAgentReflection({ run: run(), origin: "http://x", cookie: "", settings, emit: async (event) => void events.push(event) }, { request, refund, loadImage: async () => "" });
        expect(result).toBeUndefined();
        expect(refund).toHaveBeenCalledWith("user-1", "text-default", expect.objectContaining({ pointsCost: 0.5, pointsRecordId: "rec-1" }));
        expect(events.map((event) => event.type)).toEqual(["run.reflection.started", "run.reflection.failed"]);
    });

    it("渠道拒绝图片输入：用独立计费键纯文本重试一次；上游失败则静默回退", async () => {
        const keys: string[] = [];
        const request = vi.fn(async (input: StructuredTextRequest) => {
            keys.push(new Headers(input.headers).get("idempotency-key") || "");
            if (input.messages.some((message) => message.images?.length)) throw new TextPlanningRequestError("image input unsupported", 400, false);
            return okResponse(JSON.stringify({ message: "做好了。", suggestions: ["再来一版", "换个配色"] }));
        });
        const result = await runAgentReflection({ run: run(), origin: "http://x", cookie: "", settings, emit: async () => undefined }, { request, refund: async () => undefined, loadImage: async () => "data:image/jpeg;base64,AAAA" });
        expect(result?.message).toBe("做好了。");
        expect(keys[0]).toContain("agent-reflection");
        expect(keys[1]).toContain("agent-reflection-text-only");

        const failing = vi.fn(async () => {
            throw new TextPlanningRequestError("upstream down", 503, true);
        });
        const events: Array<{ type: string }> = [];
        expect(await runAgentReflection({ run: run(), origin: "http://x", cookie: "", settings, emit: async (event) => void events.push(event) }, { request: failing, loadImage: async () => "" })).toBeUndefined();
        expect(events.map((event) => event.type)).toEqual(["run.reflection.started", "run.reflection.failed"]);
    });

    it("非画布入口、没有完成的任务、或开关关闭时不调用模型", async () => {
        const request = vi.fn();
        expect(await runAgentReflection({ run: run({ surface: "chat" } as Partial<AgentRun>), origin: "", cookie: "", settings, emit: async () => undefined }, { request })).toBeUndefined();
        vi.stubEnv("AGENT_REFLECTION", "0");
        expect(await runAgentReflection({ run: run(), origin: "", cookie: "", settings, emit: async () => undefined }, { request })).toBeUndefined();
        expect(request).not.toHaveBeenCalled();
    });
});
