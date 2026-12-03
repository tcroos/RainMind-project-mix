import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createPostgresRepositories, ensurePostgresSchema, postgresQuery } from "@/lib/server/database";

import { GenerationTaskFenceLostError, withGenerationTaskFence } from "./generation-task-fence";
import { consumePoints, refundPoints } from "./points-wallet-service";

const postgresIt = process.env.VOZEB_PRO_RUN_POSTGRES_INTEGRATION === "1" ? it : it.skip;

/**
 * Agent planning/review calls are billed through the system AI route while the executor holds the Agent task fence.
 * Their consume record is never written into a generation task's billing, so the old fence check rejected every
 * refund with 「任务租约已失效」 and the planning charge was never returned.
 */
describe("PostgreSQL refunds inside a generation task fence", () => {
    postgresIt("refunds a detached Agent planning charge while the lease is held, and still rejects foreign or lost leases", async () => {
        await ensurePostgresSchema();
        const repositories = createPostgresRepositories();
        const settings = await repositories.settings.getSettings();
        const planId = settings.settings?.defaultPlanId || settings.plans[0]?.id;
        if (!planId) throw new Error("No entitlement plan is available for the PostgreSQL integration test");

        const suffix = randomUUID();
        const userId = `test-fence-refund-${suffix}`;
        const agentTaskId = `agent-test-${suffix}`;
        const otherTaskId = `image-test-${suffix}`;
        const workerId = `worker-${suffix}`;
        const now = new Date();
        const fence = { type: "agent" as const, taskId: agentTaskId, userId, workerId, leaseUntil: Date.now() + 60_000 };
        try {
            await repositories.users.createWithNextAccountId({
                id: userId,
                username: `fence_${suffix.replaceAll("-", "").slice(0, 16)}`,
                displayName: "围栏退款测试用户",
                bio: "",
                role: "user",
                adminPermissions: [],
                status: "active",
                planId,
                pointsBalance: 100,
                passwordHash: "integration-test-only",
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
            });
            await postgresQuery(
                "INSERT INTO generation_tasks (id, user_id, task_type, status, payload, expires_at, execution_phase, worker_id, lease_until) VALUES ($1,$2,'agent','running','{}'::jsonb, now() + interval '1 day','submitting',$3, now() + interval '1 minute')",
                [agentTaskId, userId, workerId],
            );
            const consume = (key: string) => consumePoints({ userId, amount: 3, units: 1, usageKind: "text", model: "mock-text", description: "规划扣除", idempotencyKey: `system-ai:test-${key}-${suffix}`, now });
            const refund = (sourceRecordId: string, detachedFromTask?: boolean) =>
                refundPoints({ userId, sourceRecordId, idempotencyKey: `points-refund:${sourceRecordId}`, usageKind: "text", units: 1, model: "mock-text", description: "规划退款", detachedFromTask, now });

            // 1. Old behaviour stays for task-bound refunds: a fenced refund of a record no task claims is rejected.
            const planCharge = await consume("plan");
            await expect(withGenerationTaskFence(fence, () => refund(planCharge.record.id))).rejects.toBeInstanceOf(GenerationTaskFenceLostError);

            // 2. A detached planning charge is refunded under the held lease; the ledger balances.
            const refunded = await withGenerationTaskFence(fence, () => refund(planCharge.record.id, true));
            expect(refunded.applied).toBe(true);
            expect(refunded.record).toMatchObject({ type: "refund", amount: 3, sourceRecordId: planCharge.record.id });
            expect((await repositories.users.getById(userId))?.pointsBalance).toBe(100);
            // Replays stay idempotent instead of refunding twice.
            expect((await withGenerationTaskFence(fence, () => refund(planCharge.record.id, true))).applied).toBe(false);

            // 3. A record that another generation task bills is never refunded through the Agent fence.
            const foreignCharge = await consume("foreign");
            await postgresQuery(
                "INSERT INTO generation_tasks (id, user_id, task_type, status, payload, expires_at, execution_phase) VALUES ($1,$2,'image','running',$3::jsonb, now() + interval '1 day','submitting')",
                [otherTaskId, userId, JSON.stringify({ billing: { pointsRecordId: foreignCharge.record.id, pointsCost: 3 } })],
            );
            await expect(withGenerationTaskFence(fence, () => refund(foreignCharge.record.id, true))).rejects.toBeInstanceOf(GenerationTaskFenceLostError);

            // 4. A stale executor whose lease was taken over still cannot refund, even for a detached charge.
            const staleCharge = await consume("stale");
            await postgresQuery("UPDATE generation_tasks SET worker_id='someone-else' WHERE id=$1", [agentTaskId]);
            await expect(withGenerationTaskFence(fence, () => refund(staleCharge.record.id, true))).rejects.toBeInstanceOf(GenerationTaskFenceLostError);
        } finally {
            await postgresQuery("DELETE FROM generation_tasks WHERE id = ANY($1::text[])", [[agentTaskId, otherTaskId]]).catch(() => undefined);
            await repositories.users.delete(userId);
        }
    });
});
