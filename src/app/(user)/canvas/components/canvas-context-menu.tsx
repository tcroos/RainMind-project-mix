"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Group, PencilLine, Plus, Trash2, Ungroup } from "lucide-react";

import { canvasZ } from "@/lib/canvas-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ContextMenuState } from "../types";
import { CanvasMenuPortal, canvasMenuViewport, placeCanvasMenu } from "./canvas-floating-menu";

export function CanvasNodeContextMenu({
    menu,
    onClose,
    onDuplicate,
    onDelete,
    onRename,
    onGroup,
    onUngroup,
}: {
    menu: ContextMenuState;
    onClose: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    /** 第六批 C1/D1：只在可用时传入（单节点才给重命名，≥2 个未成组才给打组，在组里才给解组） */
    onRename?: () => void;
    onGroup?: () => void;
    onUngroup?: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const menuRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState({ x: menu.x, y: menu.y });

    useLayoutEffect(() => {
        const element = menuRef.current;
        if (!element) return;
        // 夹在顶栏下沿与 Dock 上沿之间，下方放不下时向上展开
        const update = () => setPosition(placeCanvasMenu({ x: menu.x, y: menu.y }, { width: element.offsetWidth, height: element.offsetHeight }, canvasMenuViewport()));
        update();
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, [menu]);

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && menuRef.current?.contains(target)) return;
            onClose();
        };
        window.addEventListener("pointerdown", close, true);
        return () => window.removeEventListener("pointerdown", close, true);
    }, [onClose]);

    return (
        <CanvasMenuPortal>
            <div
                ref={menuRef}
                role="menu"
                data-canvas-floating-menu
                className="canvas-floating-menu fixed min-w-44 overflow-hidden rounded-xl border py-1 shadow-2xl"
                style={{ left: position.x, top: position.y, zIndex: canvasZ("menu"), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onPointerDown={(event) => event.stopPropagation()}
                onContextMenu={(event) => event.preventDefault()}
            >
                {menu.type === "node" && onRename ? <MenuButton icon={<PencilLine className="size-4" />} label="重命名" shortcut="F2" onClick={onRename} /> : null}
                {menu.type === "node" ? <MenuButton icon={<Plus className="size-4" />} label="添加副本" onClick={onDuplicate} /> : null}
                {menu.type === "node" && onGroup ? <MenuButton icon={<Group className="size-4" />} label="打组" shortcut={`${modKey()}G`} onClick={onGroup} /> : null}
                {menu.type === "node" && onUngroup ? <MenuButton icon={<Ungroup className="size-4" />} label="解组" shortcut={`⇧${modKey()}G`} onClick={onUngroup} /> : null}
                <MenuButton icon={<Trash2 className="size-4" />} label="删除" onClick={onDelete} danger />
            </div>
        </CanvasMenuPortal>
    );
}

function modKey() {
    return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl+";
}

function MenuButton({ icon, label, shortcut, onClick, danger = false }: { icon: ReactNode; label: string; shortcut?: string; onClick?: () => void; danger?: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:opacity-80" style={{ color: danger ? "#f87171" : theme.node.text }} onClick={onClick}>
            {icon}
            <span>{label}</span>
            {shortcut ? <kbd className="ml-auto pl-4 font-sans text-[11px] opacity-50">{shortcut}</kbd> : null}
        </button>
    );
}

export function clampCanvasContextMenuPosition(anchor: { x: number; y: number }, menu: { width: number; height: number }, viewport: { width: number; height: number }) {
    const margin = 8;
    return {
        x: Math.max(margin, Math.min(anchor.x, viewport.width - menu.width - margin)),
        y: Math.max(margin, Math.min(anchor.y, viewport.height - menu.height - margin)),
    };
}
