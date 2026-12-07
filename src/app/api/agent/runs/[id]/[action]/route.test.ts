import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    currentUser: vi.fn(),
    countActive: vi.fn(),
    runGenerationTaskRecoveryBatch: vi.fn(),
    scheduleGenerationTask: vi.fn(),
    getAuthSettings: vi.fn(),
    getAgentRun: vi.fn(),
    setAgentRunStatus: vi.fn(),
    updateAgentRunById: vi.fn(),
    updateAgentRunInteraction: vi.fn(),
    fetchInternalApi: vi.fn(),
    quoteAgentVideoTasks: vi.fn(),
    listCreativeRunEvents: vi.fn(async (): Promise<Array<{ type: string; data?: unknown }>> => []),
}));

vi.mock("next/server", async (importOriginal) => {
    const actual = await importOriginal<typeof import("next/server")>();
    return { ...actual, after: vi.fn((callback: () => unknown) => callback()) };
});
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: mocks.currentUser }));
vi.mock("@/lib/auth/store", () => ({ getAuthSettings: mocks.getAuthSettings }));
vi.mock("@/lib/server/agent-run-executor", () => ({ abortAgentRun: vi.fn() }));
vi.mock("@/lib/server/agent-run-store", () => ({ getAgentRun: mocks.getAgentRun, setAgentRunStatus: mocks.setAgentRunStatus, updateAgentRunById: mocks.updateAgentRunById, updateAgentRunInteraction: mocks.updateAgentRunInteraction }));
vi.mock("@/lib/server/creative-runtime-store", () => ({ listCreativeRunEvents: mocks.listCreativeRunEvents }));
vi.mock("@/lib/server/generation-task-recovery-service", () => ({ runGenerationTaskRecoveryBatch: mocks.runGenerationTaskRecoveryBatch }));
vi.mock("@/lib/server/generation-task-scheduler", () => ({ scheduleGenerationTask: mocks.scheduleGenerationTask }));
vi.mock("@/lib/server/generation-task-store", () => ({ withGenerationConcurrencyLimit: vi.fn(async (_userId, _type, _staleMs, limit, handler, excludeTaskId) => ((await mocks.countActive(excludeTaskId)) >= limit ? null : handler())) }));
vi.mock("@/lib/server/internal-origin", () => ({ fetchInternalApi: mocks.fetchInternalApi, resolveInternalOrigin: vi.fn(() => "http://localhost") }));
vi.mock("@/lib/server/agent-run-video-quotes", () => ({
    agentRunVideoQuoteDigest: vi.fn(() => "digest"),
    agentRunVideoQuotePriceDigest: vi.fn(() => "same-price"),
    agentVideoQuotesExpired: vi.fn(() => false),
    quoteAgentVideoTasks: mocks.quoteAgentVideoTasks,
}));
vi.mock("@/lib/server/maintenance-auth", () => ({
    maintenanceWorkerContext: vi.fn((userId: string) => `worker-context:${userId}`),
    maintenanceWorkerContextHeaders: vi.fn((value: string) => value.startsWith("worker-context:") ? { authorization: "Bearer worker-token", "x-vozeb-pro-worker-user-id": value.slice("worker-context:".length) } : null),
    requestRuntimeCredential: vi.fn((request: Request) => request.headers.get("cookie") || ""),
}));

import { POST } from "./route";

describe("Agent Run resume concurrency", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.currentUser.mockResolvedValue({ id: "user", role: "user" });
        const run = { id: "run", userId: "user", status: "paused", tasks: [] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.setAgentRunStatus.mockResolvedValue({ ...run, status: "running" });
        mocks.countActive.mockResolvedValue(1);
        mocks.getAuthSettings.mockResolvedValueOnce({ generationConcurrency: { agent: 2 } }).mockResolvedValueOnce({ generationConcurrency: { agent: 1 } });
        mocks.quoteAgentVideoTasks.mockImplementation(async ({ tasks }) => ({ tasks, videoQuoteDigest: "digest" }));
    });

    it("reads the latest backend concurrency limit on every resume request", async () => {
        const first = await POST(request(), context());
        const second = await POST(request(), context());

        expect(first.status).toBe(200);
        expect(second.status).toBe(429);
        expect(mocks.getAuthSettings).toHaveBeenCalledTimes(2);
        expect(mocks.setAgentRunStatus).toHaveBeenCalledTimes(1);
    });

    it("retries a planning failure in the same run and replaces its assistant state", async () => {
        const run = { id: "run", userId: "user", status: "failed", tasks: [], assetIds: ["old"] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/retry", { method: "POST" }), { params: Promise.resolve({ id: "run", action: "retry" }) });

        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", expect.objectContaining({ status: "planning", tasks: [], reviewed: false, assetIds: [] }), { type: "run.retry.requested" }, ["failed"]);
        expect(mocks.scheduleGenerationTask).toHaveBeenCalledWith("agent", "run", expect.objectContaining({ executionPhase: "created", nextPollAt: expect.any(Number), lastUpstreamStatus: "retry" }));
    });

    it("does not use whole-run retry when a failed child task exists", async () => {
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", status: "failed", tasks: [{ id: "task", status: "failed" }] });

        const response = await POST(new Request("http://localhost/api/agent/runs/run/retry", { method: "POST" }), { params: Promise.resolve({ id: "run", action: "retry" }) });

        expect(response.status).toBe(409);
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();
    });

    it("checks the latest concurrency limit before retrying a planning failure", async () => {
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", status: "failed", tasks: [] });
        mocks.countActive.mockResolvedValue(1);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 1 } });

        const response = await POST(new Request("http://localhost/api/agent/runs/run/retry", { method: "POST" }), { params: Promise.resolve({ id: "run", action: "retry" }) });

        expect(response.status).toBe(429);
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();
    });

    it("cancels every unfinished child task without cancelling completed outputs", async () => {
        const run = {
            id: "run",
            userId: "user",
            status: "running",
            tasks: [
                {
                    id: "images",
                    type: "image",
                    status: "running",
                    taskId: "image-latest",
                    taskIds: ["image-pending", "image-completed", "image-latest"],
                    childTasks: [
                        { id: "image-pending", status: "pending" },
                        { id: "image-completed", status: "completed" },
                    ],
                },
                {
                    id: "videos",
                    type: "video",
                    status: "running",
                    childTasks: [
                        { id: "video-one", status: "pending" },
                        { id: "video-two", status: "pending" },
                        { id: "video-failed", status: "failed" },
                    ],
                },
                { id: "audio", type: "audio", status: "running", taskIds: ["audio-one", "audio-two", "audio-one"] },
                { id: "text", type: "text", status: "running", taskId: "text-one" },
                { id: "done", type: "image", status: "completed", taskId: "image-done" },
            ],
        };
        let current = run;
        mocks.getAgentRun.mockImplementation(async () => current);
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => (current = { ...current, ...patch }));
        mocks.setAgentRunStatus.mockImplementation(async (_run, status) => (current = { ...current, status }));
        mocks.fetchInternalApi.mockImplementation(async () => Response.json({ task: { status: "cancelled" } }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/cancel", { method: "POST", headers: { cookie: "session=test" } }), {
            params: Promise.resolve({ id: "run", action: "cancel" }),
        });

        expect(response.status).toBe(200);
        expect(mocks.fetchInternalApi.mock.calls.map(([url]) => url).sort()).toEqual(
            [
                "http://localhost/api/audio-tasks/audio-one",
                "http://localhost/api/audio-tasks/audio-two",
                "http://localhost/api/image-tasks/image-latest",
                "http://localhost/api/image-tasks/image-pending",
                "http://localhost/api/text-tasks/text-one",
                "http://localhost/api/video-tasks/video-one",
                "http://localhost/api/video-tasks/video-two",
            ].sort(),
        );
        expect(mocks.fetchInternalApi).not.toHaveBeenCalledWith(expect.stringContaining("image-completed"), expect.anything());
        expect(mocks.fetchInternalApi).not.toHaveBeenCalledWith(expect.stringContaining("video-failed"), expect.anything());
        expect(mocks.fetchInternalApi).not.toHaveBeenCalledWith(expect.stringContaining("image-done"), expect.anything());
        expect(mocks.fetchInternalApi).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: "PATCH", headers: { "Content-Type": "application/json", cookie: "session=test" }, body: JSON.stringify({ status: "cancelled" }) }));
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith(
            "run",
            expect.objectContaining({ status: "paused", executionId: undefined, cancellation: expect.objectContaining({ pendingChildTaskIds: expect.arrayContaining(["image-pending", "video-one"]) }) }),
            expect.objectContaining({ type: "run.cancel.requested" }),
            ["planning", "running", "paused"],
        );
        expect(mocks.setAgentRunStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "paused" }), "cancelled");
    });

    it("keeps the Agent paused when a child cancellation result cannot be confirmed", async () => {
        const run = {
            id: "run",
            userId: "user",
            status: "running",
            tasks: [
                { id: "image", type: "image", status: "running", taskId: "image-one" },
                { id: "video", type: "video", status: "running", taskId: "video-one" },
            ],
        };
        let current = run;
        mocks.getAgentRun.mockImplementation(async () => current);
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => (current = { ...current, ...patch }));
        mocks.fetchInternalApi.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url.endsWith("image-one")) return Response.json({ task: { status: "cancelled" } });
            if (url.endsWith("video-one") && init?.method === "PATCH") throw new Error("connection reset");
            throw new Error("status unavailable");
        });

        const response = await POST(new Request("http://localhost/api/agent/runs/run/cancel", { method: "POST", headers: { cookie: "session=test" } }), {
            params: Promise.resolve({ id: "run", action: "cancel" }),
        });

        expect(response.status).toBe(502);
        await expect(response.json()).resolves.toMatchObject({ data: { run: { status: "paused", cancellation: { pendingCount: 1 } }, pendingCount: 1 } });
        expect(mocks.setAgentRunStatus).not.toHaveBeenCalled();
        expect(mocks.scheduleGenerationTask).toHaveBeenCalledWith("agent", "run", expect.objectContaining({ executionPhase: "completed", lastUpstreamStatus: "cancel_requested" }));
    });

    it("confirms an already accepted child cancellation through GET on retry", async () => {
        const run = {
            id: "run",
            userId: "user",
            status: "paused",
            cancellation: { requestedAt: 100, pendingChildTaskIds: ["video-one"] },
            tasks: [{ id: "video", type: "video", status: "running", taskId: "video-one" }],
        };
        let current = run;
        mocks.getAgentRun.mockImplementation(async () => current);
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => (current = { ...current, ...patch }));
        mocks.setAgentRunStatus.mockImplementation(async (_run, status) => (current = { ...current, status }));
        mocks.fetchInternalApi.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === "PATCH" ? Response.json({ error: "当前任务无法取消" }, { status: 409 }) : Response.json({ task: { status: "cancelled" } })));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/cancel", { method: "POST", headers: { cookie: "session=test" } }), {
            params: Promise.resolve({ id: "run", action: "cancel" }),
        });

        expect(response.status).toBe(200);
        expect(mocks.fetchInternalApi).toHaveBeenCalledWith("http://localhost/api/video-tasks/video-one", { headers: { cookie: "session=test" } });
        expect(mocks.setAgentRunStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "paused" }), "cancelled");
    });

    it("accepts a child that reached a successful terminal state during cancellation", async () => {
        const run = { id: "run", userId: "user", status: "running", tasks: [{ id: "image", type: "image", status: "running", taskId: "image-one" }] };
        let current = run;
        mocks.getAgentRun.mockImplementation(async () => current);
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => (current = { ...current, ...patch }));
        mocks.setAgentRunStatus.mockImplementation(async (_run, status) => (current = { ...current, status }));
        mocks.fetchInternalApi.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === "PATCH" ? Response.json({ error: "当前任务无法取消" }, { status: 409 }) : Response.json({ task: { status: "success" } })));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/cancel", { method: "POST" }), { params: Promise.resolve({ id: "run", action: "cancel" }) });

        expect(response.status).toBe(200);
        expect(mocks.setAgentRunStatus).toHaveBeenCalledOnce();
    });

    it("does not resume a Run with a persisted cancellation request", async () => {
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", status: "paused", cancellation: { requestedAt: 100, pendingChildTaskIds: ["video-one"] }, tasks: [] });

        const response = await POST(request(), context());

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({ msg: "任务正在取消，无法恢复" });
        expect(mocks.setAgentRunStatus).not.toHaveBeenCalled();
    });

    it("rejects a control request when the visible conversation does not own the run", async () => {
        const run = { id: "run", userId: "user", conversationId: "conversation-a", status: "running", tasks: [] };
        mocks.getAgentRun.mockResolvedValue(run);

        const response = await POST(
            new Request("http://localhost/api/agent/runs/run/cancel", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ conversationId: "conversation-b" }),
            }),
            { params: Promise.resolve({ id: "run", action: "cancel" }) },
        );

        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({ msg: "当前对话与 Agent 任务不匹配" });
        expect(mocks.setAgentRunStatus).not.toHaveBeenCalled();
        expect(mocks.fetchInternalApi).not.toHaveBeenCalled();
        expect(mocks.scheduleGenerationTask).not.toHaveBeenCalled();
    });

    it("rejects an empty expected conversation before reading or changing the run", async () => {
        const response = await POST(
            new Request("http://localhost/api/agent/runs/run/cancel", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ conversationId: " " }),
            }),
            { params: Promise.resolve({ id: "run", action: "cancel" }) },
        );

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ msg: "对话标识无效" });
        expect(mocks.getAgentRun).not.toHaveBeenCalled();
        expect(mocks.setAgentRunStatus).not.toHaveBeenCalled();
    });

    it("uses the Run owner's Worker context when an admin cancels another user's children", async () => {
        mocks.currentUser.mockResolvedValue({ id: "admin", role: "admin" });
        const run = { id: "run", userId: "owner", status: "running", tasks: [{ id: "image", type: "image", status: "running", taskId: "image-one" }] };
        let current = run;
        mocks.getAgentRun.mockImplementation(async () => current);
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => (current = { ...current, ...patch }));
        mocks.setAgentRunStatus.mockImplementation(async (_run, status) => (current = { ...current, status }));
        mocks.fetchInternalApi.mockImplementation(async () => Response.json({ task: { status: "cancelled" } }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/cancel", { method: "POST", headers: { cookie: "admin-session" } }), { params: Promise.resolve({ id: "run", action: "cancel" }) });

        expect(response.status).toBe(200);
        expect(mocks.fetchInternalApi).toHaveBeenCalledWith(
            "http://localhost/api/image-tasks/image-one",
            expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer worker-token", "x-vozeb-pro-worker-user-id": "owner" }) }),
        );
        expect(mocks.fetchInternalApi).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: expect.objectContaining({ cookie: "worker-context:owner" }) }));
    });

    it("binds an admin's video quote confirmation to the Run owner", async () => {
        mocks.currentUser.mockResolvedValue({ id: "admin", role: "admin" });
        const quote = { copyIndex: 1, quote: { targetId: "run:task:1:1", outputSeconds: 5, referenceSeconds: 5, totalSeconds: 10, points: 100, units: 5, fingerprint: "fingerprint", expiresAt: Date.now() + 60_000, confirmation: "signature" } };
        const run = { id: "run", userId: "owner", status: "awaiting_confirmation", videoQuoteDigest: "digest", tasks: [{ id: "task", type: "video", status: "ready", videoQuotes: [quote], dependencies: [] }] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/confirm", { method: "POST", headers: { cookie: "admin-session", "Content-Type": "application/json" }, body: JSON.stringify({ quoteDigest: "digest" }) }), { params: Promise.resolve({ id: "run", action: "confirm" }) });

        expect(response.status).toBe(200);
        expect(mocks.quoteAgentVideoTasks).toHaveBeenCalledWith(expect.objectContaining({ run, cookie: "worker-context:owner" }));
        expect(mocks.runGenerationTaskRecoveryBatch).toHaveBeenCalledWith(expect.objectContaining({ cookie: "worker-context:owner", taskIds: ["run"] }));
    });

    it("delivers the held-back canvas plan ops when a canvas video quote is confirmed", async () => {
        const quote = { copyIndex: 1, quote: { targetId: "run:task:1:1", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 3, units: 1, fingerprint: "fingerprint", expiresAt: Date.now() + 60_000, confirmation: "signature" } };
        const ops = [{ type: "add_node", id: "output-run-0-0", nodeType: "image" }];
        const run = { id: "run", userId: "user", surface: "canvas", status: "awaiting_confirmation", videoQuoteDigest: "digest", pendingCanvasPlan: { ops, reply: "好的" }, tasks: [{ id: "task", type: "video", status: "ready", videoQuotes: [quote], dependencies: [] }] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteDigest: "digest" }) }), { params: Promise.resolve({ id: "run", action: "confirm" }) });

        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", expect.objectContaining({ status: "planning", pendingCanvasPlan: undefined }), { type: "canvas.ops", data: { ops, reply: "好的", quoteConfirmed: true } }, ["awaiting_confirmation"], undefined, "digest");
    });

    it("requires the delete digest before deleting canvas nodes and completes a delete-only run", async () => {
        const ops = [{ type: "delete_node", ids: ["draft-1"] }];
        const deleteConfirmation = { digest: "delete-digest", message: "将删除 1 个节点：「旧草稿」", nodes: [{ id: "draft-1", ref: "n1", title: "旧草稿", type: "text" }] };
        const run = { id: "run", userId: "user", surface: "canvas", status: "awaiting_confirmation", deleteConfirmation, pendingCanvasPlan: { ops, reply: "好的" }, tasks: [] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));
        const confirm = (body: Record<string, unknown>) => POST(new Request("http://localhost/api/agent/runs/run/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: "run", action: "confirm" }) });

        const stale = await confirm({ deleteDigest: "other" });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ msg: "待删除的节点已变化，请检查后重新确认" });
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();

        const response = await confirm({ deleteDigest: "delete-digest" });
        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", expect.objectContaining({ status: "completed", deleteConfirmation: undefined, pendingCanvasPlan: undefined }), { type: "canvas.ops", data: { ops, reply: "好的", deleteConfirmed: true } }, ["awaiting_confirmation"]);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", {}, { type: "run.completed", data: { completed: 0, reply: "已删除所选节点。" } }, ["completed"]);
    });

    it("resumes generation tasks after the delete confirmation", async () => {
        const deleteConfirmation = { digest: "delete-digest", message: "m", nodes: [{ id: "draft-1", title: "旧草稿", type: "text" }] };
        const run = { id: "run", userId: "user", surface: "canvas", status: "awaiting_confirmation", deleteConfirmation, pendingCanvasPlan: { ops: [{ type: "delete_node", ids: ["draft-1"] }] }, tasks: [{ id: "task", type: "image", status: "ready", dependencies: [] }] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/confirm", { method: "POST", headers: { "Content-Type": "application/json", cookie: "session=1" }, body: JSON.stringify({ deleteDigest: "delete-digest" }) }), { params: Promise.resolve({ id: "run", action: "confirm" }) });

        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", expect.objectContaining({ status: "planning", deleteConfirmation: undefined }), expect.objectContaining({ type: "canvas.ops" }), ["awaiting_confirmation"]);
        expect(mocks.scheduleGenerationTask).toHaveBeenCalledWith("agent", "run", expect.objectContaining({ executionPhase: "created", lastUpstreamStatus: "delete_confirmed" }));
    });

    it("keeps the plain confirmation event when no canvas plan is pending", async () => {
        const quote = { copyIndex: 1, quote: { targetId: "run:task:1:1", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 3, units: 1, fingerprint: "fingerprint", expiresAt: Date.now() + 60_000, confirmation: "signature" } };
        const run = { id: "run", userId: "user", surface: "chat", status: "awaiting_confirmation", videoQuoteDigest: "digest", tasks: [{ id: "task", type: "video", status: "ready", videoQuotes: [quote], dependencies: [] }] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));

        const response = await POST(new Request("http://localhost/api/agent/runs/run/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteDigest: "digest" }) }), { params: Promise.resolve({ id: "run", action: "confirm" }) });

        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", expect.objectContaining({ status: "planning" }), { type: "run.quote.confirmed" }, ["awaiting_confirmation"], undefined, "digest");
    });

    it("refreshes remaining video copy quotes against the in-flight attempt when resuming", async () => {
        const task = {
            id: "video-task",
            type: "video",
            status: "running",
            attempts: 1,
            taskId: undefined,
            childTasks: [{ copyIndex: 1, id: "created-child", status: "pending" }],
            videoQuotes: [
                { copyIndex: 1, quote: { targetId: "run:video-task:1:1", points: 100, units: 5, expiresAt: Date.now() + 60_000 } },
                { copyIndex: 2, quote: { targetId: "run:video-task:1:2", points: 100, units: 5, expiresAt: Date.now() + 60_000 } },
            ],
            dependencies: [],
            count: 2,
        };
        const run = { id: "run", clientRequestId: "run", userId: "user", status: "paused", videoQuoteDigest: "digest", tasks: [task] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));
        mocks.setAgentRunStatus.mockResolvedValue({ ...run, status: "running" });
        mocks.quoteAgentVideoTasks.mockImplementation(async ({ tasks }) => ({ tasks, videoQuoteDigest: "digest" }));

        const response = await POST(request(), context());

        expect(response.status).toBe(200);
        expect(mocks.quoteAgentVideoTasks).toHaveBeenCalledWith(expect.objectContaining({
            attemptOverrides: new Map([["video-task", 1]]),
            copyIndexes: new Map([["video-task", [2]]]),
        }));
    });

    it("keeps the in-flight attempt when confirming refreshed quotes for a partially submitted video task", async () => {
        const task = {
            id: "video-task",
            type: "video",
            status: "needs_review",
            attempts: 1,
            childTasks: [{ copyIndex: 1, id: "created-child", attempt: 1, status: "pending" }],
            videoQuotes: [
                { copyIndex: 1, quote: { targetId: "run:video-task:1:1", points: 100, units: 5, expiresAt: Date.now() + 60_000 } },
                { copyIndex: 2, quote: { targetId: "run:video-task:1:2", points: 100, units: 5, expiresAt: Date.now() + 60_000 } },
            ],
            dependencies: [],
            count: 2,
        };
        const run = { id: "run", clientRequestId: "run", userId: "user", status: "awaiting_confirmation", videoQuoteDigest: "digest", tasks: [task] };
        mocks.getAgentRun.mockResolvedValue(run);
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ ...run, ...patch }));

        const response = await POST(
            new Request("http://localhost/api/agent/runs/run/confirm", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ quoteDigest: "digest" }),
            }),
            { params: Promise.resolve({ id: "run", action: "confirm" }) },
        );

        expect(response.status).toBe(200);
        expect(mocks.quoteAgentVideoTasks).toHaveBeenCalledWith(expect.objectContaining({
            attemptOverrides: new Map([["video-task", 1]]),
            taskIds: new Set(["video-task"]),
            copyIndexes: new Map([["video-task", [2]]]),
        }));
    });
});

function request() {
    return new Request("http://localhost/api/agent/runs/run/resume", { method: "POST" });
}

function context() {
    return { params: Promise.resolve({ id: "run", action: "resume" }) };
}

describe("Agent Run image tool report", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.currentUser.mockResolvedValue({ id: "user", role: "user" });
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", surface: "canvas", status: "completed", tasks: [], assetIds: [] });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ id: "run", userId: "user", surface: "canvas", status: "completed", tasks: [], assetIds: [], ...patch }));
        mocks.listCreativeRunEvents.mockResolvedValue([{ type: "canvas.ops", data: { ops: [{ type: "run_image_tool", nodeId: "image-1", tool: "remove_background" }] } }]);
    });

    const report = (body: unknown) => POST(new Request("http://localhost/api/agent/runs/run/image-tool", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: "run", action: "image-tool" }) });

    it("writes a failed browser-side image tool back onto a completed run", async () => {
        const response = await report({ nodeId: "image-1", tool: "remove_background", status: "failed", error: "识别不到主体" });

        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith(
            "run",
            { imageToolResults: [expect.objectContaining({ nodeId: "image-1", tool: "remove_background", status: "failed", error: "识别不到主体" })] },
            { type: "run.image_tool.reported", data: { nodeId: "image-1", tool: "remove_background", status: "failed", error: "识别不到主体" } },
            expect.arrayContaining(["completed", "failed"]),
        );
        const payload = (await response.json()) as { data: { run: { imageToolResults?: Array<{ status: string }> } } };
        expect(payload.data.run.imageToolResults?.[0]?.status).toBe("failed");
    });

    it("rejects tools the run never planned and invalid payloads", async () => {
        expect((await report({ nodeId: "image-2", tool: "remove_background", status: "completed" })).status).toBe(409);
        expect((await report({ nodeId: "image-1", tool: "explode", status: "completed" })).status).toBe(400);
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();
    });
});

describe("Agent Run live canvas and applied acknowledgement", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.currentUser.mockResolvedValue({ id: "user", role: "user" });
        mocks.updateAgentRunById.mockImplementation(async (_id, patch) => ({ id: "run", userId: "user", surface: "canvas", status: "planning", tasks: [], assetIds: [], ...patch }));
    });

    const post = (action: string, body: unknown) => POST(new Request(`http://localhost/api/agent/runs/run/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: "run", action }) });

    it("stores the browser's unsaved canvas while the run is planning, and refuses it afterwards", async () => {
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", surface: "canvas", projectId: "p", status: "planning", tasks: [], assetIds: [] });
        const response = await post("canvas-live", { snapshot: { title: "t", nodes: [{ id: "a", type: "text", title: "文案", metadata: { content: "未保存" } }], connections: [] } });
        expect(response.status).toBe(200);
        const patch = mocks.updateAgentRunById.mock.calls[0]![1] as { liveCanvas: { snapshot: { nodes: Array<{ id: string; metadata: { content?: string } }> }; reportedAt: number } };
        expect(patch.liveCanvas.snapshot.nodes[0]).toMatchObject({ id: "a", metadata: { content: "未保存" } });
        expect(patch.liveCanvas.reportedAt).toBeGreaterThan(0);
        expect((await post("canvas-live", { snapshot: "bad" })).status).toBe(400);

        mocks.updateAgentRunById.mockClear();
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", surface: "canvas", status: "completed", tasks: [], assetIds: [] });
        expect((await post("canvas-live", { snapshot: { nodes: [] } })).status).toBe(409);
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();
    });

    it("records that the browser applied the results once", async () => {
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", surface: "canvas", status: "completed", tasks: [], assetIds: [] });
        expect((await post("canvas-applied", {})).status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", { canvasClientAppliedAt: expect.any(Number) }, undefined, expect.arrayContaining(["completed"]));
        mocks.updateAgentRunById.mockClear();
        mocks.getAgentRun.mockResolvedValue({ id: "run", userId: "user", surface: "canvas", status: "completed", canvasClientAppliedAt: 1, tasks: [], assetIds: [] });
        expect((await post("canvas-applied", {})).status).toBe(200);
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();
    });
});

describe("Agent Run steer and answer", () => {
    let current: Record<string, unknown>;
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.currentUser.mockResolvedValue({ id: "user", role: "user" });
        current = { id: "run", userId: "user", conversationId: "conv", surface: "canvas", status: "running", executionId: "exec", tasks: [], assetIds: [] };
        mocks.getAgentRun.mockImplementation(async () => ({ ...current }));
        mocks.updateAgentRunInteraction.mockImplementation(async (_id: string, mutate: (run: Record<string, unknown>) => { patch: Record<string, unknown> } | null, allowed?: string[]) => {
            if (allowed && !allowed.includes(String(current.status))) return null;
            const result = mutate({ ...current });
            if (!result) return null;
            current = { ...current, ...result.patch };
            return { ...current };
        });
    });

    const post = (action: string, body: unknown) => POST(new Request(`http://localhost/api/agent/runs/run/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: "run", action }) });

    it("accepts a steer while planning and refuses it once the plan has tasks", async () => {
        const response = await post("steer", { text: "  改成竖版 ", conversationId: "conv" });
        expect(response.status).toBe(200);
        expect(current.steers).toEqual([expect.objectContaining({ text: "改成竖版" })]);
        expect((await post("steer", { text: "  " })).status).toBe(400);
        expect((await post("steer", { text: "x", conversationId: "other" })).status).toBe(409);
        current = { ...current, tasks: [{ id: "t1" }] };
        expect((await post("steer", { text: "再改" })).status).toBe(409);
    });

    it("answers a pending question once", async () => {
        current = { ...current, questions: [{ id: "ask-1", questions: [{ id: "q1", question: "要几张？" }], askedAt: 1, expiresAt: Date.now() + 60_000 }] };
        expect((await post("answer", { questionId: "ask-1", answers: [] })).status).toBe(400);
        const response = await post("answer", { questionId: "ask-1", answers: [{ id: "q1", answer: "4 张" }] });
        expect(response.status).toBe(200);
        expect((current.questions as Array<{ answers?: unknown }>)[0]!.answers).toEqual([{ id: "q1", answer: "4 张" }]);
        expect((await post("answer", { questionId: "ask-1", skip: true })).status).toBe(409);
        expect((await post("answer", {})).status).toBe(400);
    });
});

describe("Agent Run budget confirmation and undo", () => {
    let current: Record<string, unknown>;
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.currentUser.mockResolvedValue({ id: "user", role: "user" });
        mocks.countActive.mockResolvedValue(0);
        mocks.getAuthSettings.mockReset().mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.getAgentRun.mockImplementation(async () => ({ ...current }));
        mocks.updateAgentRunById.mockImplementation(async (_id: string, patch: Record<string, unknown>, _event: unknown, allowed?: string[]) => {
            if (allowed && !allowed.includes(String(current.status))) return null;
            current = { ...current, ...patch };
            return { ...current };
        });
    });

    const post = (action: string, body: unknown) => POST(new Request(`http://localhost/api/agent/runs/run/${action}`, { method: "POST", headers: { "Content-Type": "application/json", cookie: "session=1" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: "run", action }) });
    const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "image", title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {}, ...extra });

    it("needs the budget digest, then releases the held plan and resumes the tasks", async () => {
        const ops = [{ type: "add_node", id: "n1", nodeType: "image" }];
        current = { id: "run", userId: "user", surface: "canvas", status: "awaiting_confirmation", budget: { limitPoints: 10, source: "conversation" }, budgetConfirmation: { digest: "budget-digest", estimatedPoints: 24, limitPoints: 10, spentPoints: 2 }, pendingCanvasPlan: { ops, reply: "好的" }, tasks: [{ id: "t", type: "image", status: "ready", dependencies: [] }] };
        const stale = await post("confirm", { budgetDigest: "old" });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ msg: "预计花费已变化，请检查后重新确认" });
        expect(mocks.updateAgentRunById).not.toHaveBeenCalled();

        const response = await post("confirm", { budgetDigest: "budget-digest" });
        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", expect.objectContaining({ status: "planning", budgetConfirmation: undefined, pendingCanvasPlan: undefined }), { type: "canvas.ops", data: { ops, reply: "好的", budgetConfirmed: true } }, ["awaiting_confirmation"]);
        expect(mocks.scheduleGenerationTask).toHaveBeenCalledWith("agent", "run", expect.objectContaining({ executionPhase: "created", lastUpstreamStatus: "budget_confirmed" }));
    });

    it("asks for the delete confirmation next when the same plan also deletes nodes", async () => {
        const deleteConfirmation = { digest: "delete-digest", message: "将删除 1 个节点", nodes: [{ id: "a", ref: "n1", title: "旧图", type: "image" }] };
        current = { id: "run", userId: "user", surface: "canvas", status: "awaiting_confirmation", budgetConfirmation: { digest: "bd", estimatedPoints: 30, limitPoints: 10, spentPoints: 0 }, deleteConfirmation, pendingCanvasPlan: { ops: [], reply: "r" }, tasks: [] };
        const response = await post("confirm", { budgetDigest: "bd" });
        expect(response.status).toBe(200);
        expect(mocks.updateAgentRunById).toHaveBeenCalledWith("run", { budgetConfirmation: undefined }, expect.objectContaining({ type: "run.delete_confirmation_required", data: expect.objectContaining({ deleteDigest: "delete-digest" }) }), ["awaiting_confirmation"]);
        expect(current.deleteConfirmation).toBeTruthy();
        expect(mocks.scheduleGenerationTask).not.toHaveBeenCalled();
    });

    it("merges the browser journal, serves it for the undo plan, and records a client undo once", async () => {
        current = { id: "run", userId: "user", surface: "canvas", projectId: "p", status: "completed", tasks: [], assetIds: [] };
        const journal = { nodes: [{ id: "n1", before: null, after: node("n1") }], connectionsAdded: [], connectionsRemoved: [], updatedAt: 5 };
        const reported = await post("canvas-journal", { journal });
        expect(await reported.json()).toMatchObject({ data: { accepted: true, nodeCount: 1 } });
        expect((current.canvasJournal as { runId: string; nodes: unknown[] }).runId).toBe("run");

        const plan = await post("undo", { phase: "plan" });
        expect(await plan.json()).toMatchObject({ data: { journal: { runId: "run", nodes: [{ id: "n1", before: null }] } } });

        const undone = await post("undo", { phase: "client", result: { revertedNodeIds: ["n1"], conflicts: [{ id: "n2", title: "改过的图", reason: "user_edited" }, { id: "x", reason: "bogus" }] } });
        expect(undone.status).toBe(200);
        expect(current.canvasUndo).toMatchObject({ mode: "client", revertedNodeIds: ["n1"], conflicts: [{ id: "n2", title: "改过的图", reason: "user_edited" }] });
        expect(mocks.updateAgentRunById).toHaveBeenLastCalledWith("run", { canvasUndo: expect.any(Object) }, { type: "run.canvas.undone", data: { mode: "client", revertedCount: 1, conflicts: [{ title: "改过的图", reason: "user_edited" }] } }, ["completed", "failed", "cancelled"]);

        expect((await post("undo", { phase: "client", result: {} })).status).toBe(409);
        expect(await (await post("canvas-journal", { journal })).json()).toMatchObject({ data: { accepted: false } });
    });

    it("refuses undo while the run is still working or outside the canvas", async () => {
        current = { id: "run", userId: "user", surface: "canvas", status: "running", tasks: [], assetIds: [] };
        const running = await post("undo", { phase: "plan" });
        expect(running.status).toBe(409);
        expect(await running.json()).toMatchObject({ msg: "任务结束后才能撤销本次改动" });
        current = { id: "run", userId: "user", surface: "chat", status: "completed", tasks: [], assetIds: [] };
        expect((await post("undo", { phase: "plan" })).status).toBe(409);
        expect((await post("canvas-journal", { journal: {} })).status).toBe(400);
    });
});
