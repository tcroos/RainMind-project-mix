import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@/lib/auth/store-foundation";

import { parseAgentPlanCall } from "./agent-function-call";
import { canvasPlannerContext, deleteConfirmationDigest, planCanvasActions } from "./agent-canvas-tools";
import { agentPlanToolV2, stripNullFields, validateAgentPlanSchema } from "./agent-plan-schema";
import { agentPlanRepairMessages, checkAgentPlanV2 } from "./agent-plan-semantics";
import { buildAgentPromptSources } from "./agent-prompt-sources";
import { agentPlanFallbackExample, directAgentPlan, normalizeTasks } from "./agent-run-execution";
import { normalizeAgentRunCanvasSnapshot } from "./agent-run-canvas-snapshot";
import { publicAgentRun, publicAgentRunEvent } from "./agent-run-public";
import { agentPlannerSystemPrompt, buildAgentPlannerInput } from "./agent-run-surface-policy";
import { canvasReferenceContext, canvasTargetEditContext, cleanCanvasNodePrompt, normalizeCanvasPlanForSelection, selectedCanvasReferenceNodes } from "./agent-run-task-input";

const foundation = { complexity: "simple", brief: { objective: "海报" }, direction: { summary: "清爽", style: "扁平", keywords: ["蓝色"] } };
const skill = { id: "image-motion", name: "图片动效", instructions: "以图生视频工作流执行。必须使用用户提供的参考图作为主体和首帧。", defaultConfig: { videoSeconds: 5 } };

function plan(deliverables: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
    return { intent: "generation", objective: "o", reply: "r", decisions: [], foundation, deliverables, ...extra } as never;
}

function canvasSnapshot(selectedNodeIds: string[] = ["img-b"]) {
    return normalizeAgentRunCanvasSnapshot({
        title: "测试画布",
        selectedNodeIds,
        nodes: [
            { id: "txt-a", type: "text", title: "文案", position: { x: 10, y: 20 }, width: 300, height: 120, metadata: { content: "原文案\n\n统一创作约束：\n目标：旧" } },
            { id: "task-x", type: "task", title: "内部任务", metadata: {} },
            { id: "img-b", type: "image", title: "主图", label: "图片2", x: 400, y: 20, width: 320, height: 320, metadata: { url: "/api/reference-assets/b.webp", prompt: "一只猫\n\n统一创作约束：\n目标：旧；素材：/api/reference-assets/b.webp" } },
            { id: "img-c", type: "image", title: "配图", position: { x: 800, y: 20 }, width: 320, height: 320, metadata: {} },
        ],
        connections: [{ id: "c1", fromNodeId: "txt-a", toNodeId: "img-b" }],
    });
}

describe("A：Skill 正文只进规划 + sourcePromptId 原文回填", () => {
    it("媒体提示词不再拼 Skill 原文与统一创作约束块；keep 原样使用用户原话", () => {
        const sources = buildAgentPromptSources("把这张图做成 5 秒的微风吹动效果");
        const [task] = normalizeTasks(
            plan([{ id: "t", title: "动效", type: "image", model: "", prompt: "", sourcePromptId: "current", promptStrategy: "keep" }]),
            [skill] as never,
            { ...DEFAULT_SETTINGS } as never,
            undefined,
            "把这张图做成 5 秒的微风吹动效果",
            "chat",
            [],
            undefined,
            undefined,
            sources,
        );
        expect(task.prompt).toBe("把这张图做成 5 秒的微风吹动效果");
        expect(task.prompt).not.toContain("执行以下已选 Skill 约束");
        expect(task.prompt).not.toContain("统一创作约束");
        expect(task.prompt).not.toContain("以图生视频工作流");
        expect(task).toMatchObject({ sourcePromptId: "current", sourcePrompt: "把这张图做成 5 秒的微风吹动效果", promptStrategy: "keep" });
    });

    it("optimize 使用规划给出的任务提示词，history 引用回填历史原话", () => {
        const sources = buildAgentPromptSources("再来一张夜景版", { recentMessages: [{ role: "user", content: "画一只橘猫在窗台", sequence: 3 }] as never });
        expect(sources.map((source) => source.id)).toEqual(["current", "history-3"]);
        const [task] = normalizeTasks(
            plan([{ id: "t", title: "夜景", type: "image", model: "", prompt: "橘猫趴在窗台，窗外城市夜景", sourcePromptId: "history-3", promptStrategy: "optimize" }]),
            [],
            { ...DEFAULT_SETTINGS } as never,
            undefined,
            "再来一张夜景版",
            "chat",
            [],
            undefined,
            undefined,
            sources,
        );
        expect(task.prompt).toBe("橘猫趴在窗台，窗外城市夜景");
        expect(task.sourcePrompt).toBe("画一只橘猫在窗台");
    });

    it("配音只读 script，声音风格进 voiceStyle 不被朗读", () => {
        const [task] = normalizeTasks(
            plan([{ id: "a", title: "旁白", type: "audio", model: "", prompt: "温柔女声朗读旁白", script: "春天来了。", voiceStyle: "温柔、慢速", sourcePromptId: "current", promptStrategy: "optimize" }]),
            [],
            { ...DEFAULT_SETTINGS } as never,
            undefined,
            "给海报配一句旁白：春天来了",
            "chat",
            [],
        );
        expect(task.prompt).toBe("春天来了。");
        expect(task.voiceStyle).toBe("温柔、慢速");
    });

    it("直选模型计划标 current/keep", () => {
        const direct = directAgentPlan([{ id: "image-pro", name: "图", capability: "image", capabilityProfile: undefined }], "生成商品主图", []);
        expect(direct.deliverables[0]).toMatchObject({ sourcePromptId: "current", promptStrategy: "keep" });
    });

    it("规划系统提示带 Skill 正文与 sourcePromptId 规则；规划输入带 promptSources 与短 ID 画布", () => {
        const prompt = agentPlannerSystemPrompt("canvas", "{}", "RainMind", [skill]);
        expect(prompt).toContain("【图片动效（image-motion）】");
        expect(prompt).toContain("以图生视频工作流执行");
        expect(prompt).toContain("sourcePromptId");
        expect(prompt).toContain("canvasActions");
        const snapshot = canvasSnapshot();
        const { input } = buildAgentPlannerInput(
            { surface: "canvas", prompt: "把 @图片2 改成夜景", snapshot, referencedAssetIds: [], selectedSkillIds: [], assetIds: [], status: "planning", tasks: [] } as never,
            { summary: "", summaryThroughSequence: 0, recentMessages: [{ role: "user", content: "先画一只猫", sequence: 1 }] } as never,
            [],
            "none",
            [],
            [{ id: "image-pro", name: "图", capability: "image" }],
            DEFAULT_SETTINGS,
        );
        expect(input.promptSources).toEqual([
            { id: "current", text: "把 @图片2 改成夜景" },
            { id: "history-1", text: "先画一只猫" },
        ]);
        const serialized = JSON.stringify(input.canvasSnapshot);
        expect(serialized).not.toContain("img-b");
        expect(serialized).not.toContain("/api/reference-assets/");
        expect(input.canvasSnapshot).toMatchObject({ selectedNodeRefs: ["n2"] });
        expect((input.currentTurnSelection as { selectedNodeRefs: string[] }).selectedNodeRefs).toEqual(["n2"]);
    });
});

describe("编辑提示词去污染", () => {
    it("清掉旧统一约束、内部素材路径、参考图前言", () => {
        expect(cleanCanvasNodePrompt("一只猫\n\n统一创作约束：\n目标：旧")).toBe("一只猫");
        expect(cleanCanvasNodePrompt("一只猫；素材：/api/generation-log-assets/permanent/x.png")).toBe("一只猫");
        expect(cleanCanvasNodePrompt("Reference images: 图片1. Use the reference...\n\n参考图片编号：图片1。\n\n一只猫")).toBe("一只猫");
        const context = canvasTargetEditContext({ title: "主图", summary: "", type: "image", content: "一只猫\n\n统一创作约束：\n目标：旧" });
        expect(context).toBe("基于画布已有节点进行局部修改：「主图」（原图已作为参考输入）");
    });

    it("画布引用上下文只给别名与标题，别名用画布角标", () => {
        const refs = selectedCanvasReferenceNodes(canvasSnapshot());
        expect(refs[0]).toMatchObject({ nodeId: "img-b", alias: "图片2" });
        const text = canvasReferenceContext(refs);
        expect(text).toBe("@图片2 即第 1 个参考素材「主图」");
        expect(text).not.toContain("img-b");
    });

    it("选中图片的修改指令原样作为编辑提示词（keep），选中文本节点去掉旧约束", () => {
        const edited = normalizeCanvasPlanForSelection(plan([{ title: "x", type: "image", prompt: "p", sourcePromptId: "current", promptStrategy: "optimize" }]), canvasSnapshot(), "把背景换成夜景");
        expect(edited.deliverables[0]).toMatchObject({ targetNodeId: "img-b", prompt: "把背景换成夜景", sourcePromptId: "current", promptStrategy: "keep" });
    });
});

describe("C：v2 schema、语义校验与修复", () => {
    it("schema 满足 strict：所有 object 都 additionalProperties=false 且 required 列全字段", () => {
        const walk = (schema: Record<string, unknown>): void => {
            if (schema.properties) {
                expect(schema.additionalProperties).toBe(false);
                expect(schema.required).toEqual(Object.keys(schema.properties as object));
                Object.values(schema.properties as Record<string, Record<string, unknown>>).forEach(walk);
            }
            if (schema.items) walk(schema.items as Record<string, unknown>);
        };
        walk(agentPlanToolV2.parameters as never);
        expect(agentPlanToolV2.strict).toBe(true);
    });

    it("兜底示例本身通过 v2 schema 校验", () => {
        expect(validateAgentPlanSchema(JSON.parse(agentPlanFallbackExample([{ id: "image-pro", name: "图", capability: "image", capabilityProfile: undefined }] as never)))).toEqual([]);
    });

    it("结构错误带路径：未知字段、枚举越界", () => {
        const issues = validateAgentPlanSchema({ intent: "generation", deliverables: [{ title: "a", type: "gif", foo: 1 }] });
        expect(issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: "$.deliverables[0].type", code: "enum" }), expect.objectContaining({ path: "$.deliverables[0].foo", code: "unknown_field" })]));
    });

    it("strict 的 null 占位被归一成缺省字段（count:null 不再被当成 0 拒绝）", async () => {
        const args = JSON.stringify({ intent: "generation", objective: "o", reply: "r", decisions: [], foundation, projectHandoff: null, deliverables: [{ title: "a", type: "image", model: "m", prompt: "p", count: null, targetNodeId: null, sourcePromptId: "current", promptStrategy: "optimize" }], canvasActions: [] });
        const parsed = await parseAgentPlanCall({ arguments: args }, async () => undefined);
        expect(parsed.deliverables[0]).not.toHaveProperty("count");
        expect(parsed).not.toHaveProperty("projectHandoff");
        expect(stripNullFields({ a: null, b: [{ c: null, d: 1 }] })).toEqual({ b: [{ d: 1 }] });
    });

    it("缺 sourcePromptId / 引用不存在 / 未知短 ID 都返回结构化问题；修复消息逐条列出", () => {
        const snapshot = canvasSnapshot();
        const raw = { intent: "generation", deliverables: [{ title: "a", type: "image", model: "m", prompt: "p", targetNodeId: "n9", sourcePromptId: "history-7", promptStrategy: "optimize" }, { title: "b", type: "image", model: "m", prompt: "p", promptStrategy: "keep" }] };
        const result = checkAgentPlanV2(plan(raw.deliverables), JSON.stringify(raw), { sources: buildAgentPromptSources("画两张图"), surface: "canvas", snapshot, runId: "run-1" });
        const paths = result.issues.map((issue) => issue.path);
        expect(paths).toEqual(expect.arrayContaining(["$.deliverables[0].targetNodeId", "$.deliverables[0].sourcePromptId", "$.deliverables[1].sourcePromptId"]));
        const [, repair] = agentPlanRepairMessages(JSON.stringify(raw), result.issues);
        expect(repair.content).toContain("history-7");
        expect(repair.content).toContain("n9");
    });

    it("短 ID / 角标别名映射回真实节点 ID", () => {
        const deliverables = [{ title: "a", type: "image", model: "m", prompt: "", targetNodeId: "n2", sourcePromptId: "current", promptStrategy: "keep" }];
        const result = checkAgentPlanV2(plan(deliverables), JSON.stringify({ deliverables }), { sources: buildAgentPromptSources("改成夜景"), surface: "canvas", snapshot: canvasSnapshot(), runId: "run-1" });
        expect(result.issues).toEqual([]);
        expect(result.plan.deliverables[0].targetNodeId).toBe("img-b");
    });

    it("画布上下文：内部节点不编号、选中优先、带坐标与预算", () => {
        const context = canvasPlannerContext(canvasSnapshot([]), { maxNodes: 2, maxContentChars: 4, maxConnections: 10 });
        // 无选中：按近处（编号大）优先；内部 task 节点不占编号
        expect(context.nodes.map((node) => node.ref)).toEqual(["n2", "n3"]);
        expect(context.nodes[0]).toMatchObject({ ref: "n2", label: "@图片2", x: 400, y: 20 });
        expect(context.nodes[0]).not.toHaveProperty("selected");
        const selected = canvasPlannerContext(canvasSnapshot(["txt-a"]), { maxNodes: 1, maxContentChars: 600, maxConnections: 10 });
        expect(selected.nodes[0]).toMatchObject({ ref: "n1", selected: true, content: "原文案" });
        expect(context.budget).toMatchObject({ shownNodes: 2, omittedNodes: 1 });
    });
});

describe("C：canvasActions → ops", () => {
    it("删除必须写出节点名并与画布一致，通过后生成确认 digest", () => {
        const snapshot = canvasSnapshot([]);
        expect(planCanvasActions([{ action: "delete_nodes", nodeIds: ["n1"] }], snapshot, "run-1").issues[0]).toMatchObject({ path: "$.canvasActions[0].confirmNodeTitles", code: "required" });
        expect(planCanvasActions([{ action: "delete_nodes", nodeIds: ["n1"], confirmNodeTitles: ["主图"] }], snapshot, "run-1").issues[0]?.message).toContain("名称是「文案」");
        const ok = planCanvasActions([{ action: "delete_nodes", nodeIds: ["n1", "n3"], confirmNodeTitles: ["文案", "配图"] }], snapshot, "run-1");
        expect(ok.issues).toEqual([]);
        expect(ok.plan.ops).toEqual([{ type: "delete_node", ids: ["txt-a", "img-c"] }]);
        expect(ok.plan.deleteConfirmation?.nodes.map((node) => node.title)).toEqual(["文案", "配图"]);
        expect(ok.plan.deleteConfirmation?.digest).toBe(deleteConfirmationDigest("run-1", ok.plan.deleteConfirmation!.nodes));
    });

    it("create_node 坐标压在已有节点上时往下挪到空处（分镜表不再压住创意简报），同批两个新节点也不互相重叠", () => {
        const { plan: result } = planCanvasActions(
            [
                { action: "create_node", nodeType: "text", title: "分镜表", content: "镜头 1", position: { x: 0, y: 60 } },
                { action: "create_node", nodeType: "text", title: "备注", content: "备注", position: { x: 0, y: 60 } },
            ],
            canvasSnapshot([]),
            "run-1",
        );
        expect(result.ops[0]).toMatchObject({ position: { x: 0, y: 188 } });
        expect(result.ops[1]).toMatchObject({ position: { x: 0, y: 436 } });
    });

    it("新建/移动/连线/编组/图像工具翻译成画布 ops，可引用同批新建节点", () => {
        const { issues, plan: result } = planCanvasActions(
            [
                { action: "create_node", nodeType: "text", title: "标题", content: "夏日特惠", position: { x: 0, y: 400 } },
                { action: "move_nodes", nodeIds: ["n3"], position: { x: 100, y: 800 } },
                { action: "connect_nodes", fromNodeId: "new-0", toNodeId: "n2" },
                { action: "group_nodes", nodeIds: ["n2", "n3"], title: "主视觉" },
                { action: "image_tool", nodeIds: ["n2"], tool: "remove_background" },
                { action: "read_nodes", nodeIds: ["n1"] },
            ],
            canvasSnapshot([]),
            "run-1",
        );
        expect(issues).toEqual([]);
        expect(result.ops).toEqual([
            expect.objectContaining({ type: "add_node", id: "agent-node-run-1-0", nodeType: "text", title: "标题", position: { x: 0, y: 400 } }),
            { type: "update_node", id: "img-c", patch: { position: { x: 100, y: 800 } } },
            { type: "connect_nodes", fromNodeId: "agent-node-run-1-0", toNodeId: "img-b" },
            { type: "group_nodes", ids: ["img-b", "img-c"], groupId: "group-agent-run-1-3", groupName: "主视觉" },
            { type: "run_image_tool", nodeId: "img-b", tool: "remove_background" },
        ]);
        expect(result.readSummaries[0]).toContain("n1");
        expect(result.readSummaries[0]).toContain("文案");
    });

    it("有选区时未选中节点保留轮廓：短 ID 可解析、图像工具可用、规划上下文不带其文本内容", () => {
        // 回归（impl3 端到端）：抠图结果自动选中后，用户说「反推第二张图」→ n2 曾因选区裁剪不在快照里，修复轮也救不回来。
        const snapshot = normalizeAgentRunCanvasSnapshot({
            title: "测试画布",
            selectedNodeIds: ["img-cut"],
            nodes: [
                { id: "img-a", type: "image", title: "第一张", metadata: { url: "/api/reference-assets/a.webp", prompt: "第一张的旧提示词" } },
                { id: "img-b", type: "image", title: "第二张", metadata: { url: "/api/reference-assets/b.webp", prompt: "第二张的旧提示词" } },
                { id: "img-cut", type: "image", title: "主体（透明背景）", metadata: { url: "/api/reference-assets/cut.webp" } },
            ],
            connections: [],
        });
        const { issues, plan: result } = planCanvasActions([{ action: "image_tool", nodeIds: ["n2"], tool: "reverse_prompt" }], snapshot, "run-1");
        expect(issues).toEqual([]);
        expect(result.ops).toEqual([{ type: "run_image_tool", nodeId: "img-b", tool: "reverse_prompt" }]);
        const view = canvasPlannerContext(snapshot);
        expect(view.selectedNodeRefs).toEqual(["n3"]);
        expect(view.nodes.find((node) => node.ref === "n2")).toMatchObject({ outline: true, hasMedia: true });
        expect(JSON.stringify(view)).not.toContain("第二张的旧提示词");
    });

    it("图像工具只能用于有内容的图片节点", () => {
        const { issues } = planCanvasActions(
            [
                { action: "image_tool", nodeIds: ["n1"], tool: "upscale" },
                { action: "image_tool", nodeIds: ["n3"], tool: "upscale" },
            ],
            canvasSnapshot([]),
            "run-1",
        );
        expect(issues.map((issue) => issue.message)).toEqual([expect.stringContaining("只能用于图片节点"), expect.stringContaining("还没有图片内容")]);
    });

    it("公开 run/事件只暴露节点名与类型，不暴露真实节点 ID", () => {
        const deleteConfirmation = { digest: "d", message: "将删除 1 个节点：「文案」", nodes: [{ id: "txt-a", ref: "n1", title: "文案", type: "text" }] };
        const run = publicAgentRun({ id: "r", tasks: [], assetIds: [], referencedAssetIds: [], deleteConfirmation } as never);
        expect(run.deleteConfirmation).toEqual({ digest: "d", message: deleteConfirmation.message, nodes: [{ title: "文案", type: "text", ref: "n1" }] });
        const event = publicAgentRunEvent({ type: "run.delete_confirmation_required", data: { deleteDigest: "d", message: "m", nodes: deleteConfirmation.nodes } } as never);
        expect(JSON.stringify(event)).not.toContain("txt-a");
    });
});

describe("C2：arrange_nodes 整理排版", () => {
    it("nodeIds 为空时整理全部可见节点；有连线默认 flow，上游在左、下游在右，锚点保持原左上角", () => {
        const { issues, plan: result } = planCanvasActions([{ action: "arrange_nodes" }], canvasSnapshot([]), "run-1");
        expect(issues).toEqual([]);
        const moved = new Map(result.ops.map((op) => [op.id as string, (op.patch as { position: { x: number; y: number } }).position]));
        expect(moved.has("task-x")).toBe(false);
        const text = moved.get("txt-a") || { x: 10, y: 20 };
        const image = moved.get("img-b")!;
        expect(image.x).toBeGreaterThan(text.x + 300);
        // 没有连线的配图排在流程右侧
        expect(moved.get("img-c")!.x).toBeGreaterThan(image.x + 320);
        expect(Math.min(...[text, image, moved.get("img-c")!].map((p) => p.x))).toBe(10);
    });

    it("指定节点与版式、位置；非法输入给出可修复的错误", () => {
        const row = planCanvasActions([{ action: "arrange_nodes", nodeIds: ["n2", "n3"], layout: "column", position: { x: 0, y: 0 } }], canvasSnapshot([]), "run-1");
        expect(row.issues).toEqual([]);
        expect(row.plan.ops).toEqual([
            { type: "update_node", id: "img-b", patch: { position: { x: 0, y: 0 } } },
            { type: "update_node", id: "img-c", patch: { position: { x: 0, y: 372 } } },
        ]);
        expect(planCanvasActions([{ action: "arrange_nodes", nodeIds: ["n2"] }], canvasSnapshot([]), "run-1").issues[0]).toMatchObject({ path: "$.canvasActions[0].nodeIds", code: "required" });
        expect(planCanvasActions([{ action: "arrange_nodes", layout: "spiral" as never }], canvasSnapshot([]), "run-1").issues[0]).toMatchObject({ path: "$.canvasActions[0].layout", code: "enum" });
    });
});
