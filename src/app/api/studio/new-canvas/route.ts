import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { getLianjingToken, lianjingFetch } from "@/lib/server/lianjing/client";

/**
 * 在连镜创建一张新画布并返回其编码 id。
 * 供「专业画布」切换按钮使用：先建后开，跳过连镜的画布列表页。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    // 仅依赖 SSO 票据桥（STUDIO_SSO_SECRET 已配置即启用）；双画布切换入口用
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    try {
        const token = await getLianjingToken(user.id, user.displayName || user.username);
        const body = await request.json().catch(() => ({}));
        const title = typeof body?.title === "string" && body.title.trim() ? body.title.trim().slice(0, 80) : "专业画布";
        const canvas = await lianjingFetch<{ id?: string | number }>(token, "/api/v1/canvas", {
            method: "POST",
            body: { title, payload_json: { nodes: [], edges: [] } },
            timeoutMs: 15_000,
        });
        if (!canvas?.id) return NextResponse.json({ error: "创建画布失败" }, { status: 502 });
        return NextResponse.json({ canvasId: String(canvas.id) }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        const err = error as { message?: string };
        console.error("Lianjing new canvas failed", { message: err.message });
        return NextResponse.json({ error: err.message || "创建连镜画布失败" }, { status: 502 });
    }
}
