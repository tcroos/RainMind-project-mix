import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("./canvas-assistant-panel.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../styles/global-canvas-overrides.css", import.meta.url)), "utf8");

describe("Canvas Agent floating panel layout (style-review P0-2)", () => {
    it("ends above the Dock orb instead of at bottom-12", () => {
        const bottom = Number(/CANVAS_AGENT_FLOAT_BOTTOM = (\d+)/.exec(source)?.[1]);
        expect(bottom).toBeGreaterThanOrEqual(92);
        // 1440×900 实测：呼吸球顶 828 → 距底 72px；面板底边必须在球上方
        expect(900 - bottom).toBeLessThan(828);
        expect(source).not.toMatch(/canvas-agent-popover fixed bottom-12/);
        expect(source).toContain("...canvasAgentFloatFrameStyle");
    });

    it("remembers the last open/closed state", () => {
        expect(source).toContain("resolveCanvasAgentPanelMount");
        expect(source).toContain('writeCanvasAgentPanelPreference("closed"');
    });

    it("uses an opaque panel background in the agent & context menu block", () => {
        const block = css.slice(css.indexOf("/* agent & context menu"));
        expect(block.length).toBeGreaterThan(0);
        expect(block).toMatch(/\.canvas-agent-popover \{[^}]*background: var\(--canvas-agent-panel-bg/);
        expect(block).toMatch(/backdrop-filter: none/);
        expect(block).toMatch(/\.canvas-floating-menu \{[^}]*var\(--canvas-z-menu\)/);
    });
});
