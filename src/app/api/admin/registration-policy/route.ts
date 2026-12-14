import { NextResponse } from "next/server";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { getCurrentUser } from "@/lib/auth/session";
import { AuthInputError } from "@/lib/auth/store-foundation";
import { readJsonBody } from "@/lib/auth/request";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { parseRegistrationPolicy } from "@/lib/registration-policy";
import { getRegistrationPolicy, saveRegistrationPolicy } from "@/lib/server/registration-policy-store";

export const runtime = "nodejs";

async function handle(request: Request, write: boolean) {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (!hasAdminPermission(user, "system.manage")) return NextResponse.json({ error: "需要系统设置权限" }, { status: 403 });
    try {
        if (!write) return NextResponse.json(await getRegistrationPolicy(), { headers: { "Cache-Control": "no-store" } });
        const body = await readJsonBody<{ policy?: unknown; revision?: number }>(request, 32768);
        if (!Number.isSafeInteger(body?.revision) || typeof body?.revision !== "number") throw new AuthInputError("缺少规则版本");
        let policy;
        try {
            policy = parseRegistrationPolicy(body.policy);
        } catch (e) {
            throw new AuthInputError(e instanceof Error ? e.message : "规则无效");
        }
        const saved = await saveRegistrationPolicy(policy, body.revision, user.id);
        await safeRecordAuditLog({
            action: "admin.registration-policy.update",
            actor: auditActorFromRequest(request, user),
            target: { type: "settings", id: "registration-policy" },
            metadata: { revision: saved.revision, mode: policy.mode, allowed: policy.allowed.length, blocked: policy.blocked.length },
        });
        return NextResponse.json(saved);
    } catch (e) {
        if (e instanceof AuthInputError) return NextResponse.json({ error: e.message }, { status: e.status });
        return NextResponse.json({ error: "暂时无法读写注册规则，请重试" }, { status: 503 });
    }
}

export function GET(request: Request) { return handle(request, false); }
export function PATCH(request: Request) { return handle(request, true); }
