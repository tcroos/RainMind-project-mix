import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasAgentReplayRepairOps, clearCanvasAgentRunCursor, collectPendingCanvasAgentRunIds, filterCanvasAgentImageToolOps, readCanvasAgentRunCursor, replayFinishedCanvasAgentRuns, watchCanvasAgentRun, writeCanvasAgentRunCursor } from "./canvas-agent-run-client";
import { applyCanvasAgentOps, type CanvasAgentOp, type CanvasAgentSnapshot } from "../utils/canvas-agent-ops";
import { CanvasNodeType } from "../types";
import type { CanvasAgentRunStage } from "./canvas-agent-progress";

const mocks = vi.hoisted(() => ({ getCreativeAgentRun: vi.fn(), stopIfClientSessionExpired: vi.fn(async () => false) }));

vi.mock("@/services/api/creative", () => ({ getCreativeAgentRun: mocks.getCreativeAgentRun }));
vi.mock("@/services/api/session-expiration", () => {
    class ClientSessionExpiredError extends Error {}
    return { ClientSessionExpiredError, stopIfClientSessionExpired: mocks.stopIfClientSessionExpired };
});

class FakeEventSource extends EventTarget {
    static instance: FakeEventSource;
    static created = 0;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    url = "";
    constructor(url = "") {
        super();
        this.url = url;
        FakeEventSource.created += 1;
        FakeEventSource.instance = this;
    }
    close() {
        this.closed = true;
    }
    emit(type: string, data: unknown, lastEventId?: string) {
        this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data), ...(lastEventId ? { lastEventId } : {}) }));
    }
}

describe("Canvas Agent 事件流", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        FakeEventSource.created = 0;
        mocks.stopIfClientSessionExpired.mockResolvedValue(false);
    });
    afterEach(() => vi.unstubAllGlobals());

    it("reports thinking stages and the final returned message", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const messages: string[] = [];
        const details: unknown[] = [];
        const ops: unknown[] = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: () => undefined,
            onAssistant: (text, detail) => {
                messages.push(text);
                details.push(detail);
            },
            onStage: (stage) => stages.push(stage),
            onPaused: () => undefined,
            onOps: (value) => ops.push(...value),
        });
        FakeEventSource.instance.emit("run.planning", {});
        FakeEventSource.instance.emit("run.planning.context_ready", {});
        FakeEventSource.instance.emit("run.planning.model_connected", {});
        FakeEventSource.instance.emit("run.planning.validating", {});
        FakeEventSource.instance.emit("canvas.ops", { data: { ops: [{ type: "add_node", id: "brief-run" }] } });
        FakeEventSource.instance.emit("task.running", { data: { title: "生成文案", attempts: 1 } });
        FakeEventSource.instance.emit("task.completed", { data: { message: "文案已经返回", outputNodeIds: ["output-run-0"], type: "text", ops: [{ type: "select_nodes", ids: ["output-run-0"] }] } });
        FakeEventSource.instance.emit("run.completed", { data: { reply: "全部任务已经完成" } });
        await promise;
        expect(stages).toEqual([
            { key: "planning", text: "正在理解你的想法，也在看看画布里的内容…" },
            { key: "planning", text: "画布内容已经准备好，正在为你整理创作思路…" },
            { key: "planning", text: "正在生成方案…" },
            { key: "plan", text: "正在确认创作步骤，很快就可以开始…" },
            { key: "plan", text: "创作步骤已经准备好，马上开始处理…" },
            { key: "executing", text: "正在执行「生成文案」" },
        ]);
        expect(messages).toEqual(["文案已经返回", "全部任务已经完成"]);
        expect(details).toEqual([
            { nodeIds: ["output-run-0"], taskType: "text" },
            { nodeIds: ["output-run-0"], taskType: "text" },
        ]);
        expect(ops).toEqual([{ type: "select_nodes", ids: ["output-run-0"] }]);
    });

    it("applies a replayed plan once and restores paused state from snapshots", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const plans: unknown[] = [];
        const paused: boolean[] = [];
        const ops: unknown[] = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: (ops) => plans.push(ops),
            onAssistant: () => undefined,
            onStage: () => undefined,
            onPaused: (value) => paused.push(value),
            onOps: (value) => ops.push(...value),
        });
        const plan = { data: { ops: [{ type: "add_node", id: "brief-run" }] } };
        FakeEventSource.instance.emit("canvas.ops", plan);
        FakeEventSource.instance.emit("canvas.ops", plan);
        FakeEventSource.instance.emit("run.snapshot", { status: "paused" });
        FakeEventSource.instance.emit("run.snapshot", { status: "paused" });
        FakeEventSource.instance.emit("run.snapshot", { status: "running" });
        FakeEventSource.instance.emit("run.cancelled", { data: { ops: [{ type: "update_node", id: "output-run-0-0", metadata: { status: "cancelled" } }] } });
        await promise;

        expect(plans).toHaveLength(1);
        expect(paused).toEqual([true, false]);
        expect(ops).toEqual([{ type: "update_node", id: "output-run-0-0", metadata: { status: "cancelled" } }]);
    });

    it("keeps failed task identity and applies retry repair operations", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const messages: Array<{ text: string; detail: unknown }> = [];
        const ops: unknown[] = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: () => undefined,
            onAssistant: (text, detail) => messages.push({ text, detail }),
            onStage: () => undefined,
            onPaused: () => undefined,
            onOps: (value) => ops.push(...value),
        });
        FakeEventSource.instance.emit("task.retry.requested", { data: { ops: [{ type: "update_node", id: "output-run-0-0", metadata: { status: "loading" } }] } });
        FakeEventSource.instance.emit("task.running", { data: { title: "编辑图片", ops: [{ type: "update_node", id: "output-run-0-0", metadata: { status: "loading" } }] } });
        FakeEventSource.instance.emit("task.failed", { data: { taskId: "task", title: "编辑图片", error: "生成渠道暂时无法连接", ops: [{ type: "update_node", id: "output-run-0-0", metadata: { status: "error" } }] } });
        FakeEventSource.instance.emit("run.failed", { data: { message: "生成失败" } });
        await promise;

        expect(ops).toEqual([
            { type: "update_node", id: "output-run-0-0", metadata: { status: "loading" } },
            { type: "update_node", id: "output-run-0-0", metadata: { status: "loading" } },
            { type: "update_node", id: "output-run-0-0", metadata: { status: "error" } },
        ]);
        expect(messages).toEqual([{ text: "「编辑图片」执行失败：生成渠道暂时无法连接", detail: { taskType: undefined, nodeIds: [], taskId: "task", title: "编辑图片", runId: "run" } }]);
    });

    it("applies each child result immediately and keeps successful siblings visible", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const messages: Array<{ text: string; detail: unknown }> = [];
        const stages: CanvasAgentRunStage[] = [];
        const ops: unknown[] = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: () => undefined,
            onAssistant: (text, detail) => messages.push({ text, detail }),
            onStage: (stage) => stages.push(stage),
            onPaused: () => undefined,
            onOps: (value) => ops.push(...value),
        });

        FakeEventSource.instance.emit("task.child.completed", {
            data: {
                title: "角色图",
                type: "image",
                completedCount: 1,
                failedCount: 0,
                totalCount: 2,
                outputNodeIds: ["output-run-0-0"],
                ops: [{ type: "update_node", id: "output-run-0-0", metadata: { status: "success" } }],
            },
        });
        FakeEventSource.instance.emit("task.child.failed", {
            data: {
                title: "角色图",
                type: "image",
                completedCount: 1,
                failedCount: 1,
                totalCount: 2,
                outputNodeIds: ["output-run-0-1"],
                ops: [{ type: "update_node", id: "output-run-0-1", metadata: { status: "error" } }],
            },
        });
        FakeEventSource.instance.emit("run.completed", { data: { reply: "可用结果已经返回" } });
        await promise;

        expect(ops).toEqual([
            { type: "update_node", id: "output-run-0-0", metadata: { status: "success" } },
            { type: "update_node", id: "output-run-0-1", metadata: { status: "error" } },
        ]);
        /* 运行行不再重复对话里的进度句（审查 N-c5：「已完成 1/1」连续两遍） */
        expect(stages).toEqual([
            { key: "executing", text: "正在生成「角色图」，还剩 1 项…" },
            { key: "executing", text: "正在整理生成结果…" },
        ]);
        expect(stages.map((stage) => stage.text)).not.toContain(messages[0]?.text);
        expect(messages).toEqual([
            { text: "「角色图」已完成 1/2", detail: { nodeIds: ["output-run-0-0"], taskType: "image" } },
            { text: "「角色图」已完成 1/2，失败 1", detail: { nodeIds: ["output-run-0-0"], taskType: "image" } },
            { text: "可用结果已经返回", detail: { nodeIds: ["output-run-0-0"], taskType: "image" } },
        ]);
    });

    it("shows a start message (not 'welcome back') when run.resumed follows a quote confirmation", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const controller = new AbortController();
        const promise = watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: () => undefined, onStage: (stage) => stages.push(stage), onPaused: () => undefined, onOps: () => undefined }, { signal: controller.signal });
        FakeEventSource.instance.emit("run.resumed", {});
        controller.abort();
        await promise;
        expect(stages).toEqual([{ key: "executing", text: "开始执行创作步骤…" }]);
        expect(stages.some((stage) => stage.text.includes("欢迎回来"))).toBe(false);
    });

    it("says 'continued' only when the run was really paused before run.resumed", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const pausedStates: boolean[] = [];
        const controller = new AbortController();
        const promise = watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: () => undefined, onStage: (stage) => stages.push(stage), onPaused: (value) => pausedStates.push(value), onOps: () => undefined }, { signal: controller.signal });
        FakeEventSource.instance.emit("run.paused", {});
        FakeEventSource.instance.emit("run.resumed", {});
        FakeEventSource.instance.emit("run.resumed", {});
        controller.abort();
        await promise;
        expect(pausedStates).toEqual([true, false]);
        expect(stages.map((stage) => stage.text)).toEqual(["任务已暂停，当前进度已经为你保存", "已继续，正在从暂停处接着执行…"]);
    });

    it("keeps the current progress when the executor is re-claimed mid-run (run.resumed after tasks already started)", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const controller = new AbortController();
        const promise = watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: () => undefined, onStage: (stage) => stages.push(stage), onPaused: () => undefined, onOps: () => undefined }, { signal: controller.signal });
        FakeEventSource.instance.emit("run.resumed", {});
        FakeEventSource.instance.emit("task.running", { data: { title: "模拟视频", attempts: 1 } });
        FakeEventSource.instance.emit("run.resumed", {});
        controller.abort();
        await promise;
        expect(stages.map((stage) => stage.text)).toEqual(["开始执行创作步骤…", "正在执行「模拟视频」"]);
    });

    it("attaches every task's result nodes to the final message (not only the last task's)", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const messages: Array<{ text: string; detail: unknown }> = [];
        const promise = watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: (text, detail) => messages.push({ text, detail }), onStage: () => undefined, onPaused: () => undefined, onOps: () => undefined });
        FakeEventSource.instance.emit("task.completed", { data: { title: "图 1", outputNodeIds: ["img-1"], type: "image" } });
        FakeEventSource.instance.emit("task.completed", { data: { title: "图 2", outputNodeIds: ["img-2"], type: "image" } });
        FakeEventSource.instance.emit("task.completed", { data: { title: "视频", outputNodeIds: ["vid-1"], type: "video" } });
        FakeEventSource.instance.emit("run.completed", { data: { reply: "已完成 3 个创作任务。" } });
        await promise;
        expect(messages.at(-1)).toEqual({ text: "已完成 3 个创作任务。", detail: { nodeIds: ["img-1", "img-2", "vid-1"], taskType: "image" } });
    });

    it("treats a paused snapshot as paused before run.resumed", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const controller = new AbortController();
        const promise = watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: () => undefined, onStage: (stage) => stages.push(stage), onPaused: () => undefined, onOps: () => undefined }, { signal: controller.signal });
        FakeEventSource.instance.emit("run.snapshot", { status: "paused" });
        FakeEventSource.instance.emit("run.resumed", {});
        controller.abort();
        await promise;
        expect(stages.at(-1)?.text).toBe("已继续，正在从暂停处接着执行…");
    });

    it("exposes planning failures as retryable run failures", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const messages: Array<{ text: string; detail: unknown }> = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: () => undefined,
            onAssistant: (text, detail) => messages.push({ text, detail }),
            onStage: () => undefined,
            onPaused: () => undefined,
            onOps: () => undefined,
        });
        FakeEventSource.instance.emit("run.failed", { data: { message: "生成渠道暂时无法连接，请稍后重试或联系管理员。" } });
        await promise;

        expect(messages).toEqual([{ text: "生成渠道暂时无法连接，请稍后重试或联系管理员。", detail: { runId: "run", title: "Agent 执行失败" } }]);
    });

    it("keeps a non-terminal Run alive after an event connection interruption", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        mocks.getCreativeAgentRun.mockResolvedValue({ id: "run", conversationId: "conversation", inputMessageId: "input", assistantMessageId: "assistant", status: "running", assetIds: [], tasks: [] });
        const stages: CanvasAgentRunStage[] = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: () => undefined,
            onAssistant: () => undefined,
            onStage: (stage) => stages.push(stage),
            onPaused: () => undefined,
            onOps: () => undefined,
        });

        FakeEventSource.instance.onerror?.();
        await vi.waitFor(() => expect(stages.some((stage) => stage.text === "任务仍在后台运行，正在恢复连接")).toBe(true));
        expect(FakeEventSource.instance.closed).toBe(false);

        FakeEventSource.instance.emit("run.completed", { data: { reply: "完成" } });
        await promise;
    });

    it("keeps a quote-waiting Run alive and publishes its signed quote snapshot", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const quoteRun = {
            id: "run-quote",
            conversationId: "conversation",
            inputMessageId: "input",
            assistantMessageId: "assistant",
            status: "awaiting_confirmation" as const,
            videoQuoteDigest: "signed-digest",
            videoQuoteTotalPoints: 8000,
            videoQuotes: [{ targetId: "target-video", taskId: "video", copyIndex: 1, title: "视频任务", model: "video-model", outputSeconds: 5, referenceSeconds: 15, totalSeconds: 20, points: 8000 }],
            assetIds: [],
            tasks: [],
        };
        mocks.getCreativeAgentRun.mockResolvedValue(quoteRun);
        const runs: unknown[] = [];
        const stages: CanvasAgentRunStage[] = [];
        const promise = watchCanvasAgentRun("run-quote", {
            onPlan: () => undefined,
            onAssistant: () => undefined,
            onStage: (stage) => stages.push(stage),
            onPaused: () => undefined,
            onRunUpdate: (run) => runs.push(run),
            onOps: () => undefined,
        });

        FakeEventSource.instance.emit("run.quote_confirmation_required", {});
        await vi.waitFor(() => expect(runs).toEqual([quoteRun]));

        expect(stages).toContainEqual({ key: "plan", text: "视频任务报价已准备好，请确认后开始生成" });
        expect(FakeEventSource.instance.closed).toBe(false);
        FakeEventSource.instance.emit("run.cancelled", {});
        await promise;
    });

    it("uses the persisted terminal state after an event connection interruption", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        mocks.getCreativeAgentRun.mockResolvedValue({
            id: "run",
            conversationId: "conversation",
            inputMessageId: "input",
            assistantMessageId: "assistant",
            status: "failed",
            assetIds: [],
            tasks: [{ id: "video", title: "视频", status: "failed", error: "上游明确失败" }],
        });
        const messages: string[] = [];
        const promise = watchCanvasAgentRun("run", {
            onPlan: () => undefined,
            onAssistant: (text) => messages.push(text),
            onStage: () => undefined,
            onPaused: () => undefined,
            onOps: () => undefined,
        });

        FakeEventSource.instance.onerror?.();
        await promise;

        expect(messages).toEqual(["「视频」执行失败：上游明确失败"]);
        expect(FakeEventSource.instance.closed).toBe(true);
    });

    it("stops local observation on abort without applying later events", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const controller = new AbortController();
        const stages: CanvasAgentRunStage[] = [];
        const messages: string[] = [];
        const promise = watchCanvasAgentRun(
            "run",
            {
                onPlan: () => undefined,
                onAssistant: (text) => messages.push(text),
                onStage: (stage) => stages.push(stage),
                onPaused: () => undefined,
                onOps: () => undefined,
            },
            { signal: controller.signal },
        );
        const source = FakeEventSource.instance;

        controller.abort();
        await promise;
        source.emit("run.planning", {});
        source.emit("run.completed", { data: { reply: "不应显示" } });

        expect(source.closed).toBe(true);
        expect(stages).toEqual([]);
        expect(messages).toEqual([]);
    });

    it("does not open an event stream for an already aborted watcher", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const controller = new AbortController();
        controller.abort();

        await watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: () => undefined, onStage: () => undefined, onPaused: () => undefined, onOps: () => undefined }, { signal: controller.signal });

        expect(FakeEventSource.created).toBe(0);
    });

    it("maps model_connected and planning repair to honest planning copy", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const promise = watchCanvasAgentRun("run-repair", { onPlan: () => undefined, onAssistant: () => undefined, onStage: (stage) => stages.push(stage), onPaused: () => undefined, onOps: () => undefined });
        FakeEventSource.instance.emit("run.planning.model_connected", {});
        FakeEventSource.instance.emit("run.planning.repairing", {});
        FakeEventSource.instance.emit("run.completed", { data: { reply: "完成" } });
        await promise;
        expect(stages.map((stage) => stage.text)).toEqual(["正在生成方案…", "方案有不合规处，正在自动修正…"]);
        expect(stages.some((stage) => stage.text.includes("已经理清"))).toBe(false);
    });

    it("hands plan decisions and the review suggestion to the panel", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const decisions: unknown[] = [];
        const reviews: unknown[] = [];
        const promise = watchCanvasAgentRun("run-notes", {
            onPlan: () => undefined,
            onAssistant: () => undefined,
            onStage: () => undefined,
            onPaused: () => undefined,
            onOps: () => undefined,
            onDecisions: (value) => decisions.push(...value),
            onReview: (value) => reviews.push(value),
        });
        FakeEventSource.instance.emit("canvas.ops", {
            data: {
                ops: [{ type: "add_node", id: "a" }],
                decisions: [
                    { label: "画幅", value: "16:9", reason: "横版主视觉" },
                    { label: "", value: "无效" },
                ],
            },
        });
        FakeEventSource.instance.emit("run.review.needs_revision", { data: { summary: "第二张偏冷", issues: [{ message: "统一主色" }] } });
        FakeEventSource.instance.emit("run.completed", { data: { reply: "完成" } });
        await promise;
        expect(decisions).toEqual([{ label: "画幅", value: "16:9", reason: "横版主视觉" }]);
        expect(reviews).toEqual([{ summary: "第二张偏冷", issues: [{ message: "统一主色" }] }]);
    });

    it("runs an image tool only the first time a run's plan is delivered", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const tool: CanvasAgentOp = { type: "run_image_tool", nodeId: "image-1", tool: "upscale" };
        const plans: CanvasAgentOp[][] = [];
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const promise = watchCanvasAgentRun("run-image-tool", { onPlan: (ops) => plans.push(ops), onAssistant: () => undefined, onStage: () => undefined, onPaused: () => undefined, onOps: () => undefined });
            FakeEventSource.instance.emit("canvas.ops", { data: { ops: [{ type: "add_node", id: "a" }, tool] } });
            FakeEventSource.instance.emit("run.completed", { data: {} });
            await promise;
        }
        expect(plans[0]).toContainEqual({ ...tool, runId: "run-image-tool" });
        expect(plans[1]).toEqual([{ type: "add_node", id: "a" }]);
        expect(filterCanvasAgentImageToolOps("other-run", [tool], "skip")).toEqual([]);
    });

    it("replays a run that finished while the page was closed so its result reaches the canvas (B1)", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        let snapshot: CanvasAgentSnapshot = {
            projectId: "project",
            title: "画布",
            nodes: [
                { id: "output-R-0", type: CanvasNodeType.Image, title: "海报", position: { x: 0, y: 0 }, width: 300, height: 300, metadata: { agentRunId: "R", status: "loading" } },
                { id: "other", type: CanvasNodeType.Text, title: "文案", position: { x: 400, y: 0 }, width: 200, height: 100, metadata: { status: "success" } },
            ],
            connections: [],
            selectedNodeIds: ["other"],
            viewport: { x: 0, y: 0, k: 1 } as CanvasAgentSnapshot["viewport"],
        };
        const applied: CanvasAgentOp[][] = [];
        const imageToolRuns: CanvasAgentOp[] = [];
        mocks.getCreativeAgentRun.mockResolvedValue({ id: "R", status: "completed" });
        expect(collectPendingCanvasAgentRunIds(snapshot.nodes)).toEqual(["R"]);
        const promise = replayFinishedCanvasAgentRuns({
            nodes: snapshot.nodes,
            onApplyOps: (ops) => {
                applied.push(ops);
                imageToolRuns.push(...ops.filter((op) => op.type === "run_image_tool"));
                snapshot = applyCanvasAgentOps(snapshot, ops) as CanvasAgentSnapshot;
            },
        });
        await vi.waitFor(() => expect(FakeEventSource.created).toBe(1));
        FakeEventSource.instance.emit("canvas.ops", {
            data: {
                ops: [
                    { type: "add_node", id: "output-R-0", nodeType: "image", metadata: { agentRunId: "R", status: "loading" } },
                    { type: "run_image_tool", nodeId: "other", tool: "upscale" },
                ],
            },
        });
        FakeEventSource.instance.emit("task.completed", {
            data: {
                outputNodeIds: ["output-R-0"],
                type: "image",
                ops: [
                    { type: "update_node", id: "output-R-0", metadata: { status: "success", content: "https://cdn.example.com/r.png" } },
                    { type: "select_nodes", ids: ["output-R-0"] },
                ],
            },
        });
        FakeEventSource.instance.emit("run.completed", { data: { reply: "完成" } });
        await expect(promise).resolves.toEqual(["R"]);

        expect(applied.length).toBeGreaterThan(0);
        expect(imageToolRuns).toHaveLength(0);
        expect(snapshot.nodes.find((node) => node.id === "output-R-0")?.metadata).toMatchObject({ status: "success", content: "https://cdn.example.com/r.png" });
        expect(snapshot.selectedNodeIds).toEqual(["other"]);
    });

    it("leaves runs that are still active to the live restore path", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        mocks.getCreativeAgentRun.mockResolvedValue({ id: "R", status: "running" });
        const replayed = await replayFinishedCanvasAgentRuns({ nodes: [{ id: "n", type: CanvasNodeType.Image, title: "", position: { x: 0, y: 0 }, width: 1, height: 1, metadata: { agentRunId: "R", status: "loading" } }], onApplyOps: () => undefined });
        expect(replayed).toEqual([]);
        expect(FakeEventSource.created).toBe(0);
    });

    it("maps planning process events to one replaceable process state, consistent after a Last-Event-ID resume and without a duplicate replay", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const sequence: Array<[string, string, unknown]> = [
            ["1", "run.planning", {}],
            ["2", "run.planning.model_connected", {}],
            ["3", "run.planning.thinking", { data: { text: "先看画布，", round: 0 }, createdAt: 2_000 }],
            ["4", "run.planning.tool_call", { data: { id: "c1", name: "read_nodes", summary: "读取画布 1 个节点：n3", round: 0 } }],
            ["5", "run.planning.tool_result", { data: { id: "c1", name: "read_nodes", summary: "已读取 1 个节点", ok: true, round: 0 } }],
            ["6", "run.planning.plan_item", { data: { kind: "canvasAction", index: 0, type: "update_node", title: "改文案", round: 1 } }],
            ["7", "run.planning.plan_draft_reset", { data: { reason: "final", items: [{ kind: "canvasAction", index: 0, type: "update_node", title: "改文案" }] } }],
            ["8", "canvas.ops", { data: { ops: [{ type: "add_node", id: "x" }] } }],
            ["9", "run.completed", { data: { reply: "完成" } }],
        ];
        const send = (source: FakeEventSource, [id, type, payload]: [string, string, unknown]) => source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload), lastEventId: id }));
        const watch = async (events: Array<[string, string, unknown]>, duplicate = false) => {
            const processes: unknown[] = [];
            const promise = watchCanvasAgentRun("run", { onPlan: () => undefined, onAssistant: () => undefined, onStage: () => undefined, onPaused: () => undefined, onOps: () => undefined, onProcess: (process) => processes.push(process) });
            const source = FakeEventSource.instance;
            events.forEach((event, index) => {
                send(source, event);
                // 断线重连后浏览器按 Last-Event-ID 续传，偶发的重复投递也要被去重
                if (duplicate && index === 4) events.slice(2, 5).forEach((again) => send(source, again));
            });
            await promise;
            return processes;
        };
        const live = await watch(sequence, true);
        const replay = await watch(sequence);
        const last = live.at(-1) as { thinking: string; steps: unknown[]; planItems: unknown[]; active: boolean; planFinal: boolean };
        expect(last).toMatchObject({ thinking: "先看画布，", active: false, planFinal: true });
        expect(last.steps).toHaveLength(1);
        expect(last.planItems).toHaveLength(1);
        expect(replay.at(-1)).toEqual(live.at(-1));
        // run.planning / model_connected 还没有内容时不推送；run.completed 的回复进时间线（多一次推送）
        expect(live).toHaveLength(7);
        expect((live.at(-1) as { timeline: Array<{ kind: string; key: string }> }).timeline.map((item) => item.key)).toEqual(["thinking:0", "0:c1", "plan", "text:final"]);
    });

    it("does not render planning process when replaying a finished run's results (B1)", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const applied: unknown[] = [];
        const watch: typeof watchCanvasAgentRun = (runId, handlers, options) => {
            expect(handlers.onProcess).toBeUndefined();
            return watchCanvasAgentRun(runId, handlers, options).then(() => undefined);
        };
        const promise = replayFinishedCanvasAgentRuns({
            nodes: [{ id: "n", type: CanvasNodeType.Image, title: "图", position: { x: 0, y: 0 }, width: 1, height: 1, metadata: { agentRunId: "done-run", status: "loading" } }],
            onApplyOps: (ops) => applied.push(...ops),
            getRun: async () => ({ id: "done-run", status: "completed" }),
            watch,
        });
        await vi.waitFor(() => expect(FakeEventSource.created).toBe(1));
        FakeEventSource.instance.emit("run.planning.thinking", { data: { text: "思考" } });
        FakeEventSource.instance.emit("task.completed", { data: { ops: [{ type: "update_node", id: "n", metadata: { status: "success" } }] } });
        FakeEventSource.instance.emit("run.completed", { data: {} });
        await promise;
        expect(applied).toEqual([{ type: "update_node", id: "n", metadata: { status: "success" } }]);
    });
});

describe("活跃 run 断点续看（游标去重）", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearCanvasAgentRunCursor("run-cursor");
    });
    afterEach(() => vi.unstubAllGlobals());

    const handlers = (log: { assistant: string[]; plans: CanvasAgentOp[][]; ops: CanvasAgentOp[][]; replay: CanvasAgentOp[][] }, existing: string[] = []) => ({
        onPlan: (value: CanvasAgentOp[]) => log.plans.push(value),
        onAssistant: (text: string) => log.assistant.push(text),
        onStage: () => undefined,
        onPaused: () => undefined,
        onOps: (value: CanvasAgentOp[]) => log.ops.push(value),
        onReplayOps: (value: CanvasAgentOp[]) => log.replay.push(value),
        hasNode: (id: string) => existing.includes(id),
    });

    it("records the handled event cursor while the run is active and keeps it when the watcher is aborted", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const controller = new AbortController();
        const log = { assistant: [] as string[], plans: [] as CanvasAgentOp[][], ops: [] as CanvasAgentOp[][], replay: [] as CanvasAgentOp[][] };
        const promise = watchCanvasAgentRun("run-cursor", handlers(log), { signal: controller.signal, resumeFromCursor: true });
        expect(FakeEventSource.instance.url).not.toContain("lastEventId");
        FakeEventSource.instance.emit("canvas.ops", { data: { ops: [{ type: "add_node", id: "out-1" }] } }, "3");
        FakeEventSource.instance.emit("task.completed", { data: { message: "第一项完成", ops: [{ type: "update_node", id: "out-1", metadata: { status: "success" } }] } }, "7");
        controller.abort();
        await promise;
        expect(readCanvasAgentRunCursor("run-cursor")).toBe(7);
    });

    it("does not re-apply handled events after reopening: no duplicate chat lines, no reset of finished nodes", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        writeCanvasAgentRunCursor("run-cursor", 7);
        const log = { assistant: [] as string[], plans: [] as CanvasAgentOp[][], ops: [] as CanvasAgentOp[][], replay: [] as CanvasAgentOp[][] };
        const promise = watchCanvasAgentRun("run-cursor", handlers(log, ["out-1"]), { resumeFromCursor: true });
        expect(FakeEventSource.instance.url).toContain("lastEventId=0");
        FakeEventSource.instance.emit("canvas.ops", { data: { ops: [{ type: "add_node", id: "out-1", metadata: { status: "loading" } }, { type: "add_node", id: "out-2", metadata: { status: "loading" } }] } }, "3");
        FakeEventSource.instance.emit("task.completed", { data: { message: "第一项完成", ops: [{ type: "update_node", id: "out-1", metadata: { status: "success" } }, { type: "update_node", id: "out-2", metadata: { status: "success" } }] } }, "7");
        FakeEventSource.instance.emit("task.completed", { data: { message: "第二项完成", ops: [{ type: "update_node", id: "out-3" }] } }, "9");
        FakeEventSource.instance.emit("run.completed", { data: { reply: "全部完成" } }, "10");
        await promise;
        expect(log.plans).toEqual([]);
        expect(log.assistant).toEqual(["第二项完成", "全部完成"]);
        // out-1 已在画布上不动；out-2 关页前没保存下来，补回并走到最终结果
        expect(log.replay).toEqual([[{ type: "add_node", id: "out-2", metadata: { status: "loading" } }], [{ type: "update_node", id: "out-2", metadata: { status: "success" } }]]);
        expect(log.ops).toEqual([[{ type: "update_node", id: "out-3" }]]);
        // 终态后清掉游标
        expect(readCanvasAgentRunCursor("run-cursor")).toBe(0);
    });

    it("keeps repair ops away from deletes, selection and generation", () => {
        const state = { hasNode: () => false, repairedNodeIds: new Set<string>() };
        expect(
            canvasAgentReplayRepairOps(
                [
                    { type: "delete_node", id: "x" },
                    { type: "select_nodes", ids: ["x"] },
                    { type: "run_generation", nodeId: "x" },
                    { type: "update_node", id: "x" },
                    { type: "connect_nodes", fromNodeId: "a", toNodeId: "b" },
                ],
                state,
            ),
        ).toEqual([{ type: "connect_nodes", fromNodeId: "a", toNodeId: "b" }]);
    });

    it("announces the review self-correction round", async () => {
        vi.stubGlobal("EventSource", FakeEventSource);
        const stages: CanvasAgentRunStage[] = [];
        const reviews: unknown[] = [];
        const promise = watchCanvasAgentRun("run-correct", { onPlan: () => undefined, onAssistant: () => undefined, onStage: (stage) => stages.push(stage), onPaused: () => undefined, onOps: () => undefined, onReview: (review) => reviews.push(review) });
        FakeEventSource.instance.emit("run.review.correcting", { data: { summary: "第一张偏移", issues: [{ message: "主体偏移" }], taskCount: 1, round: 1 } });
        FakeEventSource.instance.emit("run.completed", { data: {} });
        await promise;
        expect(stages).toContainEqual({ key: "executing", text: "检查发现 1 项需要改进，正在按建议重新生成…" });
        expect(reviews).toEqual([{ summary: "第一张偏移", issues: [{ message: "主体偏移" }] }]);
    });
});
