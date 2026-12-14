import { getCurrentUser } from "@/lib/auth/session";
import { postgresQuery, isPostgresDatabaseEnabled } from "@/lib/server/database";
import { previewUrl } from "@/lib/server/transfer-preview";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    const headers = { "Cache-Control": "private, no-store" };
    const user = await getCurrentUser(request);
    if (!user) return Response.json([], { status: 401, headers });
    const ids = new URL(request.url).searchParams.getAll("id").filter(id => /^[a-zA-Z0-9_:-]{1,128}$/.test(id));
    if (!ids.length || ids.length > 24 || !isPostgresDatabaseEnabled() || !process.env.RAINMIND_PREVIEW_HOSTS) return Response.json([], { headers });
    const result = await postgresQuery<{ id: string; run_id: string; task_type: string; media: string }>(
        `SELECT id, run_id, task_type, left(coalesce(payload#>>'{providerResults,0,remoteUrl}',payload#>>'{providerResults,0,dataUrl}',payload#>>'{upstream,resultUrl}'),2049) AS media
         FROM generation_tasks WHERE user_id=$1 AND task_type IN ('image','video')
         AND status IN ('pending','running') AND expires_at > now()
         AND (id=ANY($2::text[]) OR run_id=ANY($2::text[]))
         ORDER BY created_at, id LIMIT 48`, [user.id, ids]);
    return Response.json(result.rows.flatMap(row => {
        const src = previewUrl(row.media, row.task_type);
        return src ? [{ id: row.id, runId: row.run_id, type: row.task_type, src }] : [];
    }), { headers });
}
