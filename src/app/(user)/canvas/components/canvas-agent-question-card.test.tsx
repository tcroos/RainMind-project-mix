import { describe, expect, it } from "vitest";

import { canvasAgentQuestionAnswers, canvasAgentQuestionMinutesLeft } from "./canvas-agent-question-card";

describe("Agent 反问卡片", () => {
    const question = { questions: [{ id: "q1", question: "要几张？", options: ["1 张", "4 张"] }, { id: "q2", question: "什么风格？" }] };
    it("自填优先于选项，空回答省略", () => {
        expect(canvasAgentQuestionAnswers(question, { q1: "4 张" }, {})).toEqual([{ id: "q1", answer: "4 张" }]);
        expect(canvasAgentQuestionAnswers(question, { q1: "4 张" }, { q1: " 3 张 ", q2: "插画" })).toEqual([
            { id: "q1", answer: "3 张" },
            { id: "q2", answer: "插画" },
        ]);
        expect(canvasAgentQuestionAnswers(question, {}, { q2: "  " })).toEqual([]);
    });
    it("剩余分钟向上取整，过期为 0", () => {
        expect(canvasAgentQuestionMinutesLeft(undefined, 0)).toBeUndefined();
        expect(canvasAgentQuestionMinutesLeft(90_001, 0)).toBe(2);
        expect(canvasAgentQuestionMinutesLeft(1, 5)).toBe(0);
    });
});
