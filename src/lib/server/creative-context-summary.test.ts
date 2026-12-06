import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@/lib/auth/store-foundation";
import type { CreativeConversation, CreativeMessage } from "@/lib/creative-runtime-contract";

import { buildAgentPlannerInput } from "./agent-run-surface-policy";
import { CONTEXT_SUMMARY_LINE_MAX, CONTEXT_SUMMARY_MAX_CHARS, contextSummaryOmittedCount, trimContextSummary } from "./creative-context-summary";
import { prepareConversationContext } from "./creative-runtime-repository";

function conversation(): CreativeConversation {
    return { id: "conversation", contextSummary: "", contextSummaryThroughSequence: 0 } as unknown as CreativeConversation;
}

function messages(count: number, chars = 500): CreativeMessage[] {
    return Array.from({ length: count }, (_, index) => ({
        id: `message-${index + 1}`,
        conversationId: "conversation",
        sequence: index + 1,
        role: index % 2 ? "assistant" : "user",
        status: "completed",
        content: `第${index + 1}条${"长提示词".repeat(Math.ceil(chars / 4))}`.slice(0, chars),
        metadata: {},
    })) as unknown as CreativeMessage[];
}

/** 每轮一条用户 + 一条助手消息，逐轮滚动摘要（与真实会话一样增量追加）。 */
function rollRounds(rounds: number) {
    let current = conversation();
    let context = prepareConversationContext(current, []).context;
    const all = messages(rounds * 2);
    for (let round = 1; round <= rounds; round += 1) {
        const prepared = prepareConversationContext(current, all.slice(0, round * 2));
        current = prepared.conversation;
        context = prepared.context;
    }
    return context;
}

describe("trimContextSummary", () => {
    it("caps each line and keeps only the latest characters with an omitted-count prefix", () => {
        const raw = Array.from({ length: 300 }, (_, index) => `用户：第${index}条${"字".repeat(500)}`).join("\n");
        const summary = trimContextSummary(raw);
        const [prefix, ...lines] = summary.split("\n");

        expect(prefix).toMatch(/^（更早 \d+ 条已省略）$/u);
        expect(lines.join("\n").length).toBeLessThanOrEqual(CONTEXT_SUMMARY_MAX_CHARS);
        expect(lines.every((line) => line.length <= CONTEXT_SUMMARY_LINE_MAX)).toBe(true);
        expect(lines.at(-1)).toContain("第299条");
        expect(contextSummaryOmittedCount(summary) + lines.length).toBe(300);
    });

    it("is idempotent and accumulates the omitted count instead of repeating the prefix", () => {
        const first = trimContextSummary(Array.from({ length: 100 }, (_, index) => `第${index}条${"字".repeat(300)}`).join("\n"));
        const again = trimContextSummary(first);
        expect(again).toBe(first);
        const next = trimContextSummary([first, ...Array.from({ length: 10 }, (_, index) => `新${index}${"字".repeat(300)}`)].join("\n"));
        expect(next.split("\n").filter((line) => line.startsWith("（更早")).length).toBe(1);
        expect(contextSummaryOmittedCount(next)).toBe(contextSummaryOmittedCount(first) + 10);
    });

    it("leaves a short summary untouched apart from trimming", () => {
        expect(trimContextSummary("  用户：你好\n助手：好的  ")).toBe("用户：你好\n助手：好的");
    });
});

describe("conversation summary growth (B3)", () => {
    it("keeps the rolled summary bounded for a 300-message conversation", () => {
        const prepared = prepareConversationContext(conversation(), messages(300));
        const prefix = prepared.context.summary.split("\n", 1)[0]!;
        expect(prepared.context.summary.length).toBeLessThanOrEqual(CONTEXT_SUMMARY_MAX_CHARS + prefix.length + 1);
        expect(contextSummaryOmittedCount(prepared.context.summary)).toBeGreaterThan(0);
    });

    it("keeps planner input size flat between 30 and 300 rounds and records what was omitted", () => {
        const plan = (rounds: number) =>
            buildAgentPlannerInput(
                { surface: "chat", prompt: "继续改一下", referencedAssetIds: [], selectedSkillIds: [], requestedModelIds: [], assetIds: [], status: "planning", tasks: [] } as never,
                rollRounds(rounds),
                [],
                "none",
                [],
                [],
                DEFAULT_SETTINGS,
            ).summary;
        const thirty = plan(30);
        const threeHundred = plan(300);

        expect(Math.abs(threeHundred.serializedChars - thirty.serializedChars) / thirty.serializedChars).toBeLessThan(0.1);
        expect(threeHundred.omitted.summaryMessageCount).toBeGreaterThan(thirty.omitted.summaryMessageCount || 0);
    });
});
