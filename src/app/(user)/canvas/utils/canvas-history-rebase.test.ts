import { describe, expect, it } from "vitest";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import { commitCanvasHistory, deletedNodesUndoTarget, runtimeNodePatches, type CanvasHistoryStack } from "./canvas-history-rebase";

type Entry = { nodes: CanvasNodeData[]; connections: unknown[] };
const connections: unknown[] = [];
const img = (id: string, metadata: CanvasNodeData["metadata"], position = { x: 0, y: 0 }): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: id, position, width: 300, height: 200, metadata });
const entry = (...nodes: CanvasNodeData[]): Entry => ({ nodes, connections });

/** 依次提交快照，模拟防抖提交；返回最终栈和 last */
function run(states: Entry[]) {
    let stack: CanvasHistoryStack<Entry> = { past: [], future: [] };
    let last = states[0];
    for (const current of states.slice(1)) {
        const committed = commitCanvasHistory(stack, last, current);
        stack = committed.stack;
        last = committed.last;
    }
    return { stack, last };
}
/** 模拟 undoCanvas：弹出 past 栈顶 */
const undo = (stack: CanvasHistoryStack<Entry>, last: Entry) => {
    const previous = stack.past[stack.past.length - 1];
    return { stack: { past: stack.past.slice(0, -1), future: [...stack.future, last] }, last: previous };
};

describe("生成结果回写不进撤销历史（QA Q3 / t6）", () => {
    const empty = entry();
    const created = entry(img("a", { status: "idle", prompt: "" }));
    const prompted = entry(img("a", { status: "idle", prompt: "猫" }));
    const loading = entry(img("a", { status: "loading", prompt: "猫", imageTask: { id: "t1" } as never }));
    const done = entry(img("a", { status: "success", prompt: "猫", content: "/r.png", imageTask: undefined }));

    it("loading → success 不形成一步，Ctrl+Z 退回用户的「点生成」之前且保留结果", () => {
        const { stack, last } = run([empty, created, prompted, loading, done]);
        /* 新建、写提示词两步；「点生成」补写结果后与当前状态完全相同，成了空步被合并；结果回写本身也不算 */
        expect(stack.past).toHaveLength(2);
        expect(last).toBe(done);
        const once = undo(stack, last);
        /* 第一次撤销直接退回用户自己的上一步（写提示词之前），结果已补写进去，不再是 loading，也不会重新轮询 */
        expect(once.last.nodes[0].metadata?.prompt).toBe("");
        expect(once.last.nodes[0].metadata?.status).toBe("success");
        expect(once.last.nodes[0].metadata?.content).toBe("/r.png");
        expect(once.last.nodes[0].metadata?.imageTask).toBeUndefined();
        /* 再撤销就是「新建节点」之前 */
        const twice = undo(once.stack, once.last);
        expect(twice.last.nodes).toHaveLength(0);
    });

    it("修前行为对照：如果把回写当成一步，撤销会回到 loading（本用例确认判定条件命中）", () => {
        expect(runtimeNodePatches(loading.nodes, done.nodes).size).toBe(1);
        expect(runtimeNodePatches(prompted.nodes, loading.nodes).size).toBe(0); // 点生成是用户操作
    });

    it("回写期间用户拖动了节点：只把拖动压成一步，位置不算运行时字段", () => {
        const moved = entry(img("a", { status: "success", prompt: "猫", content: "/r.png", imageTask: undefined }, { x: 100, y: 50 }));
        const { stack, last } = run([prompted, loading, moved]);
        expect(stack.past).toHaveLength(1);
        const back = undo(stack, last);
        expect(back.last.nodes[0].position).toEqual({ x: 0, y: 0 });
        expect(back.last.nodes[0].metadata?.status).toBe("success");
    });

    it("撤销后结果才回来：future 里的快照也补写，重做不会让结果倒退", () => {
        const { stack, last } = run([prompted, loading]);
        const back = undo(stack, last); // 回到 prompted，future=[loading]
        /* 此时界面是 prompted（idle），任务结果写到 loading 快照所在节点不会发生；
         * 这里模拟另一个节点 b 的任务在 future 快照里也处于 loading 并完成 */
        const withB = entry(img("a", { status: "idle", prompt: "猫" }), img("b", { status: "loading" }));
        const bDone = entry(img("a", { status: "idle", prompt: "猫" }), img("b", { status: "success", content: "/b.png" }));
        const stack2: CanvasHistoryStack<Entry> = { past: back.stack.past, future: [entry(img("a", { status: "loading" }), img("b", { status: "loading" }))] };
        const committed = commitCanvasHistory(stack2, withB, bDone);
        expect(committed.pushed).toBe(false);
        expect(committed.stack.future[0].nodes[1].metadata?.content).toBe("/b.png");
    });

    it("上传完成（uploadState uploading → 结束）同样不成一步", () => {
        const uploading = entry(img("u", { status: "loading", uploadState: "uploading" }));
        const uploaded = entry(img("u", { status: "success", content: "/u.png", uploadState: undefined }));
        const committed = commitCanvasHistory({ past: [empty], future: [] }, uploading, uploaded);
        expect(committed.pushed).toBe(false);
        expect(committed.stack.past).toEqual([empty]);
    });

    it("普通用户编辑照常压栈", () => {
        const committed = commitCanvasHistory({ past: [], future: [created] }, created, prompted);
        expect(committed.pushed).toBe(true);
        expect(committed.stack.past).toEqual([created]);
        expect(committed.stack.future).toEqual([]);
    });
});

describe("deletedNodesUndoTarget", () => {
    it("防抖未提交时撤销目标是 last，否则是 past 栈顶", () => {
        const a = entry(img("a", {}));
        const b = entry();
        expect(deletedNodesUndoTarget({ past: [a], future: [] }, b, true)).toBe(b);
        expect(deletedNodesUndoTarget({ past: [a], future: [] }, b, false)).toBe(a);
        expect(deletedNodesUndoTarget({ past: [], future: [] }, b, false)).toBeNull();
    });
});

describe("补写后变成空步的「点生成」不再占一次 Ctrl+Z", () => {
    it("点生成分多次写入（loading、写 taskId），结果回来后这些步被合并掉，第一次撤销就退回提示词编辑", () => {
        const a0 = entry(img("a", { status: "idle", prompt: "" }));
        const a1 = entry(img("a", { status: "idle", prompt: "猫" }));
        const a2 = entry(img("a", { status: "loading", prompt: "猫" }));
        const a3 = entry(img("a", { status: "loading", prompt: "猫", imageTask: { id: "t1" } as never }));
        const done = entry(img("a", { status: "success", prompt: "猫", content: "/r.png", imageTask: undefined }));
        const { stack, last } = run([a0, a1, a2, a3, done]);
        const once = undo(stack, last);
        expect(once.last.nodes[0].metadata?.prompt).toBe("");
        expect(once.last.nodes[0].metadata?.content).toBe("/r.png");
        expect(once.last.nodes[0].metadata?.status).toBe("success");
    });

    it("重做栈里与前一状态相同的项也被丢掉", () => {
        const idle = entry(img("a", { status: "idle", prompt: "猫" }));
        const b0 = entry(img("a", { status: "idle", prompt: "猫" }), img("b", { status: "loading" }));
        const b1 = entry(img("a", { status: "idle", prompt: "猫" }), img("b", { status: "success", content: "/b.png" }));
        /* future 栈顶是 b0 的「a 已改提示词」版本；b 结果回写后，栈顶那项与当前完全相同 → 丢弃 */
        const committed = commitCanvasHistory({ past: [], future: [idle, b0] }, b0, b1);
        expect(committed.pushed).toBe(false);
        expect(committed.stack.future).toHaveLength(1);
    });
});

describe("结果之后的任务簿记写入（task.updatedAt / refundStatus）也不占撤销步", () => {
    it("只改 task 簿记字段的变化不成一步，并补写进历史快照", () => {
        const prompted = entry(img("a", { status: "success", prompt: "猫", content: "/r.png" }));
        const settled = entry(img("a", { status: "success", prompt: "猫", content: "/r.png", task: { status: "success", taskId: "t1" } as never }));
        const refunded = entry(img("a", { status: "success", prompt: "猫", content: "/r.png", task: { status: "success", refundStatus: "not_required" } as never }));
        const first = commitCanvasHistory({ past: [prompted], future: [] }, prompted, settled);
        expect(first.pushed).toBe(false);
        const second = commitCanvasHistory(first.stack, first.last, refunded);
        expect(second.pushed).toBe(false);
        expect(second.stack.past).toHaveLength(0); // 原来那项补写后和当前一样，成了空步被合并
    });

    it("用户改提示词同时运行时写了 task：提示词那部分照常成一步", () => {
        const a = entry(img("a", { status: "success", prompt: "猫", content: "/r.png" }));
        const b = entry(img("a", { status: "success", prompt: "狗", content: "/r.png", task: { status: "success" } as never }));
        expect(commitCanvasHistory({ past: [], future: [] }, a, b).pushed).toBe(true);
    });
});

describe("亚像素位置抖动不占撤销步", () => {
    it("只差 0.5 的位置变化不成一步；拖动 1 以上照常成一步", () => {
        const a = entry(img("a", { status: "success" }, { x: 426.5, y: 285 }));
        const nudged = entry(img("a", { status: "success" }, { x: 426, y: 285 }));
        const dragged = entry(img("a", { status: "success" }, { x: 440, y: 285 }));
        expect(commitCanvasHistory({ past: [], future: [] }, a, nudged).pushed).toBe(false);
        expect(commitCanvasHistory({ past: [], future: [] }, a, dragged).pushed).toBe(true);
    });
});

describe("结果回写与亚像素抖动落在同一提交窗口", () => {
    it("loading→success 同时位置 426.5→426：整体不成一步", () => {
        const loading = entry(img("a", { status: "loading" }, { x: 426.5, y: 285 }));
        const done = entry(img("a", { status: "success", content: "/r.png" }, { x: 426, y: 285 }));
        expect(commitCanvasHistory({ past: [], future: [] }, loading, done).pushed).toBe(false);
    });
});
