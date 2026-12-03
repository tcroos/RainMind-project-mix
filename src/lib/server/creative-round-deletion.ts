import { readJsonDataFile, withJsonDataFileLocks, writeJsonDataFile } from "@/lib/server/data-adapter";
import { ensurePostgresSchema, getDatabaseProvider, withPostgresTransaction } from "@/lib/server/database";
import type { RuntimeFileDatabase } from "./creative-runtime-repository";
import type { StoredGenerationTaskRecord } from "./generation-task-store";

/** 删除某一轮生成（run）：消息、该轮资产、run 事件与生成任务一并清掉；返回删除的消息数。 */
export async function deleteCreativeRoundForUser(userId: string, conversationId: string, runId: string) {
    const ownerUserId = userId.trim();
    const conversation = conversationId.trim();
    const run = runId.trim();
    if (!ownerUserId || !conversation || !run) return 0;

    if (getDatabaseProvider() === "postgres") {
        await ensurePostgresSchema();
        return withPostgresTransaction(async (client) => {
            const owned = await client.query("SELECT id FROM creative_conversations WHERE id = $1 AND user_id = $2 FOR UPDATE", [conversation, ownerUserId]);
            if (!owned.rows[0]) return 0;
            await client.query("DELETE FROM creative_run_events WHERE run_id = $1", [run]);
            await client.query("DELETE FROM generation_tasks WHERE user_id = $1 AND (id = $2 OR run_id = $2)", [ownerUserId, run]);
            await client.query(
                "DELETE FROM creative_assets WHERE user_id = $1 AND conversation_id = $2 AND (source_run_id = $3 OR message_id IN (SELECT id FROM creative_messages WHERE conversation_id = $2 AND run_id = $3))",
                [ownerUserId, conversation, run],
            );
            const removed = await client.query("DELETE FROM creative_messages WHERE conversation_id = $1 AND run_id = $2 RETURNING id", [conversation, run]);
            return removed.rows.length;
        });
    }

    return withJsonDataFileLocks(["creative-runtime.json", "generation-tasks.json"], async () => {
        const runtime = await readJsonDataFile<RuntimeFileDatabase>("creative-runtime.json", { version: 1, nextEventId: 1, conversations: [], messages: [], assets: [], events: [] });
        const owned = runtime.conversations.some((item) => item.id === conversation && item.userId === ownerUserId);
        if (!owned) return 0;
        const removedMessageIds = new Set(runtime.messages.filter((item) => item.conversationId === conversation && item.runId === run).map((item) => item.id));
        const nextRuntime: RuntimeFileDatabase = {
            ...runtime,
            messages: runtime.messages.filter((item) => !(item.conversationId === conversation && item.runId === run)),
            assets: runtime.assets.filter((item) => !(item.userId === ownerUserId && item.conversationId === conversation && (item.sourceRunId === run || (item.messageId ? removedMessageIds.has(item.messageId) : false)))),
            events: runtime.events.filter((item) => item.runId !== run),
        };
        await writeJsonDataFile("creative-runtime.json", nextRuntime);
        const tasks = await readJsonDataFile<StoredGenerationTaskRecord[]>("generation-tasks.json", []);
        await writeJsonDataFile(
            "generation-tasks.json",
            tasks.filter((task) => !(task.userId === ownerUserId && (task.id === run || task.runId === run))),
        );
        return removedMessageIds.size;
    });
}
