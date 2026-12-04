import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import { sameCanvasNodeIgnoringPosition, sameNodeContentProps } from "./canvas-node";
import { canvasImagePreviewWidth, canvasImageRequestWidth, type NodeContentRendererProps } from "./canvas-node-content";
import { CANVAS_GRID_OVERSCAN_PX, CANVAS_WHEEL_COMMIT_DELAY_MS, canvasGridOffset, canvasWheelCommitDecision, canvasWheelCommitRemaining } from "./canvas-surface";
import { canvasNodeLodScale } from "../utils/canvas-live-scale";

/* 性能第 11–13 条（缩放换图、低细节合成效果、悬停/拖动重渲染）的回归保护 */

const SOURCE = "/api/reference-assets/permanent/a.png";

describe("canvasImageRequestWidth：图片选档只升不降", () => {
    it("首次按显示宽度归一到服务端档位", () => {
        expect(canvasImageRequestWidth(null, SOURCE, 177)).toBe(256);
        expect(canvasImageRequestWidth(null, SOURCE, 587)).toBe(640);
    });

    it("缩小视图不降档：已经加载的大图继续用，不发新请求", () => {
        const loaded = { source: SOURCE, width: 640 };
        expect(canvasImageRequestWidth(loaded, SOURCE, canvasImagePreviewWidth(587, 0.3))).toBe(640);
        expect(canvasImageRequestWidth(loaded, SOURCE, canvasImagePreviewWidth(587, 0.1))).toBe(640);
    });

    it("同档内的缩放不换 URL，跨档放大才升一次", () => {
        const loaded = { source: SOURCE, width: 256 };
        // 30% → 40%：587*0.4=235 仍在 256 档
        expect(canvasImageRequestWidth(loaded, SOURCE, canvasImagePreviewWidth(587, 0.4))).toBe(256);
        // 30% → 100%：升到 640 档
        expect(canvasImageRequestWidth(loaded, SOURCE, canvasImagePreviewWidth(587, 1))).toBe(640);
    });

    it("换了图片源就重新选档", () => {
        expect(canvasImageRequestWidth({ source: SOURCE, width: 1280 }, "/api/reference-assets/permanent/b.png", 177)).toBe(256);
    });
});

describe("canvasWheelCommitRemaining：滚轮提交防抖", () => {
    it("距最后一个 wheel 不足 delay 时顺延，而不是中途提交", () => {
        expect(canvasWheelCommitRemaining(1000, 1000)).toBe(CANVAS_WHEEL_COMMIT_DELAY_MS);
        expect(canvasWheelCommitRemaining(1100, 1000)).toBe(CANVAS_WHEEL_COMMIT_DELAY_MS - 100);
        expect(canvasWheelCommitRemaining(1000 + CANVAS_WHEEL_COMMIT_DELAY_MS, 1000)).toBe(0);
        expect(canvasWheelCommitRemaining(5000, 1000)).toBe(0);
    });

    it("定时器严重迟到（主线程忙）时先让出给排队的 wheel，最多 3 次后一定提交", () => {
        const base = { now: 2000, lastWheelAt: 1000, firedLateBy: 300 };
        let state = canvasWheelCommitDecision({ ...base, lateRetries: 0 });
        expect(state.commit).toBe(false);
        state = canvasWheelCommitDecision({ ...base, lateRetries: state.lateRetries });
        state = canvasWheelCommitDecision({ ...base, lateRetries: state.lateRetries });
        expect(state).toMatchObject({ commit: false, lateRetries: 3 });
        expect(canvasWheelCommitDecision({ ...base, lateRetries: 3 }).commit).toBe(true);
        expect(canvasWheelCommitDecision({ now: 2000, lastWheelAt: 1000, firedLateBy: 5, lateRetries: 0 }).commit).toBe(true);
        expect(canvasWheelCommitDecision({ now: 1050, lastWheelAt: 1000, firedLateBy: 0, lateRetries: 0 })).toMatchObject({ commit: false, wait: CANVAS_WHEEL_COMMIT_DELAY_MS - 50 });
    });
});

describe("canvasNodeLodScale：未激活节点按档位拿缩放", () => {
    it("向上取整到档位，同档内的缩放不改变节点 prop", () => {
        expect(canvasNodeLodScale(0.3)).toBe(0.3);
        expect(canvasNodeLodScale(0.31)).toBe(0.35);
        expect(canvasNodeLodScale(0.33)).toBe(0.35);
        expect(canvasNodeLodScale(0.05)).toBe(0.1);
        expect(canvasNodeLodScale(1)).toBe(1);
        expect(canvasNodeLodScale(3.2)).toBe(1);
    });

    it("档位缩放算出的图片档不低于精确缩放（只会略清晰，不会糊）", () => {
        for (const k of [0.12, 0.27, 0.33, 0.47, 0.66, 0.91]) {
            expect(canvasImageRequestWidth(null, SOURCE, canvasImagePreviewWidth(587, canvasNodeLodScale(k)))).toBeGreaterThanOrEqual(canvasImageRequestWidth(null, SOURCE, canvasImagePreviewWidth(587, k)));
        }
    });
});

const node: CanvasNodeData = { id: "n1", type: CanvasNodeType.Image, title: "图", position: { x: 0, y: 0 }, width: 320, height: 240, metadata: { content: SOURCE } };

describe("拖动时节点内容不重渲染", () => {
    it("只有 position 变化视为同一内容", () => {
        expect(sameCanvasNodeIgnoringPosition(node, { ...node, position: { x: 50, y: 80 } })).toBe(true);
        expect(sameCanvasNodeIgnoringPosition(node, { ...node, width: 400 })).toBe(false);
        expect(sameCanvasNodeIgnoringPosition(node, { ...node, metadata: { ...node.metadata } })).toBe(false);
    });

    it("其它 prop 变化（选中、缩放、回调）仍然重渲染", () => {
        const base = { node, isSelected: false, scale: 1, onContentChange: () => undefined } as unknown as NodeContentRendererProps;
        expect(sameNodeContentProps(base, { ...base, node: { ...node, position: { x: 9, y: 9 } } })).toBe(true);
        expect(sameNodeContentProps(base, { ...base, isSelected: true })).toBe(false);
        expect(sameNodeContentProps(base, { ...base, scale: 0.5 })).toBe(false);
        expect(sameNodeContentProps(base, { ...base, onContentChange: () => undefined })).toBe(false);
    });
});

describe("低细节模式释放昂贵合成效果", () => {
    const css = readFileSync(fileURLToPath(new URL("../../../styles/global-canvas-overrides.css", import.meta.url)), "utf8");
    it('[data-lod="low"] 下世界层元素关闭 backdrop-filter、去掉节点大投影', () => {
        expect(css).toMatch(/\[data-lod="low"\] \*,[\s\S]*?backdrop-filter: none !important;/);
        expect(css).toMatch(/\[data-lod="low"\] \{[\s\S]*?--rm-node-shadow: 0 0 #0000;/);
    });
});

describe("canvasGridOffset：点阵层平移改走 transform", () => {
    it("与原 background-position = viewport 的图案逐像素等价（含负坐标、各种间距）", () => {
        for (const size of [22, 28, 40, 6.6, 110, 160]) {
            for (const x of [0, 13, -13, 1234.5, -98765.25]) {
                const offset = canvasGridOffset(x, x / 3, size);
                // 层左上角在 -overscan + offset，图案原点与 viewport.x 同余
                const origin = -CANVAS_GRID_OVERSCAN_PX + offset.x;
                const residue = (((origin - x) % size) + size) % size;
                expect(Math.min(residue, size - residue)).toBeLessThan(1e-6 * Math.max(1, Math.abs(x)));
                expect(offset.x).toBeGreaterThanOrEqual(0);
                expect(offset.x).toBeLessThan(size);
                // 平移量不超过 overscan：四周始终盖满
                expect(offset.x).toBeLessThanOrEqual(CANVAS_GRID_OVERSCAN_PX);
            }
        }
    });
});
