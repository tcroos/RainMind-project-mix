import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { signStudioTicket } from "@/lib/server/studio-ticket";
import { studioOrigin } from "@/lib/studio-origin";

export async function POST() {
    const origin = studioOrigin();
    const secret = process.env.STUDIO_ADMIN_SSO_SECRET;
    const allowedUser = process.env.STUDIO_ADMIN_RAINMIND_USER_ID;
    if (process.env.NODE_ENV !== "development" || origin !== "http://localhost:5173" || !allowedUser || !secret || Buffer.byteLength(secret) < 32 || secret === process.env.STUDIO_SSO_SECRET) return new NextResponse(null, { status: 404 });
    const user = await getCurrentUser();
    if (!user || user.id !== allowedUser || user.role !== "admin" || user.status !== "active") return new NextResponse(null, { status: 403 });
    const ticket = signStudioTicket({ userId: user.id, displayName: "" }, secret, undefined, "lianjing-admin");
    return NextResponse.json({ ticket, origin }, { headers: { "Cache-Control": "no-store" } });
}
