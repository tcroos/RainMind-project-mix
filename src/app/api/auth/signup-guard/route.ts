import { NextResponse } from "next/server";
import { getRegistrationPolicy } from "@/lib/server/registration-policy-store";
import { browserId, issueBrowserCookie, signupCookie, signupSiteKey } from "@/lib/server/signup-guard";

export const runtime = "nodejs";

export async function GET(request: Request) {
    const headers = { "Cache-Control": "private, no-store" };
    try {
        const { policy: { guard } } = await getRegistrationPolicy();
        if (!guard || guard.mode === "off") return NextResponse.json({ required: false }, { headers });
        const response = NextResponse.json({ required: guard.mode === "enforce", siteKey: signupSiteKey() }, { headers });
        if (!browserId(request)) response.cookies.set(signupCookie, issueBrowserCookie(), {
            path: "/", secure: true, httpOnly: true, sameSite: "lax", maxAge: 7 * 86400,
        });
        return response;
    } catch {
        return NextResponse.json({ error: "注册验证加载失败，请稍后重试" }, { status: 503, headers });
    }
}
