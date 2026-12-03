import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_PALETTES } from "@/lib/canvas-palette";

/* 第 15/16 条：焦点环与选中描边令牌必须对每个色盘的底色（渐变两端与中间色标）都 ≥3:1（WCAG 1.4.11） */
const css = readFileSync(fileURLToPath(new URL("../../../styles/global-canvas-overrides.css", import.meta.url)), "utf8");

function tokenValue(selector: ":root" | ".dark", name: string) {
    const block = css.split("第五批 a11y")[1] || "";
    const match = block.match(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`));
    const value = match?.[1].match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    if (!value) throw new Error(`token ${name} missing in ${selector}`);
    return value;
}

function luminance(hex: string) {
    const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a: string, b: string) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

function backgrounds(mode: "light" | "dark") {
    const stops = CANVAS_PALETTES[mode].flatMap((palette) => palette.background.match(/#[0-9a-fA-F]{6}/g) || []);
    return [...stops, canvasThemes[mode].canvas.backdrop].filter((value) => /^#[0-9a-fA-F]{6}$/.test(value));
}

describe("canvas focus / selection tokens", () => {
    for (const mode of ["light", "dark"] as const) {
        const selector = mode === "light" ? ":root" : ".dark";
        for (const token of ["--canvas-focus-ring", "--canvas-selection"]) {
            it(`${mode} ${token} keeps ≥3:1 against every ${mode} palette background`, () => {
                const value = tokenValue(selector, token);
                const worst = Math.min(...backgrounds(mode).map((background) => contrast(value, background)));
                expect(backgrounds(mode).length).toBeGreaterThan(10);
                expect(worst).toBeGreaterThanOrEqual(3);
            });
        }
    }

    it("no longer paints the selected rim as the white–sky–white gradient (2.42:1 on light canvases)", () => {
        const block = css.split("第五批 a11y")[1] || "";
        expect(block).toMatch(/\.rm-node-fresnel\[data-selected="true"\]::before\s*\{[^}]*background: var\(--rm-node-rim/);
    });
});
