/**
 * 会话长期摘要的硬上限（B3）：最近 N 条之外的消息逐行拼进 context_summary，这里负责截断，避免随对话无限增长。
 *
 * - 每行（一条消息）最多 CONTEXT_SUMMARY_LINE_MAX 字；
 * - 总长只保留最后 CONTEXT_SUMMARY_MAX_CHARS 字（按整行保留），被丢弃的更早消息计入首行「（更早 k 条已省略）」；
 * - 幂等：对已截断过的摘要再次调用，会把原有省略计数累加而不是重复插入前缀。
 * 不引入额外的模型摘要调用。
 */
export const CONTEXT_SUMMARY_LINE_MAX = 200;
export const CONTEXT_SUMMARY_MAX_CHARS = 4000;

const OMITTED_LINE = /^（更早 (\d+) 条已省略）$/u;

export function contextSummaryOmittedPrefix(count: number) {
    return `（更早 ${count} 条已省略）`;
}

export function trimContextSummary(value: string) {
    let omitted = 0;
    const lines = value
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => {
            if (!line) return false;
            const match = OMITTED_LINE.exec(line);
            if (!match) return true;
            omitted += Number(match[1]) || 0;
            return false;
        })
        .map((line) => (line.length > CONTEXT_SUMMARY_LINE_MAX ? `${line.slice(0, CONTEXT_SUMMARY_LINE_MAX - 1)}…` : line));
    let start = lines.length;
    let total = 0;
    while (start > 0) {
        const added = lines[start - 1]!.length + (start < lines.length ? 1 : 0);
        if (total + added > CONTEXT_SUMMARY_MAX_CHARS) break;
        total += added;
        start -= 1;
    }
    omitted += start;
    const kept = lines.slice(start);
    return (omitted ? [contextSummaryOmittedPrefix(omitted), ...kept] : kept).join("\n");
}

/** 摘要首行记录的省略条数；没有省略时为 0。 */
export function contextSummaryOmittedCount(summary: string) {
    const match = OMITTED_LINE.exec(summary.split("\n", 1)[0]?.trim() || "");
    return match ? Number(match[1]) || 0 : 0;
}
