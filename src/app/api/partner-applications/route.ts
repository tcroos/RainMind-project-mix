import { NextResponse } from "next/server";

import { readJsonBodyResult } from "@/lib/auth/request";
import { checkRateLimit } from "@/lib/server/security";
import { createPartnerApplication } from "@/lib/server/partner-application-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TAGS = 10;

function clean(value: unknown, max: number): string {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(request: Request) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
    const rate = await checkRateLimit(`partner-application:${ip}`, { maxRequests: 5, windowMs: 60 * 60 * 1000 });
    if (!rate.allowed) return NextResponse.json({ error: "提交过于频繁，请稍后再试" }, { status: 429 });

    const parsed = await readJsonBodyResult<Record<string, unknown>>(request);
    if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: parsed.status });
    const body = parsed.data;

    const contactName = clean(body.contactName, 80);
    const partnerRole = clean(body.partnerRole, 80);
    const brandName = clean(body.brandName, 120);
    const siteUrl = clean(body.siteUrl, 300);
    const resourceDesc = clean(body.resourceDesc, 2000);
    const contactInfo = clean(body.contactInfo, 200);
    const rawTags = Array.isArray(body.selectedTags) ? body.selectedTags : [];

    if (!contactName || !partnerRole || !brandName || !contactInfo) {
        return NextResponse.json({ error: "请填写所有必填项" }, { status: 400 });
    }
    if (siteUrl && !/^https?:\/\//i.test(siteUrl)) {
        return NextResponse.json({ error: "网址需以 http:// 或 https:// 开头" }, { status: 400 });
    }
    const selectedTags = rawTags.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 60)).filter(Boolean).slice(0, MAX_TAGS);

    try {
        const application = await createPartnerApplication({
            contactName, partnerRole, brandName, siteUrl, resourceDesc, contactInfo, selectedTags,
        });
        return NextResponse.json({ ok: true, id: application.id }, { status: 201 });
    } catch (error) {
        console.error("Partner application submit failed", error);
        return NextResponse.json({ error: "提交失败，请稍后重试" }, { status: 500 });
    }
}
