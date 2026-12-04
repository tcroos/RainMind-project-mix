import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import type { CreativeAgentRun } from "@/services/api/creative";

import { CreativeMediaResult } from "./creative-media-result";
import { CreativeGenerationRunning, CreativeResultStack, stackSummary } from "./creative-result-stack";
import { buildCreativeStackSlots } from "./creative-result-stack-model";

describe("CreativeResultStack", () => {
    it("folds a multi-image round into a stack with at most 3 back cards and an 展开 N corner badge", () => {
        const slots = buildCreativeStackSlots({ assets: ["a", "b", "c", "d", "e"].map((id) => image(id)), running: false });
        const markup = renderToStaticMarkup(<CreativeResultStack slots={slots} expanded={false} onExpandedChange={() => undefined} />);

        expect(markup).toContain('data-state="collapsed"');
        expect(markup).toContain('data-count="5"');
        expect(count(markup, 'data-testid="creative-stack-back-card"')).toBe(3);
        expect(markup).toContain("展开 5");
        expect(markup).toContain('aria-expanded="false"');
        expect(markup).toContain('aria-label="查看大图"');
        expect(markup).not.toContain('role="list"');
    });

    it("centres the folded stack inside the expanded grid width and pins the badge on the front card", () => {
        const slots = buildCreativeStackSlots({ assets: ["a", "b", "c", "d"].map((id) => image(id)), running: false });
        const markup = renderToStaticMarkup(<CreativeResultStack slots={slots} expanded={false} onExpandedChange={() => undefined} />);

        /* 区域 = 展开后 2 列横图网格 728px，图堆 400+2×30 宽、在区域内 margin auto 居中 */
        expect(markup).toContain('data-area-width="728"');
        expect(markup).toContain("width:min(100%, 728px)");
        expect(markup).toContain("width:min(100%, 460px)");
        expect(markup).toContain("aspect-ratio:460 / 257");
        expect(markup).toMatch(/margin:-12px auto/);
        /* 角标在图堆内部、贴首图右下角，仍是带 aria-expanded / aria-controls 的按钮 */
        const box = markup.slice(markup.indexOf('data-testid="creative-stack-box"'));
        expect(box).toMatch(/<button[^>]*data-testid="creative-stack-expand"[^>]*style="right:calc\(6\.5\d*% \+ 8px\);bottom:calc\(6\.2\d*% \+ 8px\)"[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*aria-label="展开全部 4 张"/);
    });

    it("expands into a ratio-aware grid with 收起 and per-image actions", () => {
        const slots = buildCreativeStackSlots({ assets: ["a", "b", "c", "d"].map((id) => image(id)), running: false });
        const markup = renderToStaticMarkup(<CreativeResultStack slots={slots} expanded onExpandedChange={() => undefined} />);

        expect(markup).toContain('data-state="expanded"');
        expect(markup).toContain('data-columns="2"');
        expect(markup).toContain('data-orientation="landscape"');
        expect(markup).toContain("收起");
        expect(markup).toContain('aria-expanded="true"');
        expect(count(markup, 'role="listitem"')).toBe(4);
        expect(markup).toContain("查看大图：第 4 张");
        expect(markup).toContain('aria-label="继续修改"');
        expect(markup).toContain('aria-label="做成视频"');
        expect(markup).toContain('aria-label="下载"');
        /* 网格不再铺满整行 */
        expect(markup).toContain("min(100%, 728px)");
    });

    it("marks a failed image inside the stack and the pill", () => {
        const run = { tasks: [{ id: "t1", title: "生成", type: "image", count: 4, status: "failed", error: "上游超时" }] } as unknown as CreativeAgentRun;
        const slots = buildCreativeStackSlots({ assets: ["a", "b", "c"].map((id) => image(id)), run, running: false });
        const collapsed = renderToStaticMarkup(<CreativeResultStack slots={slots} expanded={false} onExpandedChange={() => undefined} />);
        const expanded = renderToStaticMarkup(<CreativeResultStack slots={slots} expanded onExpandedChange={() => undefined} />);

        expect(collapsed).toContain('data-failed-count="1"');
        expect(collapsed).toContain("1 张失败");
        expect(collapsed).toMatch(/creative-stack-expand[\s\S]*1 张失败<\/span><\/button>/);
        expect(expanded).toContain('data-kind="failed"');
        expect(expanded).toContain('aria-label="第 4 张生成失败"');
        expect(expanded).toContain("3 张成功 · 1 张失败");
    });

    it("summarises running rounds as N 张生成中 with real completed counts", () => {
        expect(stackSummary({ total: 4, readyCount: 1, pendingCount: 3, failedCount: 0 })).toMatchObject({ badgeLabel: "4 张生成中", badgeMeta: "1/4" });
        expect(stackSummary({ total: 4, readyCount: 0, pendingCount: 4, failedCount: 0 })).toMatchObject({ badgeLabel: "4 张生成中", badgeMeta: "0/4" });
        expect(stackSummary({ total: 3, readyCount: 3, pendingCount: 0, failedCount: 0 })).toMatchObject({ badgeLabel: "展开 3" });
    });
});

describe("CreativeGenerationRunning", () => {
    const base = { message: { content: "正在处理「生成」", createdAt: Date.now() - 10_000 }, expanded: false, onExpandedChange: () => undefined, expectedSeconds: 45, estimateSource: "history" as const };

    it("renders one ratio-matched pending card with stage, elapsed time and an estimated progressbar", () => {
        const run = runningRun(1);
        const markup = renderToStaticMarkup(<CreativeGenerationRunning {...base} run={run} />);

        expect(markup).toContain('data-testid="creative-single-pending"');
        expect(markup).toContain('role="progressbar"');
        expect(markup).toContain("生成中");
        expect(markup).toContain("已用 ");
        expect(markup).toMatch(/估算 \d+%/);
        expect(markup).toContain("aspect-ratio:440 / 248");
    });

    it("folds several pending images into a stack and slots in finished ones", () => {
        const markup = renderToStaticMarkup(<CreativeGenerationRunning {...base} run={runningRun(4)} outputAssets={[image("done")]} />);

        expect(markup).toContain('data-testid="creative-result-stack"');
        expect(markup).toContain('data-ready-count="1"');
        expect(markup).toContain('data-pending-count="3"');
        expect(markup).toContain("4 张生成中");
        expect(markup).toContain(">1/4<");
        /* 生成中的占位堆同样居中、同样角标 */
        expect(markup).toContain('data-area-width="728"');
        expect(markup).toContain('data-testid="creative-stack-expand"');
    });

    it("shows 排队中 while the run is still planning", () => {
        const run = { ...runningRun(4), status: "planning" as const };
        const markup = renderToStaticMarkup(<CreativeGenerationRunning {...base} run={run} message={{ content: "正在理解你的想法", createdAt: Date.now() }} />);
        expect(markup).toContain('data-stage="queued"');
        expect(markup).toContain("排队中");
    });
});

describe("CreativeMediaResult (large)", () => {
    it("folds multiple generated images instead of tiling them in one row", () => {
        const markup = renderToStaticMarkup(<CreativeMediaResult size="large" assets={["a", "b", "c", "d"].map((id) => image(id))} fallbackRatio="16:9" />);
        expect(markup).toContain('data-testid="creative-result-stack"');
        expect(markup).toContain("展开 4");
        expect(markup).not.toContain("repeat(4, minmax(0, 1fr))");
    });

    it("keeps a single image unfolded", () => {
        const markup = renderToStaticMarkup(<CreativeMediaResult size="large" assets={[image("a")]} fallbackRatio="16:9" />);
        expect(markup).not.toContain("creative-result-stack");
        expect(markup).toContain('data-testid="creative-primary-result"');
    });
});

function count(markup: string, needle: string) {
    return markup.split(needle).length - 1;
}

function runningRun(countValue: number): CreativeAgentRun {
    return { id: "run", conversationId: "c", inputMessageId: "u", assistantMessageId: "a", status: "running", assetIds: [], createdAt: Date.now() - 10_000, tasks: [{ id: "t1", title: "生成", type: "image", model: "m", ratio: "16:9", count: countValue, status: "running" }] };
}

function image(id: string): CreativeAsset {
    return { id, userId: "u", conversationId: "c", messageId: "a", sourceRunId: "run", ordinal: 0, type: "image", status: "ready", title: id, serverUrl: `/${id}.png`, width: 1920, height: 1080, metadata: { agentTaskId: "t1" }, createdAt: 1, updatedAt: 1 };
}
