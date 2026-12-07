import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasAgentProcess, CanvasAgentTimelineItem } from "./canvas-agent-process";
import { AgentTimeline, laneDisplayPhase, laneGroups } from "./canvas-agent-timeline";

type Task = Extract<CanvasAgentTimelineItem, { kind: "task" }>;
const lane = (index: number, phase: NonNullable<Task["lane"]>["phase"], retries = 0) => ({ index, total: 3, concurrency: 2, phase, retries });
const task = (index: number, status: Task["status"], phase: NonNullable<Task["lane"]>["phase"], extra: Partial<Task> = {}): Task => ({ kind: "task", key: `task:s${index}`, taskId: `s${index}`, title: `镜头${index + 1}`, type: "video", status, nodeIds: [], order: index, lane: lane(index, phase), ...extra });

const timeline: CanvasAgentTimelineItem[] = [
    { kind: "text", key: "text:reply", text: "三个镜头并行生成", source: "reply", done: true },
    task(0, "done", "check", { selfCheck: { status: "failed", issues: ["服装颜色与参考不一致"], round: 1 } }),
    task(1, "failed", "failed", { error: "上游超时" }),
    task(2, "running", "generate"),
    { kind: "note", key: "note:x", text: "备注" },
    { kind: "task", key: "task:solo", taskId: "solo", title: "配文", type: "text", status: "done", nodeIds: [] },
];
const process = (items: CanvasAgentTimelineItem[]): CanvasAgentProcess => ({ thinking: "", timeline: items, steps: [], planItems: [], active: false });

describe("时间线并行分路", () => {
    it("连续带 lane 的任务卡合成一组；不带 lane 的任务照常单独渲染", () => {
        const groups = laneGroups(timeline);
        expect(groups.get(1)?.map((item) => item.taskId)).toEqual(["s0", "s1", "s2"]);
        expect(groups.get(2)).toBeNull();
        expect(groups.get(3)).toBeNull();
        expect(groups.has(5)).toBe(false);
    });

    it("每路显示自己的阶段 / 自检 / 失败原因；失败的一路有「重试此路」，run 仍在跑时视频分路禁用、图片分路可重试", () => {
        const html = renderToStaticMarkup(<AgentTimeline process={process(timeline)} live={false} theme={canvasThemes.light} onRetryTask={() => undefined} />);
        expect(html).toContain("并行生成 3 路 · 最多 2 路同时 · 1 路进行中");
        expect(html.match(/data-agent-lane="/g)).toHaveLength(3);
        expect(html).toContain('data-agent-lane-phase="check"');
        expect(html).toContain('data-agent-lane-phase="failed"');
        expect(html).toContain('data-agent-lane-phase="generate"');
        expect(html).toContain("看图自检：服装颜色与参考不一致");
        expect(html).toContain("上游超时");
        expect(html).toContain('data-agent-lane-retry="s1"');
        expect(html).not.toMatch(/disabled=""[^>]*data-agent-lane-retry="s1"|data-agent-lane-retry="s1"[^>]*disabled=""/u);
        expect(html).toContain('data-agent-task-card="done"');
        const live = renderToStaticMarkup(<AgentTimeline process={process(timeline)} live theme={canvasThemes.light} onRetryTask={() => undefined} />);
        expect(live).toMatch(/disabled=""[^>]*data-agent-lane-retry="s1"|data-agent-lane-retry="s1"[^>]*disabled=""/u);
        const imageLanes = timeline.map((item) => (item.kind === "task" && item.lane ? { ...item, type: "image" } : item));
        const liveImage = renderToStaticMarkup(<AgentTimeline process={process(imageLanes)} live theme={canvasThemes.light} onRetryTask={() => undefined} />);
        expect(liveImage).toContain('data-agent-lane-retry="s1"');
        expect(liveImage).not.toMatch(/disabled=""[^>]*data-agent-lane-retry="s1"|data-agent-lane-retry="s1"[^>]*disabled=""/u);
    });

    it("只能一路一路跑（依赖链）时写「分 N 步生成」而不是「并行」；各路相同的跳过自检原因只在组头说一次", () => {
        const skipped = { status: "skipped" as const, issues: [], round: 1, reason: "当前文本模型不能看图，未做画面自检" };
        const seq = (index: number, status: Task["status"], phase: NonNullable<Task["lane"]>["phase"]): Task => ({ ...task(index, status, phase, { type: "image", selfCheck: skipped }), lane: { index, total: 2, concurrency: 1, phase, retries: 0 } });
        const html = renderToStaticMarkup(<AgentTimeline process={process([seq(0, "done", "done"), seq(1, "running", "generate")])} live theme={canvasThemes.light} />);
        expect(html).toContain("分 2 步生成");
        expect(html).not.toContain("并行生成");
        expect(html.match(/当前文本模型不能看图/g)).toHaveLength(1);
        expect(html).toContain("data-agent-lane-shared-skip");
    });

    it("分路卡的图片 / 视频产物用小缩略图，点击定位节点", () => {
        const items: CanvasAgentTimelineItem[] = [task(0, "done", "done", { nodeIds: ["n-0"] }), task(1, "done", "done", { nodeIds: ["n-1"] })];
        const html = renderToStaticMarkup(<AgentTimeline process={process(items)} live={false} theme={canvasThemes.light} resolveResultCard={(nodeId) => ({ nodeId, kind: "image", status: "ready", url: `/api/generation-log-assets/${nodeId}.png`, title: nodeId })} />);
        expect(html.match(/data-agent-lane-thumbs/g)).toHaveLength(2);
        expect(html).toContain("在画布中定位：n-1");
        expect(html).not.toContain("data-agent-result-cards");
    });

    it("阶段：任务状态优先（失败 / 完成），完成后仍在自检或重画时显示自检 / 重试", () => {
        expect(laneDisplayPhase(task(0, "failed", "generate"))).toBe("failed");
        expect(laneDisplayPhase(task(0, "done", "generate"))).toBe("done");
        expect(laneDisplayPhase(task(0, "done", "check"))).toBe("check");
        expect(laneDisplayPhase(task(0, "running", "done"))).toBe("generate");
    });
});

describe("深色模式分路卡", () => {
    it("分路卡底色跟随主题（深色下不再是白底），实测白底上标题几乎看不见", () => {
        const html = renderToStaticMarkup(<AgentTimeline process={process(timeline)} live={false} theme={canvasThemes.dark} />);
        const lanes = html.match(/<li data-agent-lane="[^>]*>/g) || [];
        expect(lanes).toHaveLength(3);
        for (const item of lanes) {
            expect(item).toContain(`background:${canvasThemes.dark.node.subtleSurface}`);
            expect(item).not.toContain("#f8fafc");
        }
    });
});
