import { describe, expect, it } from "vitest";

import { agentPlanMentionsAudio, agentPlanToolFor, agentPlanToolV2, validateAgentPlanSchema } from "./agent-plan-schema";
import { agentAskUserTool, agentAskUserToolFor } from "./agent-run-interaction";
import { agentPlannerSystemPrompt } from "./agent-run-surface-policy";
import { VIDEO_WORKFLOW_STAGES, videoWorkflowInstructions } from "./agent-video-workflow";

type Schema = { type?: unknown; properties?: Record<string, Schema>; required?: string[]; items?: Schema; additionalProperties?: unknown };

/** 递归检查：每个对象 schema 的 required 都在 properties 里（strict 模式要求），返回不一致的路径。 */
function requiredMismatches(schema: Schema, path = "$"): string[] {
    const issues: string[] = [];
    if (schema.properties) {
        for (const key of schema.required || []) if (!(key in schema.properties)) issues.push(`${path}.${key}`);
        for (const key of Object.keys(schema.properties)) if (schema.required && !schema.required.includes(key)) issues.push(`${path}.${key} (not required)`);
        for (const [key, child] of Object.entries(schema.properties)) issues.push(...requiredMismatches(child, `${path}.${key}`));
    }
    if (schema.items) issues.push(...requiredMismatches(schema.items, `${path}[]`));
    return issues;
}

function nullable(schema: Schema | undefined) {
    const types = Array.isArray(schema?.type) ? (schema!.type as string[]) : [schema?.type];
    return types.includes("null");
}

const full = agentPlanToolV2.parameters as unknown as Schema;
const scopes = [false, true].flatMap((videoGuided) => [false, true].flatMap((audio) => [false, true].map((projectHandoff) => ({ videoGuided, audio, projectHandoff }))));

describe("按场景裁剪的 create_agent_plan 定义", () => {
    it.each(scopes)("裁剪后仍满足 strict 约束：%o", (scope) => {
        const tool = agentPlanToolFor(scope);
        expect(tool.name).toBe(agentPlanToolV2.name);
        expect(requiredMismatches(tool.parameters as unknown as Schema)).toEqual(requiredMismatches(full));
    });

    it("只删可空字段：缺失的字段在完整 schema 校验里按 null 处理", () => {
        const trimmed = agentPlanToolFor({ videoGuided: false, audio: false, projectHandoff: false }).parameters as unknown as Schema;
        const removedTop = Object.keys(full.properties!).filter((key) => !(key in trimmed.properties!));
        expect(removedTop.sort()).toEqual(["projectHandoff", "videoWorkflow"]);
        removedTop.forEach((key) => expect(nullable(full.properties![key])).toBe(true));
        const fullDeliverable = full.properties!.deliverables!.items!;
        const trimmedDeliverable = trimmed.properties!.deliverables!.items!;
        const removedDeliverable = Object.keys(fullDeliverable.properties!).filter((key) => !(key in trimmedDeliverable.properties!));
        expect(removedDeliverable.sort()).toEqual(["format", "script", "speed", "voice", "voiceStyle"]);
        removedDeliverable.forEach((key) => expect(nullable(fullDeliverable.properties![key])).toBe(true));
    });

    it("全部场景都打开时与完整定义一致（projectHandoff 除外）", () => {
        const all = agentPlanToolFor({ videoGuided: true, audio: true, projectHandoff: true });
        expect(all.parameters).toEqual(agentPlanToolV2.parameters);
        expect(JSON.stringify(agentPlanToolFor({ videoGuided: false, audio: false, projectHandoff: false })).length).toBeLessThan(JSON.stringify(agentPlanToolV2).length);
    });

    it("裁剪不影响原定义（深拷贝）", () => {
        const before = JSON.stringify(agentPlanToolV2);
        agentPlanToolFor({ videoGuided: false, audio: false, projectHandoff: false });
        expect(JSON.stringify(agentPlanToolV2)).toBe(before);
    });

    it("一份没有裁掉字段的计划能通过完整 schema 的结构校验", () => {
        const issues = validateAgentPlanSchema({ intent: "conversation", reply: "你好", decisions: [], deliverables: [] });
        expect(issues.filter((issue) => /videoWorkflow|projectHandoff|script|voice/u.test(issue.path))).toEqual([]);
    });

    it("音频相关判断：按原话关键词与本轮产物类型", () => {
        expect(agentPlanMentionsAudio("给这段视频配音")).toBe(true);
        expect(agentPlanMentionsAudio("做一张海报", "audio")).toBe(true);
        expect(agentPlanMentionsAudio("做一张海报")).toBe(false);
    });
});

describe("按场景裁剪的 ask_user 定义", () => {
    it("不走视频引导时去掉 stage / shots，required 同步", () => {
        const tool = agentAskUserToolFor({ videoGuided: false });
        const item = (tool.parameters as unknown as Schema).properties!.questions!.items!;
        expect(item.properties).not.toHaveProperty("stage");
        expect(item.properties).not.toHaveProperty("shots");
        expect(requiredMismatches(tool.parameters as unknown as Schema)).toEqual([]);
        expect(agentAskUserToolFor({ videoGuided: true })).toBe(agentAskUserTool);
    });
});

describe("规划系统提示词按需裁剪", () => {
    const prompt = (scope?: Parameters<typeof agentPlannerSystemPrompt>[4]) => agentPlannerSystemPrompt("canvas", '{"example":true}', "RainMind", [], scope);

    it("不给 scope 时是完整提示词（含 JSON 兜底示例、配音、看图、引用规则）", () => {
        const text = prompt();
        expect(text).toContain('{"example":true}');
        expect(text).toContain("TTS 只读 script");
        expect(text).toContain("visualInputs 非空时");
        expect(text).toContain("referenceContext.source");
    });

    it("最小 scope：去掉无关规则，原生工具时不附兜底示例", () => {
        const text = prompt({ nativeTools: true });
        expect(text).not.toContain('{"example":true}');
        expect(text).not.toContain("TTS 只读 script");
        expect(text).not.toContain("visualInputs 非空时");
        expect(text).not.toContain("referenceContext.source");
        expect(text).not.toContain("firstFrameAssetId");
        expect(text).toContain("create_agent_plan");
        // 原生工具时要求 reply 写在参数最前面，前端才能尽早流式显示回复
        expect(text).toContain("第一个字段写 reply");
        expect(text).toContain("promptSources");
        expect(text.length).toBeLessThan(prompt().length);
    });

    it("相关时带上对应规则", () => {
        const text = prompt({ audio: true, visualInputs: true, referencedAssets: true, generationPreferences: true, videoReferenceMode: true });
        expect(text).toContain("TTS 只读 script");
        expect(text).toContain("visualInputs 非空时");
        expect(text).toContain("referenceContext.source");
        expect(text).toContain("generationPreferences.mode");
        expect(text).toContain("firstFrameAssetId");
        expect(text).toContain('{"example":true}');
    });
});

describe("视频工作流说明按阶段裁剪", () => {
    const fullText = videoWorkflowInstructions();
    const fullLines = fullText.split("\n");

    it("完整说明保持 16 行（裁剪按行号挑选，行数变了要同步 stepLines）", () => {
        expect(fullLines).toHaveLength(16);
        expect(fullLines[6]).toMatch(/^1\./u);
        expect(fullLines[13]).toMatch(/^7\./u);
        expect(fullLines[14]).toMatch(/^8\./u);
    });

    it("新开工作流只带前 4 个阶段", () => {
        const text = videoWorkflowInstructions({ nextStage: null });
        expect(text).toContain(fullLines[6]);
        expect(text).toContain(fullLines[9]);
        expect(text).not.toContain(fullLines[13]);
        expect(text).not.toContain(fullLines[10]);
        expect(text.length).toBeLessThan(fullText.length);
    });

    it.each(VIDEO_WORKFLOW_STAGES)("进行中（下一阶段 %s）：只带当前与下一个阶段，裁剪后的行都来自完整说明", (stage) => {
        const text = videoWorkflowInstructions({ nextStage: stage, awaitingConfirmation: true });
        const lines = text.split("\n");
        lines.forEach((line) => expect(fullLines).toContain(line));
        expect(lines.slice(0, 6)).toEqual(fullLines.slice(0, 6));
        expect(text).toContain(fullLines[10]);
        expect(lines.length).toBeLessThan(fullLines.length);
    });

    it("没有待确认产物时不带「确认上一阶段」", () => {
        expect(videoWorkflowInstructions({ nextStage: "story", awaitingConfirmation: false })).not.toContain(fullLines[10]);
    });
});
