import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/logical-model-router", () => ({
    resolveLogicalModelCandidates: () => [{ channel: { id: "ch-1", apiFormat: "openai" }, upstreamModel: "gpt-4o", logicalModelId: "text-default" }],
}));

import type { StructuredTextRequest } from "@/lib/server/text-planning-runtime";
import type { AgentRun, AgentRunTask } from "./agent-run-store";
import { REVIEW_CORRECTION_MARKER } from "./agent-run-review-correction";
import { parseSelfCheck, runTaskSelfCheck, selfCheckExpectation, selfCheckRedoSuggestions, selfCheckRedoTask, selfCheckWorkflowIssues, shouldRedoAfterSelfCheck } from "./agent-run-self-check";

const settings = { defaultModels: { textModel: "text-default" } } as never;

function shot(index: number, type: AgentRunTask["type"] = "video", extra: Partial<AgentRunTask> = {}): AgentRunTask {
    return {
        id: `s${index}`,
        title: `镜头${index}`,
        type,
        status: "completed",
        prompt: `第 ${index} 镜：红衣女孩奔跑`,
        dependencies: [],
        attempts: 1,
        count: 1,
        referenceNodeIds: ["ref"],
        references: [{ type: "image", url: "http://127.0.0.1:4010/character.png" }],
        result: type === "video" ? { url: `http://127.0.0.1:4010/s${index}.mp4`, coverUrl: `http://127.0.0.1:4010/s${index}.png` } : { url: `http://127.0.0.1:4010/s${index}.png` },
        ...extra,
    } as unknown as AgentRunTask;
}

function run(tasks: AgentRunTask[]): AgentRun {
    return {
        id: "run-1",
        userId: "user-1",
        surface: "canvas",
        prompt: "红衣女孩雨夜奔跑的短片",
        tasks,
        videoWorkflow: { brief: "红衣女孩雨夜奔跑", shots: [{ title: "镜头1", content: "女孩回头", shotSize: "近景" }, { title: "镜头2", content: "女孩冲进巷子" }] },
    } as unknown as AgentRun;
}

function ok(args: unknown) {
    return { arguments: JSON.stringify(args), headers: new Headers({ "x-vozeb-pro-points-cost": "0.2", "x-vozeb-pro-points-record-id": "rec" }), protocol: "chat" as const, elapsedMs: 1, transport: "stream" as const };
}

const base = { origin: "http://app", cookie: "", settings, round: 1, taskIndex: 0 };

describe("生成后看图自检", () => {
    it("视频：参考图在前、关键帧在后，对照分镜检查角色一致性；通过时不重画", async () => {
        const request = vi.fn(async (_input: StructuredTextRequest) => ok({ passed: true, issues: [], correction: "" }));
        const loadVideoFrames = vi.fn(async () => ["data:image/jpeg;base64,F1", "data:image/jpeg;base64,F2", "data:image/jpeg;base64,F3"]);
        const task = shot(1);
        const check = await runTaskSelfCheck({ ...base, run: run([task, shot(2)]), task }, { enabled: true, request, loadImage: async (url) => `data:image/jpeg;base64,${Buffer.from(url).toString("base64")}`, loadVideoFrames });
        expect(check).toEqual({ status: "passed", issues: [], round: 1 });
        const call = request.mock.calls[0]![0];
        expect(call.messages[1]!.images).toHaveLength(4);
        expect(call.messages[1]!.images![0]).toBe(`data:image/jpeg;base64,${Buffer.from("http://127.0.0.1:4010/character.png").toString("base64")}`);
        expect(call.messages[1]!.content).toContain("分镜：镜头1｜女孩回头｜景别 近景");
        expect(call.messages[1]!.content).toContain("附图第 1 张是参考图");
        expect(new Headers(call.headers).get("idempotency-key")).toContain("agent-self-check-s1-r1");
        expect(loadVideoFrames).toHaveBeenCalledWith("http://127.0.0.1:4010/s1.mp4", ["http://127.0.0.1:4010/s1.png"], undefined);
        expect(shouldRedoAfterSelfCheck(task, check)).toBe(false);
    });

    it("模型不能看图：不调用模型、不取图，记为 skipped（不评价画面）", async () => {
        const request = vi.fn();
        const loadImage = vi.fn();
        const check = await runTaskSelfCheck({ ...base, run: run([shot(1)]), task: shot(1) }, { enabled: true, visionSupported: false, request, loadImage });
        expect(check).toMatchObject({ status: "skipped", reason: expect.stringContaining("不能看图") });
        expect(request).not.toHaveBeenCalled();
        expect(loadImage).not.toHaveBeenCalled();
    });

    it("关闭、非视觉任务、未完成任务不检查；取不到画面时 skipped", async () => {
        const request = vi.fn();
        expect(await runTaskSelfCheck({ ...base, run: run([shot(1)]), task: shot(1) }, { enabled: false, request })).toBeUndefined();
        expect(await runTaskSelfCheck({ ...base, run: run([shot(1)]), task: shot(1, "text") }, { enabled: true, request })).toBeUndefined();
        expect(await runTaskSelfCheck({ ...base, run: run([shot(1)]), task: shot(1, "image", { status: "failed" }) }, { enabled: true, request })).toBeUndefined();
        expect(await runTaskSelfCheck({ ...base, run: run([shot(1)]), task: shot(1, "image") }, { enabled: true, request, visionSupported: true, loadImage: async () => "" })).toMatchObject({ status: "skipped", reason: "取不到产物画面" });
        expect(request).not.toHaveBeenCalled();
    });

    it("图片没通过：第 1 轮在本路内带修正要求重画（复用复盘修正标记），第 2 轮不再重画", async () => {
        const request = vi.fn(async () => ok({ passed: false, issues: ["女孩的发型与参考图不一致"], correction: "保持参考图里的齐肩短发" }));
        const task = shot(2, "image");
        const check = (await runTaskSelfCheck({ ...base, run: run([shot(1, "image"), task]), task, taskIndex: 1 }, { enabled: true, visionSupported: true, request, loadImage: async () => "data:image/jpeg;base64,A" }))!;
        expect(check).toEqual({ status: "failed", issues: ["女孩的发型与参考图不一致"], correction: "保持参考图里的齐肩短发", round: 1 });
        expect(shouldRedoAfterSelfCheck(task, check)).toBe(true);
        const redo = selfCheckRedoTask(task, check);
        expect(redo).toMatchObject({ status: "ready", result: undefined, taskId: undefined });
        expect(redo.prompt).toBe(`第 2 镜：红衣女孩奔跑${REVIEW_CORRECTION_MARKER}看图自检：保持参考图里的齐肩短发`);
        expect(shouldRedoAfterSelfCheck(task, { ...check, round: 2 })).toBe(false);
    });

    it("视频没通过：不自动重画（要重新报价），给出重画建议并写进工作流", async () => {
        const failed = shot(2, "video", { selfCheck: { status: "failed", issues: ["角色服装变成蓝色"], correction: "改回红色连衣裙", round: 1 } });
        expect(shouldRedoAfterSelfCheck(failed, failed.selfCheck)).toBe(false);
        const current = run([shot(1), failed]);
        expect(selfCheckRedoSuggestions(current)).toEqual(["重画「镜头2」：改回红色连衣裙"]);
        expect(selfCheckWorkflowIssues(current)).toEqual([{ index: 1, title: "镜头2", problem: "角色服装变成蓝色", fix: "改回红色连衣裙" }]);
    });

    it("解析：判不通过却没写问题按通过处理；结构无效返回 undefined 并退费", async () => {
        expect(parseSelfCheck("{}")).toBeUndefined();
        expect(parseSelfCheck("nope")).toBeUndefined();
        expect(parseSelfCheck(JSON.stringify({ passed: false, issues: [], correction: "x" }))).toEqual({ status: "passed", issues: [] });
        const refund = vi.fn(async () => undefined);
        const check = await runTaskSelfCheck({ ...base, run: run([shot(1, "image")]), task: shot(1, "image") }, { enabled: true, visionSupported: true, request: async () => ok({ nope: 1 }), refund, loadImage: async () => "data:image/jpeg;base64,A" });
        expect(check).toMatchObject({ status: "skipped", reason: "自检结果不可用" });
        expect(refund).toHaveBeenCalledWith("user-1", "text-default", expect.objectContaining({ pointsCost: 0.2 }));
    });

    it("期望内容：分镜按标题匹配，匹配不到按镜头顺序", () => {
        const current = run([shot(1), shot(2)]);
        expect(selfCheckExpectation(current, { ...shot(9), title: "镜头2 冲进巷子" }, 0)).toContain("分镜：镜头2｜女孩冲进巷子");
        expect(selfCheckExpectation(current, { ...shot(9), title: "其他" }, 1)).toContain("分镜：镜头2");
    });
});
