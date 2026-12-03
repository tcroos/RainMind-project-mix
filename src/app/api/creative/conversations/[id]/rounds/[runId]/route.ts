import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { deleteCreativeRoundForUser } from "@/lib/server/creative-round-deletion";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    const { id, runId } = await params;
    try {
        const deleted = await deleteCreativeRoundForUser(user.id, id, runId);
        return NextResponse.json({ code: 0, data: { deleted: deleted > 0 }, msg: deleted ? "本批次已删除" : "没有可删除的内容" });
    } catch (error) {
        console.error("Delete creative round failed", error);
        return NextResponse.json({ code: 500, data: null, msg: "删除本批次失败，请稍后重试" }, { status: 500 });
    }
}
