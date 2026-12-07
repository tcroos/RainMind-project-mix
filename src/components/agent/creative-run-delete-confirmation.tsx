"use client";

const NODE_TYPE_LABELS: Record<string, string> = { text: "文本", image: "图片", video: "视频", audio: "音频", panorama: "全景", config: "配置" };

/**
 * Agent 规划里含破坏性操作时的二次确认卡（服务端强制，digest 绑定节点 ID + 节点名）：删除节点，或覆盖你自己（非 Agent 生成）的节点内容。
 * 逐个写出受影响的节点与操作（删除 / 覆盖），确认前画布不会有任何改动。node.action 缺省为删除（旧调用不变）。
 */
export function CreativeRunDeleteConfirmation({
    nodes,
    message,
    quotePoints,
    error,
    confirming = false,
    cancelling = false,
    onConfirm,
    onCancel,
}: {
    nodes: Array<{ title: string; type: string; ref?: string; action?: "delete" | "overwrite" }>;
    message?: string;
    /** 同一计划里还有需要报价的视频任务时，确认删除会一并确认报价。 */
    quotePoints?: number;
    error?: string;
    confirming?: boolean;
    cancelling?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const busy = confirming || cancelling;
    const overwriting = nodes.filter((node) => node.action === "overwrite").length;
    const deleting = nodes.length - overwriting;
    const heading = overwriting && deleting ? "确认删除并覆盖画布节点" : overwriting ? "确认覆盖你的节点内容" : "确认删除画布节点";
    const confirmLabel = overwriting && deleting ? `确认修改 ${nodes.length} 个节点` : overwriting ? `确认覆盖 ${overwriting} 个节点` : `确认删除 ${nodes.length} 个节点`;
    return (
        <section className="mt-3 min-w-0 max-w-2xl border-y border-border py-3" data-agent-delete-confirmation data-agent-destructive-kind={overwriting && deleting ? "mixed" : overwriting ? "overwrite" : "delete"} aria-label={heading}>
            <div className="mb-2 flex min-w-0 items-baseline justify-between gap-3">
                <h3 className="min-w-0 truncate text-sm font-semibold">{heading}</h3>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{nodes.length} 个</span>
            </div>
            <ol className="mb-2 space-y-1.5 text-xs" aria-label={overwriting ? "受影响的节点" : "将删除的节点"} data-agent-delete-nodes>
                {nodes.map((node, index) => (
                    <li key={`${node.ref || index}-${node.title}`} className="flex min-w-0 items-center gap-2" data-agent-delete-node={node.title} data-agent-node-action={node.action || "delete"}>
                        <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{index + 1}</span>
                        {overwriting ? (
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium leading-4 ${node.action === "overwrite" ? "bg-[#fff4e5] text-[#b45309]" : "bg-[#fdecec] text-[#b91c1c]"}`}>{node.action === "overwrite" ? "覆盖" : "删除"}</span>
                        ) : null}
                        <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] leading-4">{NODE_TYPE_LABELS[node.type] || "节点"}</span>
                        <span className="min-w-0 flex-1 truncate font-medium" title={node.title}>
                            「{node.title}」
                        </span>
                    </li>
                ))}
            </ol>
            <p className="mb-3 text-xs text-muted-foreground">
                {message || (overwriting ? "可用撤销恢复，确认后才会执行。" : "删除后可用撤销恢复，确认后才会执行。")}
                {quotePoints ? ` 同一计划中的视频任务报价共 ${quotePoints} 点，确认删除将一并确认报价并开始生成。` : ""}
            </p>
            {error ? (
                <p className="mb-2 text-xs text-[#b91c1c]" role="alert">
                    {error}
                </p>
            ) : null}
            <div className="flex items-center justify-end gap-2">
                <button type="button" className="rounded-md px-3 py-1.5 text-xs transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10" disabled={busy} onClick={onCancel}>
                    {cancelling ? "正在取消…" : overwriting ? "不修改" : "不删除"}
                </button>
                <button type="button" className="rounded-md bg-[#b91c1c] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#991b1b] disabled:opacity-50" disabled={busy} onClick={onConfirm} data-agent-delete-confirm>
                    {confirming ? (overwriting ? "正在执行…" : "正在删除…") : confirmLabel}
                </button>
            </div>
        </section>
    );
}
