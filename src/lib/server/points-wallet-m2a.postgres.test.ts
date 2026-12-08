import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { initializePostgresSchema, postgresQuery, withPostgresTransaction } from "./database";
import { chargeInternalPoints, getPointsWalletSnapshot, PointsWalletConflictError, refundInternalPoints } from "./points-wallet-service";

// The fixture writes settings and ledger rows; require a dedicated, loopback-only test DB.
const testUrl = process.env.M2A_TEST_DATABASE_URL;
const enabled = Boolean(testUrl);
const now = new Date("2026-07-22T15:59:00Z");
const nextDay = new Date("2026-07-22T16:01:00Z");

describe.skipIf(!enabled)("M2-A PostgreSQL wallet", () => {
    const users: string[] = [];

    beforeAll(async () => {
        const url = new URL(testUrl!);
        if (url.hostname !== "127.0.0.1" || url.pathname !== "/rainmind_m2a_pg") throw new Error("M2A_TEST_DATABASE_URL must target the disposable local rainmind_m2a_pg database");
        process.env.DATABASE_URL = testUrl;
        process.env.VOZEB_PRO_DATABASE_PROVIDER = "postgres";
        process.env.VOZEB_PRO_TIME_ZONE = "Asia/Shanghai";
        await initializePostgresSchema();
        await postgresQuery("UPDATE app_settings SET free_daily_points_enabled = true, free_daily_points = 6, entitlements_enabled = true WHERE id = 'default'");
    }, 30_000);

    afterEach(async () => {
        await postgresQuery("DELETE FROM users WHERE id = ANY($1::text[])", [users.splice(0)]);
    });

    async function fixture() {
        const userId = randomUUID();
        users.push(userId);
        await postgresQuery("INSERT INTO users (id, username, display_name, password_hash, points_balance) VALUES ($1, $1, 'M2-A fixture', 'unused', 4)", [userId]);
        return { userId, model: "studio-video", usageKind: "video" as const, description: "PG fixture", now, idempotencyKey: `charge:${userId}`, amount: 10 };
    }

    it("waits on the transaction advisory lock and deduplicates one charge key across users", async () => {
        const input = await fixture();
        const second = await fixture();
        const lockKey = `internal-billing:${input.idempotencyKey}`;
        let requests: Promise<PromiseSettledResult<Awaited<ReturnType<typeof chargeInternalPoints>>>[]> | undefined;
        await withPostgresTransaction(async (client) => {
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey]);
            requests = Promise.allSettled([
                chargeInternalPoints(input),
                chargeInternalPoints({ ...second, idempotencyKey: input.idempotencyKey }),
            ]);
            await vi.waitFor(async () => {
                const waiting = await postgresQuery("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid::bigint = (hashtext($1)::bigint & 4294967295)", [lockKey]);
                expect(waiting.rows[0].n).toBe(2);
            }, { timeout: 3_000 });
        });
        const outcomes = await requests!;
        const success = outcomes.find((outcome) => outcome.status === "fulfilled");
        const conflict = outcomes.find((outcome) => outcome.status === "rejected");
        expect(success?.value).toMatchObject({ chargedAmount: 10, permanentCharged: 4, dailyCharged: 6 });
        expect(conflict?.reason).toBeInstanceOf(PointsWalletConflictError);
        expect((await postgresQuery("SELECT count(*)::int AS n FROM point_records WHERE idempotency_key = $1", [input.idempotencyKey])).rows[0].n).toBe(1);
        const winner = success?.value.userId === input.userId ? input : { ...second, idempotencyKey: input.idempotencyKey };
        expect(await chargeInternalPoints({ ...winner, now: nextDay })).toEqual(success?.value);
    });

    it.each([[4, 4, 0], [6, 4, 2], [10, 4, 6]])("restores same-day refund %s across the original two buckets", async (amount, permanentRefunded, dailyRefunded) => {
        const input = await fixture();
        await chargeInternalPoints(input);
        expect(await refundInternalPoints({ ...input, idempotencyKey: `refund:${input.userId}`, sourceIdempotencyKey: input.idempotencyKey, amount }))
            .toMatchObject({ requestedAmount: amount, refundedAmount: amount, permanentRefunded, dailyRefunded, expiredDailyAmount: 0 });
        expect(await getPointsWalletSnapshot(input.userId, { now })).toMatchObject({ permanentPoints: permanentRefunded, dailyPoints: dailyRefunded });
        expect((await postgresQuery("SELECT points_spent::float8 AS points, units::float8 AS units FROM quota_usage WHERE user_id = $1", [input.userId])).rows)
            .toEqual([{ points: 10 - amount, units: amount === 10 ? 0 : 1 }]);
    });

    it("validates original amounts on cross-day retry and preserves the unique source fence", async () => {
        const input = await fixture();
        const charge = await chargeInternalPoints(input);
        const refund = { ...input, idempotencyKey: `refund:${input.userId}`, sourceIdempotencyKey: input.idempotencyKey, now: nextDay, amount: 6 };
        const both = await Promise.all([refundInternalPoints(refund), refundInternalPoints(refund)]);
        expect(both[0]).toMatchObject({ refundedAmount: 4, expiredDailyAmount: 2, requestedAmount: 6, permanentRefunded: 4, dailyRefunded: 0 });
        expect(both[1]).toEqual(both[0]);
        await expect(refundInternalPoints({ ...refund, amount: 4 })).rejects.toBeInstanceOf(PointsWalletConflictError);
        await expect(refundInternalPoints({ ...refund, idempotencyKey: `extra:${input.userId}` })).rejects.toBeInstanceOf(PointsWalletConflictError);
        await expect(postgresQuery("INSERT INTO point_records (id, user_id, type, amount, balance_after, description, source_record_id) VALUES ($1, $2, 'refund', 0, 0, 'duplicate fixture', $3)", [randomUUID(), input.userId, charge.recordId]))
            .rejects.toMatchObject({ code: "23505", constraint: expect.stringMatching(/point_records_refund_source_idx$/) });
        expect(await getPointsWalletSnapshot(input.userId, { now: nextDay })).toMatchObject({ permanentPoints: 4, dailyPoints: 6 });
    });

    it("does not refund the replacement daily grant after a same-day assignment switch and return", async () => {
        const input = await fixture();
        const start = new Date("2026-07-22T08:00:00Z");
        const switchTime = new Date("2026-07-22T09:00:00Z");
        const returnTime = new Date("2026-07-22T10:00:00Z");
        const assignment = randomUUID();
        await chargeInternalPoints({ ...input, now: start });
        await postgresQuery("INSERT INTO user_plan_assignments (id, user_id, plan_id, starts_at, ends_at, metadata) VALUES ($1, $2, 'free', $3, $4, '{\"dailyPoints\":6}')", [assignment, input.userId, switchTime, returnTime]);
        await chargeInternalPoints({ ...input, idempotencyKey: `${input.idempotencyKey}:away`, amount: 3, now: switchTime });
        await chargeInternalPoints({ ...input, idempotencyKey: `${input.idempotencyKey}:back`, amount: 3, now: returnTime });
        expect(await refundInternalPoints({ ...input, idempotencyKey: `refund:${input.userId}`, sourceIdempotencyKey: input.idempotencyKey, amount: 6 }))
            .toMatchObject({ refundedAmount: 4, dailyRefunded: 0, expiredDailyAmount: 2 });
    });
});
