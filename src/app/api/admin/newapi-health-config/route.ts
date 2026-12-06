import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { getNewApiConfig, getNewApiConfigSummary, saveNewApiConfig } from "@/lib/server/newapi-config-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireAdmin() {
    const user = await getCurrentUser();
    if (!user) return { error: NextResponse.json({ error: "请先登录" }, { status: 401 }) };
    if (!hasAdminPermission(user, "system.manage")) return { error: NextResponse.json({ error: "当前管理员没有系统管理权限" }, { status: 403 }) };
    return { user };
}

export async function GET() {
    const auth = await requireAdmin();
    if (auth.error) return auth.error;
    return NextResponse.json({ config: await getNewApiConfigSummary() });
}

export async function PATCH(request: Request) {
    const auth = await requireAdmin();
    if (auth.error) return auth.error;

    let baseUrl = "";
    let token = "";
    try {
        const body = await readJsonBody<{ baseUrl?: unknown; token?: unknown }>(request);
        baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
        token = typeof body.token === "string" ? body.token.trim() : "";
        if (baseUrl && !/^https?:\/\//i.test(baseUrl)) return NextResponse.json({ error: "网关地址必须以 http:// 或 https:// 开头" }, { status: 400 });
        await saveNewApiConfig({ baseUrl, token });
        await safeRecordAuditLog({
            action: "admin.newapi-config.update",
            actor: auditActorFromRequest(request, auth.user!),
            target: { type: "newapi_config" },
            metadata: { baseUrl, tokenChanged: Boolean(token) },
        });
        return NextResponse.json({ config: await getNewApiConfigSummary() });
    } catch (error) {
        await safeRecordAuditLog({
            action: "admin.newapi-config.update",
            status: "failure",
            actor: auditActorFromRequest(request, auth.user!),
            target: { type: "newapi_config" },
            metadata: { error: error instanceof Error ? error.message : "unknown" },
        });
        console.error("NewAPI config save failed", error);
        return NextResponse.json({ error: error instanceof Error ? error.message : "保存配置失败" }, { status: 500 });
    }
}

/** 测试连接：用当前保存的配置拉一次 new-api 状态接口 */
export async function POST() {
    const auth = await requireAdmin();
    if (auth.error) return auth.error;
    try {
        const { baseUrl, token } = await getNewApiConfig();
        if (!baseUrl || !token) return NextResponse.json({ ok: false, message: "网关地址或 token 未配置" }, { status: 400 });
        const response = await fetch(`${baseUrl}/api/status`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(8000),
            cache: "no-store",
        });
        if (!response.ok) return NextResponse.json({ ok: false, message: `网关返回 HTTP ${response.status}` });
        return NextResponse.json({ ok: true, message: "连接正常" });
    } catch (error) {
        return NextResponse.json({ ok: false, message: error instanceof Error ? error.message : "连接失败" });
    }
}
