import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { getNewApiModelHealth, isNewApiHealthConfigured } from "@/lib/server/newapi-channel-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 前端模型选择弹窗的健康数据源：按上游模型名索引的 {status, responseTimeMs, testedAt} */
export async function GET() {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    const data = await getNewApiModelHealth();
    return NextResponse.json({ code: 0, data: { health: data, configured: await isNewApiHealthConfigured() }, msg: "OK" });
}
