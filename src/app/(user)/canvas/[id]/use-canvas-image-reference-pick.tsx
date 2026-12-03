"use client";

import { useCallback, useState, type MutableRefObject } from "react";
import { nanoid } from "nanoid";

import type { CanvasConnection, CanvasNodeData, Position } from "../types";
import { referenceUploadAnchor, resolveImageReferencePick } from "../utils/canvas-reference-pick";

type MessageApi = { success: (content: string) => unknown; error: (content: string) => unknown; info: (content: string) => unknown };

export type CanvasImageReferencePickerState = { targetId: string; sourceIds: string[]; uploading?: boolean } | null;

/**
 * 空节点「图生图」：以前只把提示词填成「参考原图…」，并不会连接参考图，生成出来是一张与原图无关的文生图（审查 N-b1）。
 * 现在点下去先拿到参考图并连线：画布上只有一张图就直接连；多张就弹出选择；一张都没有就直接打开上传，上传完自动连上。
 */
export function useCanvasImageReferencePick({
    nodesRef,
    connectionsRef,
    setConnections,
    setSelectedNodeIds,
    setDialogNodeId,
    createImageFileNode,
    message,
}: {
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    setConnections: (updater: (current: CanvasConnection[]) => CanvasConnection[]) => void;
    setSelectedNodeIds: (ids: Set<string>) => void;
    setDialogNodeId: (id: string | null) => void;
    createImageFileNode: (file: File, position: Position, preserveSelection?: boolean, openDialog?: boolean) => Promise<string>;
    message: MessageApi;
}) {
    const [picker, setPicker] = useState<CanvasImageReferencePickerState>(null);

    const focusTarget = useCallback(
        (targetId: string) => {
            setSelectedNodeIds(new Set([targetId]));
            setDialogNodeId(targetId);
        },
        [setDialogNodeId, setSelectedNodeIds],
    );

    const connectReference = useCallback(
        (sourceId: string, targetId: string) => {
            if (sourceId === targetId) return;
            if (!connectionsRef.current.some((connection) => connection.fromNodeId === sourceId && connection.toNodeId === targetId)) {
                setConnections((current) => [...current, { id: nanoid(), fromNodeId: sourceId, toNodeId: targetId }]);
            }
            focusTarget(targetId);
        },
        [connectionsRef, focusTarget, setConnections],
    );

    /** 返回 true 表示已经处理完（已连上或已有参考），false 表示正在等用户选/传 */
    const requestImageReference = useCallback(
        (targetId: string) => {
            const pick = resolveImageReferencePick(nodesRef.current, connectionsRef.current, targetId);
            if (pick.kind === "connected") return true;
            if (pick.kind === "single") {
                connectReference(pick.sourceId, targetId);
                message.success("已连上画布里的图片作为参考图");
                return true;
            }
            setPicker({ targetId, sourceIds: pick.kind === "choose" ? pick.sourceIds : [] });
            return false;
        },
        [connectReference, connectionsRef, message, nodesRef],
    );

    const chooseReference = useCallback(
        (sourceId: string) => {
            if (!picker) return;
            connectReference(sourceId, picker.targetId);
            setPicker(null);
        },
        [connectReference, picker],
    );

    const uploadReference = useCallback(
        async (file: File) => {
            if (!picker) return;
            const target = nodesRef.current.find((node) => node.id === picker.targetId);
            if (!target) {
                setPicker(null);
                return;
            }
            const targetId = target.id;
            setPicker(null);
            try {
                const sourceId = await createImageFileNode(file, referenceUploadAnchor(target), false, false);
                connectReference(sourceId, targetId);
                message.success("参考图已上传并连上");
            } catch (error) {
                message.error(error instanceof Error ? `参考图上传失败：${error.message}` : "参考图上传失败");
            }
        },
        [connectReference, createImageFileNode, message, nodesRef, picker],
    );

    const closePicker = useCallback(() => setPicker(null), []);

    return { picker, requestImageReference, chooseReference, uploadReference, closePicker };
}
