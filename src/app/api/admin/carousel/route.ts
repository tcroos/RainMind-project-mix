import { NextResponse } from "next/server";

import { readJsonBody } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { getCarouselConfig, saveCarouselConfig } from "@/lib/server/carousel-config-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireAdmin() {
    const user = await getCurrentUser();
    if (!user) return { error: NextResponse.json({ error: "请先登录" }, { status: 401 }) };
    if (!hasAdminPermission(user, "content.manage")) return { error: NextResponse.json({ error: "当前管理员没有内容管理权限" }, { status: 403 }) };
    return { user };
}

export async function GET() {
    const auth = await requireAdmin();
    if (auth.error) return auth.error;
    return NextResponse.json({ config: await getCarouselConfig() });
}

export async function PATCH(request: Request) {
    const auth = await requireAdmin();
    if (auth.error) return auth.error;
    try {
        const body = await readJsonBody<{ slides?: unknown }>(request);
        if (!Array.isArray(body.slides)) return NextResponse.json({ error: "slides 必须是数组" }, { status: 400 });
        if (body.slides.length > 20) return NextResponse.json({ error: "轮播项最多 20 个" }, { status: 400 });
        const config = await saveCarouselConfig({ slides: body.slides });
        await safeRecordAuditLog({
            action: "admin.carousel.update",
            actor: auditActorFromRequest(request, auth.user!),
            target: { type: "carousel_config" },
            metadata: { count: config.slides.length },
        });
        return NextResponse.json({ config });
    } catch (error) {
        await safeRecordAuditLog({
            action: "admin.carousel.update",
            status: "failure",
            actor: auditActorFromRequest(request, auth.user!),
            target: { type: "carousel_config" },
            metadata: { error: error instanceof Error ? error.message : "unknown" },
        });
        console.error("Carousel config save failed", error);
        return NextResponse.json({ error: error instanceof Error ? error.message : "保存配置失败" }, { status: 500 });
    }
}
