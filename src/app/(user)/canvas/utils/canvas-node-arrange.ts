import type { CanvasNodeData, Position } from "../types";
import { canvasNodesBounds } from "./canvas-spatial-index";

export type CanvasArrangeMode = "grid" | "row" | "column";

export type CanvasNodePositionUpdate = { id: string; position: Position };

const ARRANGE_GAP = 24;

/**
 * 把选中的节点按指定模式重新排布，返回位置更新（不修改入参）。
 *
 * - grid：按近似正方形列数排成宫格，格子尺寸取所选节点中最大的宽高
 * - row：同一行，垂直居中对齐在选区原有垂直中心
 * - column：同一列，水平居中对齐在选区原有水平中心
 *
 * 行/列/宫格都以选区原有边界为锚点，整体不会漂移到画布别处。
 */
export function arrangeCanvasNodes(nodes: CanvasNodeData[], ids: Iterable<string>, mode: CanvasArrangeMode): CanvasNodePositionUpdate[] {
    const idSet = new Set(ids);
    const selected = nodes.filter((node) => idSet.has(node.id));
    if (selected.length < 2) return [];

    const base = canvasNodesBounds(selected, 0, 0);
    const centerX = (base.left + base.right) / 2;
    const centerY = (base.top + base.bottom) / 2;
    const maxWidth = Math.max(...selected.map((node) => node.width));
    const maxHeight = Math.max(...selected.map((node) => node.height));

    if (mode === "row") {
        const totalWidth = selected.reduce((sum, node) => sum + node.width, 0) + ARRANGE_GAP * (selected.length - 1);
        let x = centerX - totalWidth / 2;
        return selected.map((node) => {
            const update = { id: node.id, position: { x, y: centerY - node.height / 2 } };
            x += node.width + ARRANGE_GAP;
            return update;
        });
    }

    if (mode === "column") {
        const totalHeight = selected.reduce((sum, node) => sum + node.height, 0) + ARRANGE_GAP * (selected.length - 1);
        let y = centerY - totalHeight / 2;
        return selected.map((node) => {
            const update = { id: node.id, position: { x: centerX - node.width / 2, y } };
            y += node.height + ARRANGE_GAP;
            return update;
        });
    }

    const columns = Math.ceil(Math.sqrt(selected.length));
    const rows = Math.ceil(selected.length / columns);
    const gridWidth = columns * maxWidth + (columns - 1) * ARRANGE_GAP;
    const gridHeight = rows * maxHeight + (rows - 1) * ARRANGE_GAP;
    const originX = centerX - gridWidth / 2;
    const originY = centerY - gridHeight / 2;
    return selected.map((node, index) => ({
        id: node.id,
        position: {
            x: originX + (index % columns) * (maxWidth + ARRANGE_GAP) + (maxWidth - node.width) / 2,
            y: originY + Math.floor(index / columns) * (maxHeight + ARRANGE_GAP) + (maxHeight - node.height) / 2,
        },
    }));
}

export type CanvasAlignMode = "left" | "center-x" | "right" | "top" | "center-y" | "bottom";
export type CanvasDistributeMode = "horizontal" | "vertical";

/**
 * 多选对齐（第六批 D2）：以选区外接矩形为基准，左/水平居中/右/上/垂直居中/下。
 * 只改对应轴的坐标，另一轴保持不动；已经对齐的节点不出更新。
 */
export function alignCanvasNodes(nodes: CanvasNodeData[], ids: Iterable<string>, mode: CanvasAlignMode): CanvasNodePositionUpdate[] {
    const idSet = new Set(ids);
    const selected = nodes.filter((node) => idSet.has(node.id));
    if (selected.length < 2) return [];
    const base = canvasNodesBounds(selected, 0, 0);
    const centerX = (base.left + base.right) / 2;
    const centerY = (base.top + base.bottom) / 2;
    const updates: CanvasNodePositionUpdate[] = [];
    for (const node of selected) {
        let { x, y } = node.position;
        if (mode === "left") x = base.left;
        else if (mode === "right") x = base.right - node.width;
        else if (mode === "center-x") x = centerX - node.width / 2;
        else if (mode === "top") y = base.top;
        else if (mode === "bottom") y = base.bottom - node.height;
        else y = centerY - node.height / 2;
        if (x !== node.position.x || y !== node.position.y) updates.push({ id: node.id, position: { x, y } });
    }
    return updates;
}

/**
 * 等距分布：按该轴上的起点排序，首尾两个不动，中间节点让相邻节点之间的「空隙」相等（与 Figma 一致，按间距而不是按中心）。
 * 少于 3 个节点没有可分布的中间项。节点总宽超过首尾跨度时空隙为负，仍保持等距（会重叠，和设计工具行为一致）。
 */
export function distributeCanvasNodes(nodes: CanvasNodeData[], ids: Iterable<string>, mode: CanvasDistributeMode): CanvasNodePositionUpdate[] {
    const idSet = new Set(ids);
    const selected = nodes.filter((node) => idSet.has(node.id));
    if (selected.length < 3) return [];
    const horizontal = mode === "horizontal";
    const start = (node: CanvasNodeData) => (horizontal ? node.position.x : node.position.y);
    const length = (node: CanvasNodeData) => (horizontal ? node.width : node.height);
    const sorted = [...selected].sort((a, b) => start(a) - start(b) || a.id.localeCompare(b.id));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const span = start(last) + length(last) - start(first);
    const total = sorted.reduce((sum, node) => sum + length(node), 0);
    const gap = (span - total) / (sorted.length - 1);
    const updates: CanvasNodePositionUpdate[] = [];
    let cursor = start(first) + length(first) + gap;
    for (const node of sorted.slice(1, -1)) {
        const value = cursor;
        cursor += length(node) + gap;
        if (Math.abs(value - start(node)) < 0.001) continue;
        updates.push({ id: node.id, position: horizontal ? { x: value, y: node.position.y } : { x: node.position.x, y: value } });
    }
    return updates;
}
