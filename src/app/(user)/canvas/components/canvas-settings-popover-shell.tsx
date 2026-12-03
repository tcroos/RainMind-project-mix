"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "antd";
import { Settings2 } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasSettingsPopoverPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

type CanvasSettingsPopoverShellProps = {
    label: ReactNode;
    children: (theme: CanvasTheme) => ReactNode;
    buttonClassName?: string;
    defaultButtonClassName: string;
    icon?: ReactNode;
    placement?: CanvasSettingsPopoverPlacement;
    onOpenChange?: (open: boolean) => void;
    buttonAriaLabel?: string;
    open?: boolean;
    syncKey?: string | number;
};

export function CanvasSettingsPopoverShell({ label, children, buttonClassName, defaultButtonClassName, icon, placement = "topLeft", open: controlledOpen, onOpenChange, buttonAriaLabel }: CanvasSettingsPopoverShellProps) {
    const themeName = useThemeStore((state) => state.theme);
    const theme = canvasThemes[themeName];
    /* 画布控件选中色（与 prompt 面板一致的浅蓝）；弹层在 body 上，需要自己带上这两个变量 */
    const activeBg = themeName === "light" ? "#eaf1f5" : "#2a3b46";
    const activeText = themeName === "light" ? "#315d78" : "#f3f5f7";
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [internalOpen, setInternalOpen] = useState(false);
    const open = controlledOpen ?? internalOpen;
    const updateOpen = (nextOpen: boolean) => {
        if (controlledOpen === undefined) setInternalOpen(nextOpen);
        onOpenChange?.(nextOpen);
    };

    useEffect(() => {
        if (!open) return;
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            if (target instanceof Element && target.closest(".ant-select-dropdown")) return;
            if (document.activeElement instanceof HTMLElement && panelRef.current?.contains(document.activeElement)) document.activeElement.blur();
            if (controlledOpen === undefined) setInternalOpen(false);
            onOpenChange?.(false);
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
    }, [controlledOpen, onOpenChange, open]);

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button
                    size="small"
                    type="text"
                    className={buttonClassName || defaultButtonClassName}
                    style={{ background: theme.node.fill, color: theme.node.text }}
                    icon={icon || <Settings2 className="size-3.5" />}
                    aria-label={buttonAriaLabel}
                    aria-haspopup="dialog"
                    onClick={() => updateOpen(!open)}
                >
                    <span className="truncate">{label}</span>
                </Button>
            </span>
            {open
                ? createPortal(
                      <SettingsPanel buttonRef={buttonRef} panelRef={panelRef} placement={placement} theme={theme} activeBg={activeBg} activeText={activeText}>
                          {children(theme)}
                      </SettingsPanel>,
                      document.body,
                  )
                : null}
        </>
    );
}

function panelGeometry(buttonRect: DOMRect, placement: CanvasSettingsPopoverPlacement) {
    const gap = 8;
    const margin = 12;
    const width = Math.min(340, window.innerWidth - margin * 2);
    const alignRight = placement.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const left = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const topSpace = buttonRect.top - gap - margin;
    const bottomSpace = window.innerHeight - buttonRect.bottom - gap - margin;
    const prefersTop = placement.startsWith("top");
    const topPlacement = prefersTop ? topSpace >= 240 || topSpace >= bottomSpace : !(bottomSpace >= 240 || bottomSpace >= topSpace);
    const maxHeight = Math.max(180, topPlacement ? topSpace : bottomSpace);
    return {
        width,
        left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
        topPlacement,
        top: buttonRect.bottom + gap,
        bottom: window.innerHeight - buttonRect.top + gap,
        maxHeight,
    };
}

function SettingsPanel({ buttonRef, panelRef, placement, theme, activeBg, activeText, children }: { buttonRef: RefObject<HTMLSpanElement | null>; panelRef: RefObject<HTMLDivElement | null>; placement: CanvasSettingsPopoverPlacement; theme: CanvasTheme; activeBg: string; activeText: string; children: ReactNode }) {
    /* 逐帧跟随触发按钮：节点尺寸是带动画变化的，只在变化瞬间测一次会抖；这里每帧读 rect，
     * 仅当坐标变化时才直接写 DOM（不触发 React 重渲染），所以动画期间也能跟手、不闪。 */
    useLayoutEffect(() => {
        let raf = 0;
        let lastSignature = "";
        const apply = () => {
            const button = buttonRef.current;
            const panel = panelRef.current;
            if (button && panel) {
                const geo = panelGeometry(button.getBoundingClientRect(), placement);
                const signature = `${geo.left.toFixed(1)}|${geo.topPlacement ? geo.bottom.toFixed(1) : geo.top.toFixed(1)}|${geo.width}|${geo.maxHeight}`;
                if (signature !== lastSignature) {
                    lastSignature = signature;
                    panel.style.width = `${geo.width}px`;
                    panel.style.left = `${geo.left}px`;
                    panel.style.maxHeight = `${geo.maxHeight}px`;
                    if (geo.topPlacement) {
                        panel.style.top = "";
                        panel.style.bottom = `${geo.bottom}px`;
                    } else {
                        panel.style.bottom = "";
                        panel.style.top = `${geo.top}px`;
                    }
                }
            }
            raf = window.requestAnimationFrame(apply);
        };
        apply();
        return () => window.cancelAnimationFrame(raf);
    }, [buttonRef, panelRef, placement]);

    return (
        <div
            ref={panelRef}
            className="canvas-image-settings-popover"
            style={{ position: "fixed", zIndex: 1200, top: 0, left: 0, background: theme.toolbar.panel, borderRadius: 16, boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)", padding: 16, overflowY: "auto", color: theme.node.text, "--canvas-control-active": activeBg, "--canvas-control-active-text": activeText } as CSSProperties}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            {children}
        </div>
    );
}
