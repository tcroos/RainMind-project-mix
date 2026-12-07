import { describe, expect, it } from "vitest";

import { agentPlanDraftItem, createIncrementalPlanParser, type AgentPlanDraftItem } from "./agent-plan-stream-parser";

const plan = {
    intent: "generation",
    objective: "做一套海报 {含花括号} [和方括号]",
    reply: '他说："好的"\\n换行',
    decisions: [
        { label: "画幅", value: "16:9", reason: "横版" },
        { label: "风格", value: '复古 "胶片"', reason: '嵌套 {"a":[1,2]}' },
    ],
    foundation: { complexity: "simple", brief: { objective: "x", constraints: ["a", "b"] }, direction: { summary: "y", colors: ["红"] } },
    deliverables: [
        { id: "a", title: "主视觉", type: "image", prompt: "海报，带 } 和 ] 符号", dependencies: [], assetIds: null },
        { id: "b", title: "", type: "video", prompt: "一段 5 秒的镜头推进，主体为发布会舞台，灯光由暗到亮，观众举起手机拍照，背景大屏出现产品名称与口号，整体氛围热烈", dependencies: ["a"] },
    ],
    canvasActions: [{ action: "update_node", nodeIds: ["n3"], title: null, content: "新文案\\u4e2d", position: { x: 1, y: 2 } }],
};

function collect(chunks: string[]) {
    const items: AgentPlanDraftItem[] = [];
    const parser = createIncrementalPlanParser((item) => items.push(item));
    chunks.forEach((chunk) => parser.push(chunk));
    return { items, parser };
}

describe("create_agent_plan 增量解析", () => {
    it("逐字符喂入时按顺序产出每个完整条目（嵌套对象、转义、字符串里的括号都不干扰）", () => {
        const text = JSON.stringify(plan);
        const { items, parser } = collect(Array.from(text));
        expect(parser.finished).toBe(true);
        expect(items.map((item) => [item.kind, item.index])).toEqual([
            ["decision", 0],
            ["decision", 1],
            ["deliverable", 0],
            ["deliverable", 1],
            ["canvasAction", 0],
        ]);
        expect(items[0]).toEqual({ kind: "decision", index: 0, title: "画幅：16:9" });
        expect(items[1]!.title).toBe('风格：复古 "胶片"');
        expect(items[2]).toEqual({ kind: "deliverable", index: 0, type: "image", title: "主视觉" });
        // 没有标题时用提示词前 80 字
        expect(Array.from(items[3]!.title).length).toBeLessThanOrEqual(80);
        expect(items[3]!.title.startsWith("一段 5 秒的镜头推进")).toBe(true);
        expect(items[4]).toEqual({ kind: "canvasAction", index: 0, type: "update_node", title: "新文案\\u4e2d" });
    });

    it("截断的流只产出已闭合的条目", () => {
        const text = JSON.stringify(plan);
        const cut = text.indexOf('"id":"b"');
        const { items, parser } = collect([text.slice(0, cut)]);
        expect(parser.finished).toBe(false);
        expect(items.map((item) => item.kind)).toEqual(["decision", "decision", "deliverable"]);
    });

    it("跨块切开转义序列与反斜杠时仍正确识别字符串边界", () => {
        const text = JSON.stringify({ reply: 'a\\"}', deliverables: [{ title: '引号"里', type: "image" }] });
        const chunks: string[] = [];
        for (let index = 0; index < text.length; index += 3) chunks.push(text.slice(index, index + 3));
        const { items } = collect(chunks);
        expect(items).toEqual([{ kind: "deliverable", index: 0, type: "image", title: '引号"里' }]);
    });

    it("忽略前缀噪声（代码围栏），根对象闭合后不再解析", () => {
        const { items } = collect(["```json\n", JSON.stringify({ deliverables: [{ title: "一", type: "text" }] }), '\n```{"deliverables":[{"title":"二"}]}']);
        expect(items).toEqual([{ kind: "deliverable", index: 0, type: "text", title: "一" }]);
    });

    it("非目标数组与深层对象不会产出条目，坏元素被跳过且不影响序号", () => {
        const text = '{"skillIds":["x"],"foundation":{"brief":{"constraints":[{"a":1}]}},"deliverables":[{"title":"好"},{"title":},{"title":"也好"}]}';
        const { items } = collect([text]);
        expect(items).toEqual([
            { kind: "deliverable", index: 0, title: "好" },
            { kind: "deliverable", index: 2, title: "也好" },
        ]);
    });
});

describe("画布操作草稿条目显示节点名称而不是短 ID", () => {
    it("删除节点优先用 confirmNodeTitles，其次按快照解析，最后才是短 ID", () => {
        expect(agentPlanDraftItem("canvasAction", 0, { action: "delete_nodes", nodeIds: ["n2", "n3"], confirmNodeTitles: ["旧海报", "草稿文案"] })?.title).toBe("「旧海报」、「草稿文案」");
        expect(agentPlanDraftItem("canvasAction", 0, { action: "delete_nodes", nodeIds: ["n2"] }, (id) => (id === "n2" ? "旧海报" : undefined))?.title).toBe("「旧海报」");
        expect(agentPlanDraftItem("canvasAction", 0, { action: "delete_nodes", nodeIds: ["n9"] })?.title).toBe("n9");
        // update_node 仍以新内容 / 标题为主
        expect(agentPlanDraftItem("canvasAction", 0, { action: "update_node", nodeIds: ["n2"], content: "新文案" }, () => "旧海报")?.title).toBe("新文案");
    });
});
