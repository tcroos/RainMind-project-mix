import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { canvasThemes } from "@/lib/canvas-theme";
import { ConnectionCreateMenu, NodeCreateMenu, NodeCreateMenuOptions } from "./canvas-page-elements";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("Canvas create menus (style-review P1-3)", () => {
    it("leaves only a zero-size anchor inside the transformed world layer; the menu itself is portalled", () => {
        const markup = renderToStaticMarkup(<NodeCreateMenu position={{ x: 120, y: 340 }} scale={0.64} onCreate={vi.fn()} onClose={vi.fn()} onUpload={vi.fn()} />);
        expect(markup).toContain("data-canvas-menu-anchor");
        expect(markup).toContain("left:120px");
        // SSR 没有 document.body，菜单不在世界层里渲染
        expect(markup).not.toContain("data-canvas-node-create-menu");
        const connection = renderToStaticMarkup(<ConnectionCreateMenu pending={{ connection: { nodeId: "n1", handleType: "source" }, position: { x: 10, y: 20 } }} onCreate={vi.fn()} onClose={vi.fn()} />);
        expect(connection).not.toContain("data-connection-create-menu");
    });

    it("keeps all six entries", () => {
        const markup = renderToStaticMarkup(<NodeCreateMenuOptions theme={canvasThemes.light} onCreate={vi.fn()} onClose={vi.fn()} onUpload={vi.fn()} />);
        for (const label of ["上传", "图片", "视频", "文字", "音频", "全景图"]) expect(markup).toContain(`>${label}<`);
    });

    it("uses the layer table instead of hard-coded z-[n] for menus", () => {
        const elements = read("./canvas-page-elements.tsx");
        const contextMenu = read("../components/canvas-context-menu.tsx");
        expect(elements).not.toContain("z-[120]");
        expect(contextMenu).not.toMatch(/z-\[\d+\]/);
        expect(elements).toContain('canvasZ("menu")');
        expect(contextMenu).toContain('canvasZ("menu")');
        expect(contextMenu).toContain("CanvasMenuPortal");
    });
});
