import { NextResponse } from "next/server";

import { getCarouselConfig } from "@/lib/server/carousel-config-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 公开读取首页轮播配置（无需登录） */
export async function GET() {
    return NextResponse.json({ config: await getCarouselConfig() }, { headers: { "Cache-Control": "no-store" } });
}
