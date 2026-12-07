import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { getAgentRun } from "@/lib/server/agent-run-store";
import { publicAgentRun } from "@/lib/server/agent-run-public";
import { summarizeAgentRunUsage } from "@/lib/server/agent-run-usage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    const run = await getAgentRun((await params).id);
    if (!run || run.userId !== user.id) return NextResponse.json({ code: 404, data: null, msg: "Agent 任务不存在" }, { status: 404 });
    // 详情带完整用量：文本 token / 积分 + 按生成任务记录汇总的任务积分（运行中显示已花 / 预计，结束后显示合计）。
    const usage = run.surface === "canvas" && (run.usage || run.tasks.length) ? await summarizeAgentRunUsage(run) : undefined;
    return NextResponse.json({ code: 0, data: { run: { ...publicAgentRun(run), ...(usage ? { usage } : {}) } }, msg: "OK" });
}
