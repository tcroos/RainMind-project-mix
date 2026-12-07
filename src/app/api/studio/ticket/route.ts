import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { signStudioTicket } from "@/lib/server/studio-ticket";
import { studioOrigin } from "@/lib/studio-origin";

export async function POST() {
    const secret = process.env.STUDIO_SSO_SECRET;
    if (!studioOrigin() || !secret || Buffer.byteLength(secret) < 32) return NextResponse.json({ error: "Studio disabled" }, { status: 404 });
    const user = await getCurrentUser();
    if (!user || user.status !== "active") return NextResponse.json({ error: "Login required" }, { status: 401 });
    const externalUserId = user.id;
    const ticket = signStudioTicket({ userId: externalUserId, displayName: (user.displayName || user.username).slice(0, 64) }, secret);
    return NextResponse.json({ ticket, externalUserId }, { headers: { "Cache-Control": "no-store" } });
}
