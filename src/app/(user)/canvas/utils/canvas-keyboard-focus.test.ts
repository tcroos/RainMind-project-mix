import { afterEach, describe, expect, it, vi } from "vitest";

import { CanvasNodeType } from "../types";
import { canvasEnterAction, focusCanvasSurface, focusNodePromptInput, isPlainEnter, shouldAutoFocusPromptPanel } from "./canvas-keyboard-focus";

const key = (over: Partial<KeyboardEvent> = {}) => ({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...over }) as KeyboardEvent;

describe("canvasEnterAction：选中单个节点按 Enter 进入输入", () => {
    it("文字节点进入内容编辑", () => {
        expect(canvasEnterAction({ type: CanvasNodeType.Text })).toBe("edit-text");
    });
    it("图片/视频/音频/全景/配置节点聚焦提示词", () => {
        for (const type of [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Panorama, CanvasNodeType.Config]) expect(canvasEnterAction({ type })).toBe("focus-prompt");
    });
    it("没有节点时不做任何事", () => {
        expect(canvasEnterAction(undefined)).toBeNull();
    });
});

describe("isPlainEnter", () => {
    it("只认裸 Enter", () => {
        expect(isPlainEnter(key())).toBe(true);
        expect(isPlainEnter(key({ shiftKey: true }))).toBe(false);
        expect(isPlainEnter(key({ ctrlKey: true }))).toBe(false);
        expect(isPlainEnter(key({ metaKey: true }))).toBe(false);
        expect(isPlainEnter(key({ isComposing: true }))).toBe(false);
        expect(isPlainEnter(key({ key: "a" }))).toBe(false);
    });
});

describe("shouldAutoFocusPromptPanel：单击选中打开的面板不抢焦点", () => {
    it("被标记为安静的节点不聚焦，其它入口（新建、双击、Enter 打开）照常聚焦", () => {
        expect(shouldAutoFocusPromptPanel("n1", "n1")).toBe(false);
        expect(shouldAutoFocusPromptPanel("n2", "n1")).toBe(true);
        expect(shouldAutoFocusPromptPanel("n1", null)).toBe(true);
    });
});

describe("焦点交还 / 聚焦提示词", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("Esc 时把焦点交还最近的画布容器", () => {
        const doc = { activeElement: null as unknown };
        const surface = { focus: vi.fn(() => (doc.activeElement = surface)) };
        const textarea = { closest: vi.fn(() => surface) } as unknown as Element;
        vi.stubGlobal("document", { ...doc, get activeElement() { return doc.activeElement; }, querySelector: vi.fn() });
        expect(focusCanvasSurface(textarea)).toBe(true);
        expect(surface.focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    it("聚焦面板里的提示词框并把光标放到末尾；没有面板时返回 false", () => {
        const input = { value: "abc", focus: vi.fn(), setSelectionRange: vi.fn() };
        const panel = { querySelector: vi.fn(() => input) };
        expect(focusNodePromptInput({ querySelector: vi.fn(() => panel) } as unknown as ParentNode)).toBe(true);
        expect(input.focus).toHaveBeenCalled();
        expect(input.setSelectionRange).toHaveBeenCalledWith(3, 3);
        expect(focusNodePromptInput({ querySelector: vi.fn(() => null) } as unknown as ParentNode)).toBe(false);
    });
});
