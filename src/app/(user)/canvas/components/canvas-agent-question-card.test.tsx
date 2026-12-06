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

describe("结构化提问卡片", async () => {
    const { canvasAgentAutopilotAnswers, canvasAgentQuestionChoices } = await import("./canvas-agent-question-card");
    const question = {
        questions: [
            { id: "q1", question: "类型？", choices: [{ label: "旅行 vlog", description: "记录一天", recommended: true }, { label: "产品短片" }] },
            { id: "q2", question: "风格（可多选）", options: ["手绘", "写实", "赛博"], multiSelect: true },
            { id: "q3", question: "分镜", shots: [{ title: "开场", content: "街角", seconds: 4 }] },
        ],
    };
    it("结构化候选优先，旧形态的字符串选项转成候选", () => {
        expect(canvasAgentQuestionChoices(question.questions[0]!)).toEqual(question.questions[0]!.choices);
        expect(canvasAgentQuestionChoices(question.questions[1]!)).toEqual([{ label: "手绘" }, { label: "写实" }, { label: "赛博" }]);
    });
    it("你来定 = mode delegate；多选用「、」连接；分镜题没改时交回原分镜，改过交回编辑后的", () => {
        const edited = [{ title: "开场", content: "街角", seconds: 6 }];
        expect(canvasAgentQuestionAnswers(question, { q2: ["手绘", "赛博"] }, {}, { delegated: { q1: true } })).toEqual([
            { id: "q1", answer: "你来定", mode: "delegate" },
            { id: "q2", answer: "手绘、赛博" },
            { id: "q3", answer: "确认分镜", shots: question.questions[2]!.shots },
        ]);
        expect(canvasAgentQuestionAnswers(question, {}, { q1: "宠物短片", q3: "节奏再快一点" }, { delegated: { q1: true }, shots: { q3: edited } })).toEqual([
            { id: "q1", answer: "宠物短片" },
            { id: "q3", answer: "节奏再快一点", shots: edited },
        ]);
    });
    it("剩下的你定：每题都交给 Agent（mode autopilot），分镜题带上当前分镜", () => {
        expect(canvasAgentAutopilotAnswers(question)).toEqual([
            { id: "q1", answer: "剩下的你定", mode: "autopilot" },
            { id: "q2", answer: "剩下的你定", mode: "autopilot" },
            { id: "q3", answer: "剩下的你定", mode: "autopilot", shots: question.questions[2]!.shots },
        ]);
    });
});

describe("提问卡自由输入的 Enter", async () => {
    const { canvasAgentQuestionEnterTarget } = await import("./canvas-agent-question-card");
    const question = { questions: [{ id: "q1", question: "类型？" }, { id: "q2", question: "时长？" }, { id: "q3", question: "画幅？" }] };
    it("全部答完提交；这一题答了就跳到下一道没答的；这一题还空着就不动", () => {
        expect(canvasAgentQuestionEnterTarget(question, [{ id: "q1" }, { id: "q2" }, { id: "q3" }], "q2")).toBe("submit");
        expect(canvasAgentQuestionEnterTarget(question, [{ id: "q1" }], "q1")).toBe("q2");
        expect(canvasAgentQuestionEnterTarget(question, [{ id: "q1" }, { id: "q3" }], "q3")).toBe("q2");
        expect(canvasAgentQuestionEnterTarget(question, [{ id: "q1" }], "q2")).toBe("stay");
        expect(canvasAgentQuestionEnterTarget({ questions: [{ id: "q1", question: "x" }] }, [{ id: "q1" }], "q1")).toBe("submit");
    });
});

