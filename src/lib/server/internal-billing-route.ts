import { createHash, timingSafeEqual } from "node:crypto";

import { AuthInputError, QuotaExceededError } from "@/lib/auth/store-foundation";
import type { PointUsageKind } from "@/lib/auth/store-types";
import { chargeInternalPoints, getPointsWalletSnapshot, InternalBillingNotFoundError, PointsWalletConflictError, refundInternalPoints } from "./points-wallet-service";

const usageKinds = new Set<PointUsageKind>(["api", "image", "video", "audio", "text"]);

function json(body: unknown, status = 200) {
    return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function digest(value: string) {
    return createHash("sha256").update(value).digest();
}

function text(value: unknown, label: string, max: number) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max || value.includes("\0")) throw new AuthInputError(`${label} 无效`);
    return value.trim();
}

export async function handleInternalBilling(request: Request, operation: "balance" | "charge" | "refund") {
    const secret = process.env.INTERNAL_BILLING_SECRET?.trim() || "";
    if (Buffer.byteLength(secret) < 32) return json({ error: "Not found" }, 404);
    if (!timingSafeEqual(digest(secret), digest(request.headers.get("x-internal-billing-secret") || ""))) return json({ error: "Unauthorized" }, 401);

    try {
        if (operation === "balance") {
            const userId = text(new URL(request.url).searchParams.get("userId"), "userId", 160);
            const wallet = await getPointsWalletSnapshot(userId).catch((error: unknown) => {
                if (error instanceof AuthInputError) throw new InternalBillingNotFoundError("用户不存在或不可用");
                throw error;
            });
            return json({ userId, balance: wallet.totalPoints, permanentBalance: wallet.permanentPoints, dailyBalance: wallet.dailyPoints, dailyExpiresAt: wallet.dailyExpiresAt });
        }

        const jsonBody: unknown = await request.json().catch(() => null);
        if (!jsonBody || typeof jsonBody !== "object" || Array.isArray(jsonBody)) throw new AuthInputError("请求体必须为 JSON 对象");
        const body = jsonBody as Record<string, unknown>;
        const usageKind = body.usageKind as PointUsageKind;
        if (!usageKinds.has(usageKind)) throw new AuthInputError("usageKind 无效");
        if (typeof body.amount !== "number") throw new AuthInputError("amount 必须为数值");
        const input = {
            userId: text(body.userId, "userId", 160),
            amount: body.amount,
            model: text(body.model, "model", 160),
            usageKind,
            description: text(body.description, "description", 120),
            idempotencyKey: text(body.idempotencyKey, "idempotencyKey", 200),
        };
        if (operation === "charge") return json(await chargeInternalPoints(input));
        return json(await refundInternalPoints({ ...input, sourceIdempotencyKey: text(body.sourceIdempotencyKey, "sourceIdempotencyKey", 200) }));
    } catch (error) {
        if (error instanceof PointsWalletConflictError) return json({ error: error.message }, 409);
        if (error instanceof InternalBillingNotFoundError) return json({ error: error.message }, 404);
        if (error instanceof QuotaExceededError) return json({ error: error.message }, 402);
        if (error instanceof AuthInputError) return json({ error: error.message }, 400);
        throw error;
    }
}
