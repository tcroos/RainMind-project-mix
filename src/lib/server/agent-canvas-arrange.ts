/**
 * 画布 Agent 的整理排版（arrange_nodes）：服务端按节点尺寸与连线算好坐标，翻译成逐个 update_node 的 position。
 *
 * 规划模型只需要说「整理哪些节点、用哪种版式」，不必自己算坐标（move_nodes 逐个算坐标很容易重叠）。
 * - flow：按连线从左到右分层（上游在左、下游在右），同层按原来的纵向顺序；没有连线的节点排在右侧网格里。
 * - grid：按阅读顺序（先上后下、再左后右）排成网格，列数取接近 16:9 的值；每行高度取该行最高的节点。
 * - row / column：按原来的横向 / 纵向顺序排成一行 / 一列，顶端 / 左端对齐。
 * 锚点默认是这批节点原来的左上角（整理只改相对位置，不把整块挪走）；给了 position 时以它为左上角。
 * 与 canvas-auto-layout（画布工具栏「整理」）的间距保持一致。
 */

export type AgentArrangeLayout = "flow" | "grid" | "row" | "column";
export const AGENT_ARRANGE_LAYOUTS: AgentArrangeLayout[] = ["flow", "grid", "row", "column"];

export type ArrangeNode = { id: string; type: string; x?: number; y?: number; width?: number; height?: number };
export type ArrangeConnection = { fromNodeId: string; toNodeId: string };

export const ARRANGE_SPACING = { columnGap: 92, rowGap: 52, componentGap: 112, start: 96 } as const;

const DEFAULT_SIZES: Record<string, { width: number; height: number }> = {
    text: { width: 320, height: 200 },
    image: { width: 320, height: 320 },
    panorama: { width: 480, height: 240 },
    video: { width: 384, height: 216 },
    audio: { width: 320, height: 120 },
};

export function arrangeNodeSize(node: ArrangeNode) {
    const fallback = DEFAULT_SIZES[node.type] || { width: 320, height: 240 };
    return { width: positive(node.width) || fallback.width, height: positive(node.height) || fallback.height };
}

/** 计算整理后的坐标；只返回这批节点，坐标取整。 */
export function arrangeCanvasNodes(nodes: ArrangeNode[], connections: ArrangeConnection[], layout: AgentArrangeLayout, anchor?: { x: number; y: number }) {
    const positions = new Map<string, { x: number; y: number }>();
    if (!nodes.length) return positions;
    const origin = anchor ? { x: anchor.x, y: anchor.y } : currentOrigin(nodes);
    const local =
        layout === "row"
            ? lineLayout(sortBy(nodes, "x"), "row")
            : layout === "column"
              ? lineLayout(sortBy(nodes, "y"), "column")
              : layout === "grid"
                ? gridLayout(readingOrder(nodes))
                : flowLayout(nodes, connections);
    local.forEach((position, id) => positions.set(id, { x: Math.round(origin.x + position.x), y: Math.round(origin.y + position.y) }));
    return positions;
}

function currentOrigin(nodes: ArrangeNode[]) {
    const placed = nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
    if (!placed.length) return { x: ARRANGE_SPACING.start, y: ARRANGE_SPACING.start };
    return { x: Math.min(...placed.map((node) => node.x!)), y: Math.min(...placed.map((node) => node.y!)) };
}

function lineLayout(nodes: ArrangeNode[], direction: "row" | "column") {
    const result = new Map<string, { x: number; y: number }>();
    let cursor = 0;
    for (const node of nodes) {
        const size = arrangeNodeSize(node);
        result.set(node.id, direction === "row" ? { x: cursor, y: 0 } : { x: 0, y: cursor });
        cursor += (direction === "row" ? size.width + ARRANGE_SPACING.columnGap : size.height + ARRANGE_SPACING.rowGap);
    }
    return result;
}

export function arrangeGridColumns(count: number) {
    if (count <= 3) return count;
    // 接近 16:9 的网格：列数 ≈ √(n × 16/9)，上限 8 列。
    return Math.min(8, Math.max(2, Math.round(Math.sqrt((count * 16) / 9))));
}

function gridLayout(nodes: ArrangeNode[], columns = arrangeGridColumns(nodes.length)) {
    const result = new Map<string, { x: number; y: number }>();
    const sizes = nodes.map(arrangeNodeSize);
    const columnWidths = Array.from({ length: columns }, (_, column) => Math.max(0, ...sizes.filter((_, index) => index % columns === column).map((size) => size.width)));
    const columnX = columnWidths.map((_, column) => columnWidths.slice(0, column).reduce((sum, width) => sum + width + ARRANGE_SPACING.columnGap, 0));
    let y = 0;
    for (let start = 0; start < nodes.length; start += columns) {
        const rowSizes = sizes.slice(start, start + columns);
        nodes.slice(start, start + columns).forEach((node, offset) => result.set(node.id, { x: columnX[offset]!, y }));
        y += Math.max(...rowSizes.map((size) => size.height)) + ARRANGE_SPACING.rowGap;
    }
    return result;
}

function flowLayout(nodes: ArrangeNode[], connections: ArrangeConnection[]) {
    const ids = new Set(nodes.map((node) => node.id));
    const edges = connections.filter((edge) => ids.has(edge.fromNodeId) && ids.has(edge.toNodeId) && edge.fromNodeId !== edge.toNodeId);
    const linked = new Set(edges.flatMap((edge) => [edge.fromNodeId, edge.toNodeId]));
    const loose = nodes.filter((node) => !linked.has(node.id));
    if (!edges.length) return gridLayout(readingOrder(nodes));

    // 最长路径分层（Kahn 拓扑序；环上剩余的节点按已知最深层 + 1 处理，不会死循环）。
    const flowNodes = nodes.filter((node) => linked.has(node.id));
    const incoming = new Map(flowNodes.map((node) => [node.id, 0]));
    const outgoing = new Map(flowNodes.map((node) => [node.id, [] as string[]]));
    for (const edge of edges) {
        outgoing.get(edge.fromNodeId)!.push(edge.toNodeId);
        incoming.set(edge.toNodeId, (incoming.get(edge.toNodeId) || 0) + 1);
    }
    const depth = new Map<string, number>();
    const queue = flowNodes.filter((node) => !incoming.get(node.id)).map((node) => node.id);
    queue.forEach((id) => depth.set(id, 0));
    const remaining = new Map(incoming);
    while (queue.length) {
        const id = queue.shift()!;
        for (const next of outgoing.get(id) || []) {
            depth.set(next, Math.max(depth.get(next) ?? 0, (depth.get(id) ?? 0) + 1));
            remaining.set(next, (remaining.get(next) || 0) - 1);
            if (remaining.get(next) === 0) queue.push(next);
        }
    }
    const maxKnown = Math.max(0, ...depth.values());
    flowNodes.forEach((node) => {
        if (!depth.has(node.id)) depth.set(node.id, maxKnown + 1);
    });

    const layers = new Map<number, ArrangeNode[]>();
    flowNodes.forEach((node) => layers.set(depth.get(node.id)!, [...(layers.get(depth.get(node.id)!) || []), node]));
    const ordered = Array.from(layers.keys())
        .sort((left, right) => left - right)
        .map((layer) => sortBy(layers.get(layer)!, "y"));
    const layerHeights = ordered.map((layer) => layer.reduce((sum, node, index) => sum + arrangeNodeSize(node).height + (index ? ARRANGE_SPACING.rowGap : 0), 0));
    const tallest = Math.max(...layerHeights);
    const result = new Map<string, { x: number; y: number }>();
    let x = 0;
    ordered.forEach((layer, layerIndex) => {
        // 每层在最高层的高度内垂直居中，连线更平直。
        let y = (tallest - layerHeights[layerIndex]!) / 2;
        const width = Math.max(...layer.map((node) => arrangeNodeSize(node).width));
        layer.forEach((node) => {
            result.set(node.id, { x, y });
            y += arrangeNodeSize(node).height + ARRANGE_SPACING.rowGap;
        });
        x += width + ARRANGE_SPACING.columnGap;
    });
    if (loose.length) {
        const looseX = x - ARRANGE_SPACING.columnGap + ARRANGE_SPACING.componentGap;
        gridLayout(readingOrder(loose)).forEach((position, id) => result.set(id, { x: looseX + position.x, y: position.y }));
    }
    return result;
}

/** 阅读顺序：按纵坐标分带（同一带 = 垂直方向重叠一半以上），带内从左到右。 */
function readingOrder(nodes: ArrangeNode[]) {
    const byY = sortBy(nodes, "y");
    const bands: ArrangeNode[][] = [];
    for (const node of byY) {
        const band = bands.at(-1);
        const top = node.y ?? Infinity;
        const bandTop = band?.[0]?.y ?? -Infinity;
        const bandHeight = band ? arrangeNodeSize(band[0]!).height : 0;
        if (band && Number.isFinite(top) && top - bandTop < bandHeight / 2) band.push(node);
        else bands.push([node]);
    }
    return bands.flatMap((band) => sortBy(band, "x"));
}

function sortBy(nodes: ArrangeNode[], axis: "x" | "y") {
    const other = axis === "x" ? "y" : "x";
    return nodes
        .map((node, index) => ({ node, index }))
        .sort((left, right) => (left.node[axis] ?? Infinity) - (right.node[axis] ?? Infinity) || (left.node[other] ?? Infinity) - (right.node[other] ?? Infinity) || left.index - right.index)
        .map(({ node }) => node);
}

function positive(value: number | undefined) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
