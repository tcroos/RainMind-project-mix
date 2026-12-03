"use client";

import { useCallback, useRef } from "react";

import { deletedNodesUndoTarget } from "../utils/canvas-history-rebase";
import { focusCanvasSurface } from "../utils/canvas-keyboard-focus";
import { useCanvasInteractionCore } from "./use-canvas-interaction-core";
import { useCanvasNavigationActions } from "./use-canvas-navigation-actions";
import { useCanvasNodeActions } from "./use-canvas-node-actions";
import type { CanvasPageState } from "./use-canvas-page-state";

const DELETE_UNDO_MESSAGE_KEY = "canvas-delete-undo";

export function useCanvasInteractions({ state }: { state: CanvasPageState }) {
    const core = useCanvasInteractionCore({ state });
    const nodeActions = useCanvasNodeActions({ state, core });
    const navigation = useCanvasNavigationActions({ state });
    const { message, nodesRef, historyRef, lastHistoryRef, historyCommitTimerRef } = state;
    const { deleteNodes: deleteNodesSilently } = nodeActions;
    /* 提示按钮可能在几秒后才点，始终调用最新的 undoCanvas（它的闭包里有当前节点快照） */
    const undoCanvasRef = useRef(navigation.undoCanvas);
    undoCanvasRef.current = navigation.undoCanvas;

    /**
     * 用户删除节点（Delete 键、右键菜单、多选工具条、悬停工具条）：删完给一条「已删除 N 个节点 · 撤销」提示，
     * 按钮走现有的撤销栈。点撤销时先确认撤销栈顶仍是这次删除，期间又有别的改动就不乱撤，提示用 Ctrl+Z 逐步撤销。
     */
    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            const existing = new Set(nodesRef.current.filter((node) => ids.has(node.id)).map((node) => node.id));
            deleteNodesSilently(ids);
            if (!existing.size) return;
            const undo = () => {
                message.destroy(DELETE_UNDO_MESSAGE_KEY);
                const target = deletedNodesUndoTarget(historyRef.current, lastHistoryRef.current, Boolean(historyCommitTimerRef.current));
                const restorable = target && [...existing].every((id) => target.nodes.some((node) => node.id === id)) && [...existing].every((id) => !nodesRef.current.some((node) => node.id === id));
                if (!restorable) {
                    message.info("删除之后画布又有改动，请用 Ctrl+Z 逐步撤销");
                    return;
                }
                undoCanvasRef.current();
                /* 点完提示里的按钮，键盘焦点回到画布，接着可以继续用快捷键 */
                focusCanvasSurface();
            };
            message.open({
                key: DELETE_UNDO_MESSAGE_KEY,
                type: "success",
                duration: 5,
                content: (
                    <span data-canvas-delete-undo className="inline-flex items-center gap-2">
                        已删除 {existing.size} 个节点
                        <span aria-hidden className="opacity-40">
                            ·
                        </span>
                        <button type="button" className="font-medium text-[#2563eb] hover:underline" onClick={undo}>
                            撤销
                        </button>
                    </span>
                ),
            });
        },
        [deleteNodesSilently, historyCommitTimerRef, historyRef, lastHistoryRef, message, nodesRef],
    );

    return { ...core, ...nodeActions, ...navigation, deleteNodes };
}

export type CanvasInteractions = ReturnType<typeof useCanvasInteractions>;
