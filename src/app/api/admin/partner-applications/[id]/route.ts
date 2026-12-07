import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { readJsonBody } from "@/lib/auth/request";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { updatePartnerApplicationStatus, type PartnerApplicationStatus } from "@/lib/server/partner-application-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID: PartnerApplicationStatus[] = ["pending", "processing", "processed", "rejected"];

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (!hasAdminPermission(user, "content.manage")) return NextResponse.json({ error: "当前管理员没有内容管理权限" }, { status: 403 });
    const { id } = await params;
    try {
        const body = await readJsonBody<{ status?: unknown; remark?: unknown }>(request);
        const status = body.status as PartnerApplicationStatus;
        if (!VALID.includes(status)) return NextResponse.json({ error: "无效状态" }, { status: 400 });
        const remark = typeof body.remark === "string" ? body.remark.trim().slice(0, 500) : undefined;
        const updated = await updatePartnerApplicationStatus(id, status, remark);
        if (!updated) return NextResponse.json({ error: "申请不存在" }, { status: 404 });
        await safeRecordAuditLog({
            action: "admin.partner-application.status",
            actor: auditActorFromRequest(request, user),
            target: { type: "partner_application", id },
            metadata: { status },
        });
        return NextResponse.json(updated);
    } catch (error) {
        console.error("Partner application update failed", error);
        return NextResponse.json({ error: error instanceof Error ? error.message : "更新失败" }, { status: 500 });
    }
}
