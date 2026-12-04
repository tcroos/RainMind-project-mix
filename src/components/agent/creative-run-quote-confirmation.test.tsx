import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CreativeRunQuoteConfirmation } from "./creative-run-quote-confirmation";

describe("CreativeRunQuoteConfirmation", () => {
    it("renders each child quote and the confirmed total", () => {
        const html = renderToStaticMarkup(
            <CreativeRunQuoteConfirmation
                quotes={[
                    { targetId: "run:video:1", taskId: "video", copyIndex: 1, title: "分镜视频", model: "wan-fast", outputSeconds: 5, referenceSeconds: 15, totalSeconds: 20, points: 8000 },
                    { targetId: "run:video:2", taskId: "video", copyIndex: 2, title: "分镜视频", model: "wan-fast", outputSeconds: 5, referenceSeconds: 15, totalSeconds: 20, points: 8000 },
                ]}
                totalPoints={16000}
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );

        expect(html.match(/<th scope="row"/g)).toHaveLength(2);
        expect(html.match(/>20 秒<\/td>/g)).toHaveLength(2);
        expect(html).toContain("合计 16,000 积分");
        expect(html).toContain("确认报价并开始");
        expect(html).toContain("取消任务");
    });

    it("disables both actions while a decision is in flight", () => {
        const html = renderToStaticMarkup(
            <CreativeRunQuoteConfirmation
                quotes={[{ targetId: "run:video:1", taskId: "video", copyIndex: 1, title: "视频任务", model: "wan-fast", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 2000 }]}
                totalPoints={2000}
                confirming
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );

        expect(html.match(/disabled=""/g)).toHaveLength(2);
        expect(html).toContain("正在确认");
    });

    it("lists the full plan (type / count / points) when run tasks are passed, and hides the reference column for image-only references", () => {
        const html = renderToStaticMarkup(
            <CreativeRunQuoteConfirmation
                quotes={[{ targetId: "run:video:1", taskId: "video", copyIndex: 1, title: "模拟视频", model: "mock-video", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 10 }]}
                totalPoints={10}
                tasks={[
                    { id: "poster", title: "赛博朋克海报", type: "image", count: 2, status: "ready" },
                    { id: "video", title: "模拟视频", type: "video", seconds: 5, status: "ready" },
                ]}
                taskPoints={{ poster: 4 }}
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );

        expect(html).toContain("确认创作计划");
        expect(html).toContain(">2 项<");
        expect(html.match(/data-agent-plan-task=/g)).toHaveLength(2);
        expect(html).toContain("图片");
        expect(html).toContain("视频");
        expect(html).toContain("× 2");
        expect(html).toContain("约 4 积分");
        expect(html).toContain("10 积分");
        expect(html).not.toContain(">参考<");
        expect(html).not.toContain("0 秒</td><td");
        expect(html).toContain("预计合计 14 积分");
        expect(html).toContain("确认计划并开始");
    });

    it("shows 按实际 for plan items without a known price", () => {
        const html = renderToStaticMarkup(
            <CreativeRunQuoteConfirmation
                quotes={[{ targetId: "run:video:1", taskId: "video", copyIndex: 1, title: "视频", model: "m", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 3 }]}
                totalPoints={3}
                tasks={[
                    { id: "img", title: "图", type: "image", status: "ready" },
                    { id: "video", title: "视频", type: "video", status: "ready" },
                ]}
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );
        expect(html).toContain("按实际");
        expect(html).toContain("预计合计 3 积分");
    });

    it("shows old and new totals with a one-tap reconfirm when the quote changed", () => {
        const html = renderToStaticMarkup(
            <CreativeRunQuoteConfirmation
                quotes={[{ targetId: "run:video:1", taskId: "video", copyIndex: 1, title: "视频", model: "m", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 12 }]}
                totalPoints={12}
                previousTotalPoints={10}
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );
        expect(html).toContain("data-agent-quote-changed");
        expect(html).toContain("<s>10</s>");
        expect(html).toContain("<strong>12</strong>");
        expect(html).toContain("按新报价确认");
    });

    it("does not flag a change when the previous total equals the new one", () => {
        const html = renderToStaticMarkup(
            <CreativeRunQuoteConfirmation
                quotes={[{ targetId: "run:video:1", taskId: "video", copyIndex: 1, title: "视频", model: "m", outputSeconds: 5, referenceSeconds: 0, totalSeconds: 5, points: 12 }]}
                totalPoints={12}
                previousTotalPoints={12}
                onConfirm={vi.fn()}
                onCancel={vi.fn()}
            />,
        );
        expect(html).not.toContain("data-agent-quote-changed");
        expect(html).toContain("确认报价并开始");
    });
});
