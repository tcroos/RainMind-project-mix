import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    provider: "file" as "file" | "postgres",
    records: [] as Array<Record<string, unknown>>,
    postgresQuery: vi.fn(),
}));

vi.mock("@/lib/server/database", () => ({
    ensurePostgresSchema: vi.fn(),
    getDatabaseProvider: vi.fn(() => mocks.provider),
    postgresQuery: mocks.postgresQuery,
    withPostgresTransaction: vi.fn(),
}));
vi.mock("@/lib/server/generation-task-store", () => ({
    listStoredGenerationTaskRecords: vi.fn(async () => ({ all: structuredClone(mocks.records) })),
    withGenerationTaskFileMutation: vi.fn(async (mutate: (records: Array<Record<string, unknown>>) => Promise<{ tasks: Array<Record<string, unknown>>; result: unknown }>) => {
        const result = await mutate(structuredClone(mocks.records));
        mocks.records = structuredClone(result.tasks);
        return result.result;
    }),
}));

import { claimDueGenerationTasks, releaseOrphanedGenerationLeases } from "./generation-task-scheduler";
import { recoverInterruptedGenerationWork, recoverInterruptedGenerationWorkOnce, resetBootRecoveryForTests, serverProcessStartedAt } from "./agent-run-boot-recovery";

const NOW = 1_000_000;
const STARTED = 990_000;

function task(id: string, patch: Record<string, unknown> = {}) {
    return { id, userId: "u1", type: "agent", status: "running", payload: {}, executionPhase: "polling", nextPollAt: NOW + 60_000, createdAt: 100, updatedAt: 100, expiresAt: NOW + 3_600_000, ...patch };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.provider = "file";
    resetBootRecoveryForTests();
});

describe("releaseOrphanedGenerationLeases（文件存储）", () => {
    it("只释放上一个进程留下的有效租约，排到现在，worker 随后能立即认领", async () => {
        mocks.records = [
            task("orphan", { workerId: "old-worker", leaseUntil: NOW + 50_000, lastHeartbeatAt: STARTED - 5_000 }),
            task("mine", { workerId: "new-worker", leaseUntil: NOW + 50_000, lastHeartbeatAt: STARTED + 1_000 }),
            task("expired", { workerId: "old-worker", leaseUntil: NOW - 1, lastHeartbeatAt: STARTED - 5_000 }),
            task("review", { workerId: "admin-review:x", leaseUntil: NOW + 50_000, lastHeartbeatAt: 0 }),
            task("done", { status: "success", executionPhase: "completed", workerId: "old-worker", leaseUntil: NOW + 50_000, lastHeartbeatAt: 0 }),
            task("image", { type: "image", workerId: "old-worker", leaseUntil: NOW + 50_000, lastHeartbeatAt: STARTED - 5_000 }),
        ];
        const released = await releaseOrphanedGenerationLeases({ processStartedAt: STARTED, now: NOW });
        expect(released.map((item) => item.id).sort()).toEqual(["image", "orphan"]);
        const orphan = mocks.records.find((item) => item.id === "orphan")!;
        expect(orphan.workerId).toBeUndefined();
        expect(orphan.leaseUntil).toBeUndefined();
        expect(orphan.nextPollAt).toBe(NOW);
        expect(mocks.records.find((item) => item.id === "mine")).toMatchObject({ workerId: "new-worker" });
        expect(mocks.records.find((item) => item.id === "review")).toMatchObject({ workerId: "admin-review:x" });
        expect(mocks.records.find((item) => item.id === "done")).toMatchObject({ workerId: "old-worker" });

        const claimed = await claimDueGenerationTasks({ workerId: "new-worker", now: NOW, leaseMs: 60_000 });
        expect(claimed.map((item) => item.id).sort()).toEqual(["image", "orphan"]);
    });

    it("按类型过滤；没有启动时间时什么都不做", async () => {
        mocks.records = [task("a", { workerId: "w", leaseUntil: NOW + 1, lastHeartbeatAt: 0 }), task("b", { type: "video", workerId: "w", leaseUntil: NOW + 1, lastHeartbeatAt: 0 })];
        expect((await releaseOrphanedGenerationLeases({ processStartedAt: STARTED, now: NOW, types: ["video"] })).map((item) => item.id)).toEqual(["b"]);
        expect(await releaseOrphanedGenerationLeases({ processStartedAt: 0, now: NOW })).toEqual([]);
    });

    it("重复调用不会抢走本进程刚认领的租约", async () => {
        mocks.records = [task("orphan", { workerId: "old", leaseUntil: NOW + 50_000, lastHeartbeatAt: STARTED - 1 })];
        await releaseOrphanedGenerationLeases({ processStartedAt: STARTED, now: NOW });
        await claimDueGenerationTasks({ workerId: "new", now: NOW, leaseMs: 60_000 });
        expect(await releaseOrphanedGenerationLeases({ processStartedAt: STARTED, now: NOW + 10 })).toEqual([]);
    });
});

describe("releaseOrphanedGenerationLeases（Postgres）", () => {
    it("单条 UPDATE：心跳早于启动且超过陈旧阈值，排除管理员核对租约，返回被释放的任务", async () => {
        mocks.provider = "postgres";
        mocks.postgresQuery.mockResolvedValueOnce({ rows: [{ id: "agent-1", task_type: "agent" }] });
        const released = await releaseOrphanedGenerationLeases({ processStartedAt: STARTED, now: NOW });
        expect(released).toEqual([{ id: "agent-1", type: "agent" }]);
        const [sql, params] = mocks.postgresQuery.mock.calls[0]!;
        expect(String(sql)).toContain("SET worker_id = NULL, lease_until = NULL");
        expect(String(sql)).toContain("lease_until > now()");
        expect(String(sql)).toContain("NOT LIKE 'admin-review:%'");
        expect(String(sql)).toContain("last_heartbeat_at");
        expect(String(sql)).toContain("RETURNING id, task_type");
        expect(params).toEqual([expect.arrayContaining(["agent", "image"]), new Date(STARTED), 35_000]);
    });

    it("陈旧阈值不低于 30 秒（续期间隔 25 秒，活着的其他实例不会被抢）", async () => {
        mocks.provider = "postgres";
        mocks.postgresQuery.mockResolvedValueOnce({ rows: [] });
        await releaseOrphanedGenerationLeases({ processStartedAt: STARTED, now: NOW, staleMs: 1_000 });
        expect(mocks.postgresQuery.mock.calls[0]![1]![2]).toBe(30_000);
    });
});

describe("服务重启后的自动续跑（每进程一次）", () => {
    it("只执行一次；并发调用共用同一次", async () => {
        const release = vi.fn(async () => [{ id: "agent-1", type: "agent" as const }]);
        const [first, second] = await Promise.all([recoverInterruptedGenerationWorkOnce({ release, processStartedAt: STARTED }), recoverInterruptedGenerationWorkOnce({ release, processStartedAt: STARTED })]);
        await recoverInterruptedGenerationWorkOnce({ release, processStartedAt: STARTED });
        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith({ processStartedAt: STARTED });
        expect(first).toBe(second);
        expect(first.released).toEqual([{ id: "agent-1", type: "agent" }]);
    });

    it("失败不阻塞 worker，下次调用再试", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const release = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce([]);
        const failed = await recoverInterruptedGenerationWorkOnce({ release, processStartedAt: STARTED });
        expect(failed).toMatchObject({ released: [], error: "db down" });
        const retried = await recoverInterruptedGenerationWorkOnce({ release, processStartedAt: STARTED });
        expect(retried.error).toBeUndefined();
        expect(release).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });

    it("默认用进程启动时间", async () => {
        expect(serverProcessStartedAt(10_000, 4)).toBe(6_000);
        const release = vi.fn(async () => []);
        await recoverInterruptedGenerationWork({ release });
        const startedAt = (release.mock.calls[0] as unknown as [{ processStartedAt: number }])[0].processStartedAt;
        expect(startedAt).toBeLessThanOrEqual(Date.now());
        expect(startedAt).toBeGreaterThan(Date.now() - process.uptime() * 1000 - 1_000);
    });
});
