import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { listPartnerApplications } from "@/lib/server/partner-application-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (!hasAdminPermission(user, "content.manage")) return NextResponse.json({ error: "当前管理员没有内容管理权限" }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const data = await listPartnerApplications({
        page: Number(params.get("page")) || 1,
        pageSize: Number(params.get("pageSize")) || 20,
        status: params.get("status") || undefined,
        keyword: params.get("keyword") || undefined,
    });
    return NextResponse.json(data);
}
