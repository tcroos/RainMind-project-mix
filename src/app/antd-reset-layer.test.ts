import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { describe, expect, it } from "vitest";

/**
 * N4 回归：antd/dist/reset.css 必须进 Tailwind 的 base 层。
 * 不分层时 `button, input { overflow: visible }` 压过 utilities 层的 `.truncate`，全站 <button> 截断失效。
 */
describe("antd reset 分层", () => {
    it("layout.tsx 不再以无层级方式引入 reset.css", async () => {
        const layout = await readFile(resolve(process.cwd(), "src/app/layout.tsx"), "utf8");
        expect(layout).not.toMatch(/import\s+["']antd\/dist\/reset\.css["']/);
    });

    it("globals.css 在 tailwindcss 之后以 layer(base) 引入 reset.css", async () => {
        const globals = await readFile(resolve(process.cwd(), "src/app/globals.css"), "utf8");
        const tailwindAt = globals.indexOf('@import "tailwindcss";');
        const resetAt = globals.indexOf('@import "antd/dist/reset.css" layer(base);');
        expect(tailwindAt).toBeGreaterThanOrEqual(0);
        expect(resetAt).toBeGreaterThan(tailwindAt);
    });

    it("编译产物里 reset 的 button 规则落在 @layer base，层序为 theme, base, components, utilities", async () => {
        const from = resolve(process.cwd(), "src/app/globals.css");
        const source = `@import "tailwindcss";\n@import "antd/dist/reset.css" layer(base);\n`;
        const result = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
        expect(result.css).toContain("@layer theme, base, components, utilities;");
        let resetRuleLayers: string[] | null = null;
        result.root.walkRules((rule) => {
            if (resetRuleLayers || !/^button,\s*input$/.test(rule.selector)) return;
            if (!rule.nodes.some((node) => node.type === "decl" && node.prop === "overflow" && node.value === "visible")) return;
            const layers: string[] = [];
            for (let parent = rule.parent; parent && parent.type !== "root"; parent = parent.parent) {
                if (parent.type === "atrule" && (parent as postcss.AtRule).name === "layer") layers.push((parent as postcss.AtRule).params);
            }
            resetRuleLayers = layers;
        });
        expect(resetRuleLayers).toEqual(["base"]);
    }, 60_000);
});
