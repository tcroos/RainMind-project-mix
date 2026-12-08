import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";

import { closeCanvasAgentIfOpen, createCanvasProject, deleteCanvasProject, expectCanvasSaved, expectNoHorizontalOverflow, node, openCanvasAgent, readCanvasProject } from "./canvas-e2e-helpers";
import { E2E_PROTOCOL_ORIGIN } from "./support";

/* Playwright 自带 Chromium 不含 H.264 解码，悬停预览用 VP9（webm）夹具，否则 <video> 必然 onError */
const HOVER_PREVIEW_VIDEO_PATH = fileURLToPath(new URL("./fixtures/hover-preview.webm", import.meta.url));

test.describe.configure({ mode: "serial" });

test("canvas video retry keeps its saved references and creates a fresh request identity", async ({ page, request }) => {
    const references = ["first_frame", "last_frame"].map((role, index) => ({
        type: "image",
        role,
        id: `frame-${index}`,
        name: `frame-${index}.png`,
        source: `https://cdn.example.com/frame-${index}.png`,
        serverUrl: `https://cdn.example.com/frame-${index}.png`,
        mimeType: "image/png",
    }));
    const project = await createCanvasProject(request, {
        title: "视频重试身份复核",
        viewport: { x: 30, y: 80, k: 1 },
        nodes: [
            node("retry-video", "video", 0, 0, 330, 190, {
                status: "error",
                prompt: "keep frames",
                model: "e2e-video",
                size: "16:9",
                seconds: "5",
                videoReferenceMode: "first_last",
                videoReferences: references,
                videoTaskRequest: { clientRequestId: "old-failed-request", attemptNo: 1 },
                /* 现行重试契约：失败节点必须带可核对的原任务 ID，且服务端确认已退款/无需退款才会重新创建 */
                videoTask: { id: "old-failed-task", model: "e2e-video" },
            }),
        ],
        connections: [],
    });
    const submissions: Array<{ id: string; references: unknown[] }> = [];
    await page.route("**/api/generation-tasks/video/old-failed-task", (route) =>
        route.fulfill({ json: { ok: true, data: { task: { id: "old-failed-task", taskId: "old-failed-task", kind: "video", status: "error", needsReview: false, progressPercent: null, power: null, result: null, error: "fixture failure", refundStatus: "refunded" } } } }),
    );
    await page.route("**/api/video-generation-tasks", async (route) => {
        submissions.push({ id: route.request().headers()["x-vozeb-pro-client-request-id"], references: route.request().postDataJSON().references });
        await route.fulfill({ json: { task: { id: "retried-task", model: "e2e-video" } } });
    });
    await page.route("**/api/video-tasks/retried-task", (route) => route.fulfill({ json: { task: { status: "error", error: "fixture terminal failure", canRetry: true } } }));
    await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect.poll(() => submissions.length, { timeout: 20_000 }).toBe(1);
    expect(submissions[0].id).toMatch(/^canvas-video-retry:/);
    expect(submissions[0].id).not.toBe("old-failed-request");
    expect(submissions[0].references).toEqual(references.map((reference) => ({ type: "image", role: reference.role, url: reference.source })));
    /* 节点上只显示一句人话，原始报错收进节点元数据/「详情」（PR #3 起的现行 UI） */
    await expect(page.locator('[data-node-id="retry-video"]').getByRole("alert")).toHaveText("生成失败，请重试");
    await expect.poll(async () => (await readCanvasProject(request, `/api/canvas/projects/${project.id}`)).nodes.find((item) => item.id === "retry-video")?.metadata?.errorDetails, { timeout: 30_000 }).toBe("fixture terminal failure");
});

for (const width of [1280, 390, 430]) {
    test(`canvas recovers a video refreshed during creation without another POST (${width}px)`, async ({ page, request }) => {
        test.setTimeout(240_000);
        await page.setViewportSize({ width, height: 900 });
        const project = await createCanvasProject(request, {
            title: `视频创建刷新恢复 ${width}`,
            viewport: { x: 20, y: 80, k: 1 },
            nodes: [node("video-config", "config", 0, 0, 300, 180, { generationMode: "video", composerContent: "fixture video", size: "16:9", seconds: "5", vquality: "720" })],
            connections: [],
        });
        let releaseCreate!: () => void;
        const createGate = new Promise<void>((resolve) => {
            releaseCreate = resolve;
        });
        const submissions: string[] = [];
        const lookups: string[] = [];
        const resultUrl = "/api/generation-log-assets/permanent/e2e/orphan-video.mp4";
        const video = await request.get(`${E2E_PROTOCOL_ORIGIN}/media/fixture.mp4`);
        const videoBytes = await video.body();
        await page.route("**/api/generation-log-assets/permanent/e2e/orphan-video.mp4*", (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: videoBytes }));
        await page.route("**/api/video-generation-tasks*", async (route) => {
            if (route.request().method() === "POST") {
                submissions.push(route.request().headers()["x-vozeb-pro-client-request-id"] || "");
                await createGate;
                await route.fulfill({ json: { task: { id: "original-video", model: "e2e-video" } } }).catch(() => undefined);
                return;
            }
            const params = new URL(route.request().url()).searchParams;
            lookups.push(params.get("clientRequestId") || "");
            expect(params.get("projectId")).toBe(project.id);
            if (width === 1280 && lookups.length === 1) {
                await route.fulfill({ json: { task: null } });
                return;
            }
            await route.fulfill({ json: { task: { id: "original-video", model: "e2e-video" } } });
        });
        await page.route("**/api/video-tasks/original-video", (route) => route.fulfill({ json: { task: { id: "original-video", status: "success", result: { url: resultUrl, mimeType: "video/mp4" } } } }));
        try {
            await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
            await page.locator('[data-node-id="video-config"]').getByRole("button", { name: "开始生成" }).click();
            await expect.poll(() => submissions.length, { timeout: 20_000 }).toBe(1);
            let outputId = "";
            await expect
                .poll(
                    async () => {
                        const stored = await readCanvasProject(request, `/api/canvas/projects/${project.id}`);
                        const output = stored.nodes.find((item) => item.type === "video");
                        outputId = output?.id || "";
                        return output?.metadata;
                    },
                    { timeout: 20_000 },
                )
                .toMatchObject({ status: "loading", videoTaskRequest: { clientRequestId: submissions[0], attemptNo: 1 } });
            await page.reload({ waitUntil: "domcontentloaded" });
            await expect.poll(() => lookups[0], { timeout: 20_000 }).toBe(submissions[0]);
            if (width === 1280) {
                /* 首次按请求身份查不到时，画布会自动再查（最多 5 次后才转「检查状态」），全程只按原身份查询、不重新提交 */
                await expect.poll(() => lookups.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
                expect(submissions).toHaveLength(1);
            }
            expect(new Set(lookups)).toEqual(new Set([submissions[0]]));
            await expectCanvasSaved(page, 60_000);
            await expect.poll(async () => (await readCanvasProject(request, `/api/canvas/projects/${project.id}`)).nodes.find((item) => item.id === outputId)?.metadata, { timeout: 60_000 }).toMatchObject({ status: "success", content: resultUrl });
            expect(submissions).toHaveLength(1);
            await expectNoHorizontalOverflow(page, `创建窗口刷新 ${width}`);
        } finally {
            releaseCreate();
        }
    });
}

test("canvas keeps editing, selection, linking and persistence fluid", async ({ page, request }) => {
    const project = await createCanvasProject(request, {
        title: `Canvas 交互回归 ${randomUUID().slice(0, 8)}`,
        viewport: { x: 100, y: 110, k: 1 },
        nodes: [
            node("text-source", "text", 60, 100, 240, 170, { content: "创作方向" }),
            node("config-target", "config", 380, 100, 280, 210, { size: "1280x720", composerContent: "" }),
            node("image-target", "image", 200, 360, 260, 200, { content: "/logo.svg", serverUrl: "/logo.svg" }),
        ],
        connections: [],
    });

    try {
        const projectPath = `/api/canvas/projects/${project.id}`;
        const patchRequests: number[] = [];
        page.on("request", (request) => {
            if (request.method() === "PATCH" && new URL(request.url()).pathname === projectPath) patchRequests.push(Date.now());
        });

        await page.setViewportSize({ width: 1280, height: 1000 }); /* 节点提示词面板在节点下方展开，720 高时 @ 菜单落在视口外 */ await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        const surface = page.locator("[data-canvas-surface]");
        await expect(surface).toBeVisible({ timeout: 20_000 });
        await expect(surface).toHaveCSS("background-color", "rgb(250, 250, 250)"); /* canvas-theme.ts 浅色画布底色 #fafafa */
        await expect(surface.locator("[data-canvas-grid]")).toBeVisible();
        await expect(surface.locator("[data-canvas-grid]")).not.toHaveCSS("background-image", "none");

        const configNode = page.locator('[data-node-id="config-target"]');
        await expect.poll(async () => (await configNode.boundingBox())!.height).toBeLessThanOrEqual(182);
        const initialConfigBox = await configNode.boundingBox();
        expect(initialConfigBox).not.toBeNull();
        const generationModeButton = configNode.getByRole("button", { name: "切换生成类型，当前生图" });
        await expect(generationModeButton).toBeVisible();
        await generationModeButton.click();
        await expect(page.getByRole("menuitem", { name: "视频" })).toBeVisible();
        await page.getByRole("menuitem", { name: "视频" }).click();
        await expect(configNode.getByRole("button", { name: "切换生成类型，当前视频" })).toBeVisible();
        await expect(configNode.locator(".canvas-composer-model-picker")).not.toHaveAttribute("title", "gpt-image-2");
        const configDetailsToggle = configNode.getByRole("button", { name: "展开输入与镜头" });
        await expect(configDetailsToggle).toBeVisible();
        await expect(configNode.locator("[data-canvas-config-details]")).toHaveCount(0);
        await configDetailsToggle.click();
        await expect(configNode.getByRole("button", { name: "收起输入与镜头" })).toBeVisible();
        await expect(configNode.locator("[data-canvas-config-details]")).toBeVisible();
        await expect.poll(async () => (await configNode.boundingBox())!.height).toBeGreaterThan(initialConfigBox!.height + 40);
        await configNode.getByRole("button", { name: "收起输入与镜头" }).click();
        await expect(configNode.locator("[data-canvas-config-details]")).toHaveCount(0);
        await expect.poll(async () => (await configNode.boundingBox())!.height).toBeLessThanOrEqual(182);
        await configNode.click({ position: { x: 36, y: 36 } });
        const composer = page.locator('[contenteditable="true"]');
        await expect(composer).toBeVisible();
        await expect.poll(() => composer.evaluate((element) => document.activeElement === element)).toBe(true);
        const composerPatchCount = patchRequests.length;
        await composer.fill("单击即可输入并保存");
        await expect.poll(() => patchRequests.length).toBeGreaterThan(composerPatchCount);
        await expectCanvasSaved(page);

        await page.reload({ waitUntil: "domcontentloaded" });
        const restoredConfigNode = page.locator('[data-node-id="config-target"]');
        await expect.poll(async () => (await restoredConfigNode.boundingBox())!.height).toBeLessThanOrEqual(182);
        await restoredConfigNode.click({ position: { x: 36, y: 36 } });
        await expect(composer).toHaveText("单击即可输入并保存");
        await expect.poll(() => composer.evaluate((element) => document.activeElement === element)).toBe(true);
        await page.getByRole("button", { name: "关闭提示词组装" }).click();

        const imageNode = page.locator('[data-node-id="image-target"]');
        await imageNode.click({ position: { x: 36, y: 36 } });
        const nodePrompt = page.getByRole("textbox", { name: "节点提示词" });
        await expect(nodePrompt).toBeVisible();
        /* 单击选中打开的面板不抢焦点（af0cf06 #3：焦点留在画布给 Delete/Ctrl+C）；点进输入框再输入 */ await nodePrompt.click(); await expect.poll(() => nodePrompt.evaluate((element) => document.activeElement === element)).toBe(true);
        await nodePrompt.fill("222@");
        const mentionMenu = page.locator('[data-canvas-resource-mention-menu="true"]');
        /* @ 菜单只列连入本节点的素材（canvas-resource-references forNode，不含自身）；image-target 无连入，菜单不弹。有连入时的菜单由下方 mention 用例覆盖 */
        await expect(mentionMenu).toHaveCount(0);
        await nodePrompt.fill("放大编辑后仍然同步");
        await page.getByRole("button", { name: "放大提示词输入" }).click();
        /* 放大编辑现为无标题 Modal（canvas-prompt-editor-modal），内嵌同一 CanvasNodePromptPanel：输入框仍叫「节点提示词」，收起键「收起提示词面板」 */
        const promptDialog = page.getByRole("dialog").filter({ has: page.locator('[data-canvas-prompt-editor="expanded"]') });
        const expandedPrompt = promptDialog.getByRole("textbox", { name: "节点提示词" });
        await expect(promptDialog).toBeVisible();
        await expect(promptDialog.locator(".ant-modal-body")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(promptDialog.locator('[data-canvas-prompt-editor="expanded"]')).toHaveCSS("background-color", "rgb(255, 255, 255)");
        await expect(promptDialog.locator(".ant-modal-footer")).toHaveCount(0);
        await expect(expandedPrompt).toHaveValue("放大编辑后仍然同步");
        await expect.poll(() => expandedPrompt.evaluate((element) => document.activeElement === element)).toBe(true);
        await expandedPrompt.fill("弹窗中的长提示词会实时回写原输入框");
        await promptDialog.getByRole("button", { name: "收起提示词面板" }).click();
        await expect(promptDialog).toBeHidden();
        await expect(nodePrompt).toHaveValue("弹窗中的长提示词会实时回写原输入框");

        /* 框选模式已是默认模式（canvas-client-page 初始 "select"），工具条按钮此时是「切换到小手模式」 */
        await expect(page.getByRole("button", { name: "切换到小手模式" })).toBeVisible();
        await expect(surface).toHaveAttribute("data-canvas-interaction-mode", "select");
        await dragSelectionBox(page, page.locator("[data-node-id]"));
        await expectSelectedNodeCount(page, 3);

        const temporaryPanNodeBox = await configNode.boundingBox();
        const temporaryPanViewport = await readWorldTransform(page);
        expect(temporaryPanNodeBox).not.toBeNull();
        await surface.focus();
        await page.keyboard.down("Space");
        await expect(surface).toHaveAttribute("data-canvas-temporary-pan", "true");
        await page.mouse.move(temporaryPanNodeBox!.x + 80, temporaryPanNodeBox!.y + 60);
        await page.mouse.down();
        await page.mouse.move(temporaryPanNodeBox!.x + 140, temporaryPanNodeBox!.y + 95, { steps: 6 });
        await page.mouse.up();
        await page.keyboard.up("Space");
        await expect(surface).toHaveAttribute("data-canvas-temporary-pan", "false");
        await expect(surface).toHaveAttribute("data-canvas-interaction-mode", "select");
        await expect.poll(async () => (await readLocalCanvasViewport(page, project.id))?.x ?? Number.NEGATIVE_INFINITY).toBeGreaterThan(temporaryPanViewport.x + 40);
        const temporaryPanNodeAfter = await configNode.boundingBox();
        expect(temporaryPanNodeAfter!.x - temporaryPanNodeBox!.x).toBeGreaterThan(40);
        expect(temporaryPanNodeAfter!.x - temporaryPanNodeBox!.x).toBeLessThan(80);

        const sourceNode = page.locator('[data-node-id="text-source"]');
        await expect.poll(() => page.locator("[data-canvas-world-viewport]").evaluate((element) => element.scrollTop)).toBe(0);
        await sourceNode.click();
        await page.keyboard.down("Control");
        await page.locator('[data-node-id="config-target"]').click({ position: { x: 36, y: 36 } });
        await page.keyboard.up("Control");
        await expectSelectedNodeCount(page, 2);

        await dragConnection(page, sourceNode, sourceNode);
        await expect(page.locator("[data-connection-create-menu]")).toHaveCount(0);

        await dragConnection(page, sourceNode, page.locator('[data-node-id="config-target"]'));
        await expect(page.locator("[data-connection-id]")).toHaveCount(1);

        const surfaceBounds = await surface.boundingBox();
        expect(surfaceBounds).not.toBeNull();
        await dragConnectionToPoint(page, sourceNode, surfaceBounds!.x + surfaceBounds!.width - 70, surfaceBounds!.y + surfaceBounds!.height - 70);
        const createMenu = page.locator("[data-connection-create-menu]");
        await expect(createMenu).toBeVisible();
        await expect
            .poll(async () => {
                const menu = await createMenu.boundingBox();
                const canvas = await surface.boundingBox();
                return Boolean(menu && canvas && menu.x >= canvas.x && menu.y >= canvas.y && menu.x + menu.width <= canvas.x + canvas.width && menu.y + menu.height <= canvas.y + canvas.height);
            })
            .toBe(true);
        await createMenu.getByRole("button", { name: /图片生成/ }).click();
        await expect(page.locator("[data-connection-id]")).toHaveCount(2);
        await expect(page.locator("[data-node-id]")).toHaveCount(4);
        await page.waitForTimeout(500);
        await expectCanvasSaved(page);
        /* 连线新建的节点落在视口右侧外，画布会平滑平移跟过去（af0cf06 第六批 C4），文字源节点随之移出左边；
         * 等平移结束后用滚轮把它平移回视口再拖（视口只存 localStorage，不产生 PATCH） */
        await expect.poll(async () => JSON.stringify(await sourceNode.boundingBox()), { intervals: [200] }).toBe(JSON.stringify(await sourceNode.boundingBox()));
        const offscreen = await sourceNode.boundingBox();
        await page.mouse.move(surfaceBounds!.x + 40, surfaceBounds!.y + surfaceBounds!.height / 2); /* 左侧空白处：中间有展开的提示词面板会吃掉滚轮 */
        for (let remaining = 220 - offscreen!.x; remaining > 0; remaining -= 100) await page.mouse.wheel(-Math.min(100, remaining), 0);
        await expect.poll(async () => (await sourceNode.boundingBox())!.x).toBeGreaterThan(100);
        await expect(sourceNode).toBeInViewport({ ratio: 1 });

        patchRequests.length = 0;
        const beforeDrag = await sourceNode.boundingBox();
        expect(beforeDrag).not.toBeNull();
        const dragStart = { x: beforeDrag!.x + beforeDrag!.width / 2, y: beforeDrag!.y + beforeDrag!.height - 28 };
        await page.mouse.move(dragStart.x, dragStart.y);
        await page.mouse.down();
        await page.mouse.move(dragStart.x + 90, dragStart.y + 45, { steps: 8 });
        await page.waitForTimeout(400);
        expect(patchRequests).toHaveLength(0);
        await page.mouse.up();
        await expect.poll(() => patchRequests.length).toBe(1);
        await expectCanvasSaved(page);
        const afterDrag = await sourceNode.boundingBox();
        expect(afterDrag!.x).toBeGreaterThan(beforeDrag!.x + 70);

        const resizeHandle = sourceNode.locator('[data-canvas-resize-corner="bottom-right"]');
        const handleBounds = await resizeHandle.boundingBox();
        const beforeResize = await sourceNode.boundingBox();
        expect(handleBounds).not.toBeNull();
        await page.mouse.move(handleBounds!.x + handleBounds!.width / 2, handleBounds!.y + handleBounds!.height / 2);
        await page.mouse.down();
        await page.mouse.move(handleBounds!.x + 75, handleBounds!.y + 45, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => (await sourceNode.boundingBox())!.width).toBeGreaterThan(beforeResize!.width + 40);
        await expect.poll(() => patchRequests.length).toBeGreaterThan(1);
        await expectCanvasSaved(page);

        await page.keyboard.down("Control");
        await imageNode.click({ position: { x: 36, y: 36 } });
        await page.keyboard.up("Control");
        await expectSelectedNodeCount(page, 2);
        await page.getByRole("button", { name: "切换到小手模式" }).click();
        await expect(surface).toHaveAttribute("data-canvas-interaction-mode", "pan");
        await expectSelectedNodeCount(page, 2);
        const copyPatchCount = patchRequests.length;
        await page.keyboard.press("Control+c");
        await page.keyboard.press("Control+v");
        await expect.poll(() => patchRequests.length).toBeGreaterThan(copyPatchCount);
        await expectCanvasSaved(page);
        await expect.poll(() => readCanvasNodeCount(request, projectPath)).toBe(6);
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas node prompt keeps image and video mentions after long text", async ({ page, request }) => {
    const project = await createCanvasProject(request, {
        title: `Canvas 节点长提示词引用 ${randomUUID().slice(0, 8)}`,
        nodes: [
            { ...node("prompt-image", "image", 60, 80, 220, 160, { content: "/api/generation-log-assets/e2e/fixture.png", serverUrl: "/api/generation-log-assets/e2e/fixture.png" }), title: "节点参考图片" },
            { ...node("prompt-video", "video", 60, 300, 220, 160, { content: "/api/generation-log-assets/e2e/fixture.mp4", serverUrl: "/api/generation-log-assets/e2e/fixture.mp4" }), title: "节点参考视频" },
            node("prompt-target", "image", 420, 180, 260, 200, {}),
        ],
        connections: [
            { id: "prompt-image-edge", fromNodeId: "prompt-image", toNodeId: "prompt-target" },
            { id: "prompt-video-edge", fromNodeId: "prompt-video", toNodeId: "prompt-target" },
        ],
    });

    try {
        await page.setViewportSize({ width: 1280, height: 1000 });
        let releasePreview!: () => void;
        const previewGate = new Promise<void>((resolve) => { releasePreview = resolve; });
        const imageBytes = await sharp({ create: { width: 32, height: 24, channels: 4, background: "#7c8cff" } }).png().toBuffer();
        const videoBytes = await readFile(HOVER_PREVIEW_VIDEO_PATH);
        await page.route("**/api/generation-log-assets/e2e/fixture.png*", async (route) => {
            if (new URL(route.request().url()).searchParams.get("width") === "320") {
                await previewGate;
            }
            await route.fulfill({ contentType: "image/png", body: imageBytes });
        });
        await page.route("**/api/generation-log-assets/e2e/fixture.mp4*", (route) => route.fulfill({ contentType: "video/webm", body: videoBytes }));
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await page.locator('[data-node-id="prompt-target"]').click({ position: { x: 40, y: 40 } });
        const prompt = page.getByRole("textbox", { name: "节点提示词" });
        await expect(prompt).toBeVisible({ timeout: 20_000 });

        const longText = Array.from({ length: 16 }, (_, index) => `第 ${index + 1} 条镜头要求保持人物、场景和光线连续。`).join("\n");
        await prompt.fill(`${longText}\n先参考@图`);
        let menu = page.locator('[data-canvas-resource-mention-menu="true"]');
        await expect(menu).toBeVisible();
        const imageOption = menu.getByRole("button").filter({ hasText: "图片1" });
        await expect(imageOption.locator("img")).toBeVisible();
        await imageOption.click();
        const imageMention = `${longText}\n先参考\u2009图片1\u2003\u2009\u2009\u2009\u2009`;
        await expect(prompt).toHaveValue(imageMention);

        await prompt.fill(`${imageMention}再结合@视`);
        menu = page.locator('[data-canvas-resource-mention-menu="true"]');
        await expect(menu).toBeVisible();
        const videoOption = menu.getByRole("button").filter({ hasText: "视频1" });
        await expect(videoOption.locator("video")).toBeVisible();
        await videoOption.click();
        const videoMention = `${imageMention}再结合\u2009视频1\u2003\u2009\u2009\u2009\u2009`;
        await expect(prompt).toHaveValue(videoMention);
        await expect(page.locator('[data-canvas-resource-reference="prompt-image"] img')).toBeVisible();
        await expect(page.locator('[data-canvas-resource-reference="prompt-video"] video')).toBeVisible();
        const imageToken = page.locator("[data-reference-token-visual]").filter({ hasText: "图片1" });
        const videoToken = page.locator("[data-reference-token-visual]").filter({ hasText: "视频1" });
        const hoverPreview = page.locator("[data-canvas-reference-hover-preview]").first();
        const imageBounds = await imageToken.boundingBox();
        expect(imageBounds).not.toBeNull();
        await page.mouse.move(imageBounds!.x + imageBounds!.width / 2, imageBounds!.y + imageBounds!.height / 2);
        await page.mouse.move(10, 10);
        await page.waitForTimeout(300);
        await expect(hoverPreview).toHaveCount(0);
        await imageToken.hover();
        await expect(hoverPreview).toHaveAttribute("data-canvas-hover-preview-state", "loading");
        releasePreview();
        await expect(hoverPreview).toHaveAttribute("data-canvas-hover-preview-state", "loaded");
        await videoToken.hover();
        await expect(hoverPreview).toHaveAttribute("data-canvas-hover-preview-state", "loaded");
        await expect(hoverPreview.getByRole("status")).toHaveCount(0);
        await imageToken.hover();
        await expect(hoverPreview).toHaveAttribute("data-canvas-hover-preview-state", "loaded");
        await page.mouse.move(10, 10);
        await expect(hoverPreview).toHaveCount(0);
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas pan and wheel zoom persist the final viewport after each interaction", async ({ page, request }) => {
    test.setTimeout(240_000);
    const project = await createCanvasProject(request, {
        title: `Canvas 视口交互 ${randomUUID().slice(0, 8)}`,
        viewport: { x: 30, y: 80, k: 1 },
        nodes: [node("viewport-node", "image", 60, 80, 220, 160, {})],
        connections: [],
    });
    const path = `/api/canvas/projects/${project.id}`;
    try {
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        const surface = page.locator("[data-canvas-surface]");
        await expect(surface).toBeVisible();
        await expect(page.getByRole("status", { name: "项目正在加载中" })).toHaveCount(0, { timeout: 20_000 });
        await page.getByRole("button", { name: "切换到小手模式" }).click();
        const bounds = await surface.boundingBox();
        expect(bounds).not.toBeNull();
        /* 右下角现在是 Agent 呼吸球，平移起点改在画布右侧空白处 */
        const start = { x: bounds!.x + bounds!.width * 0.6, y: bounds!.y + bounds!.height * 0.45 };
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x + 90, start.y + 45, { steps: 12 });
        const duringDragTransform = await page.locator("[data-canvas-world-viewport] > div").getAttribute("style");
        await page.waitForTimeout(30_000);
        await expect(page.locator("[data-canvas-world-viewport] > div")).toHaveAttribute("style", duringDragTransform || "");
        await page.mouse.up();
        /* 视口只存本地（43a6bf1）：平移/缩放写 localStorage，不再 PATCH 服务端 */
        const panned = await waitForLocalCanvasViewportChange(page, project.id, { x: 30, y: 80, k: 1 });

        await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
        await page.mouse.wheel(0, -320);
        const zoomed = await waitForLocalCanvasViewportChange(page, project.id, panned);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByRole("status", { name: "项目正在加载中" })).toHaveCount(0, { timeout: 20_000 });
        await expect.poll(async () => readLocalCanvasViewport(page, project.id)).toEqual(zoomed);
        expect(await readCanvasViewport(request, path)).toEqual({ x: 30, y: 80, k: 1 });
        await expect.poll(async () => (await readWorldTransform(page)).k).toBeCloseTo(zoomed.k, 4);
        const restored = await readWorldTransform(page);
        expect(restored.x).toBeCloseTo(zoomed.x, 4);
        expect(restored.y).toBeCloseTo(zoomed.y, 4);
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas keeps an in-progress viewport drag while a concurrent autosave writes nodes", async ({ page, request }) => {
    test.setTimeout(180_000);
    const project = await createCanvasProject(request, {
        title: `Canvas 拖动并发保存 ${randomUUID().slice(0, 8)}`,
        viewport: { x: 30, y: 80, k: 1 },
        nodes: [node("concurrent-node", "image", 60, 80, 220, 160, {})],
        connections: [],
    });
    const projectPath = `/api/canvas/projects/${project.id}`;
    let patchCount = 0;
    let gateNextPatch = false;
    let patchTwoSeen!: () => void;
    const secondPatch = new Promise<void>((resolve) => { patchTwoSeen = resolve; });
    let releaseSecondPatch!: () => void;
    const secondPatchGate = new Promise<void>((resolve) => { releaseSecondPatch = resolve; });

    await page.route(`**${projectPath}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        patchCount += 1;
        const response = await route.fetch();
        if (gateNextPatch) {
            gateNextPatch = false;
            patchTwoSeen();
            await secondPatchGate;
        }
        await route.fulfill({ response }).catch(() => undefined);
    });

    const surface = page.locator("[data-canvas-surface]");
    const world = page.locator("[data-canvas-world-viewport] > div");
    const canvasNode = page.locator('[data-node-id="concurrent-node"]');
    try {
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await expect(surface).toBeVisible();
        await expect(page.getByRole("status", { name: "项目正在加载中" })).toHaveCount(0, { timeout: 20_000 });

        /* 视口只存本地（43a6bf1）不再触发 PATCH，所以用节点拖动制造服务端自动保存 */
        const dragNode = async (dx: number) => {
            const box = await canvasNode.boundingBox();
            expect(box).not.toBeNull();
            const from = { x: box!.x + 36, y: box!.y + 36 };
            await page.mouse.move(from.x, from.y);
            await page.mouse.down();
            await page.mouse.move(from.x + dx, from.y + 20, { steps: 8 });
            await page.mouse.up();
        };

        await dragNode(40);
        await expect.poll(() => patchCount, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
        await expect(page.locator(".canvas-topbar")).toHaveAttribute("data-save-status", "saved", { timeout: 20_000 });

        gateNextPatch = true;
        await dragNode(40);
        await secondPatch;
        const beforeDrag = await readWorldTransform(page);

        await page.getByRole("button", { name: "切换到小手模式" }).click();
        await expect(surface).toHaveAttribute("data-canvas-interaction-mode", "pan");
        const bounds = await surface.boundingBox();
        expect(bounds).not.toBeNull();
        const start = { x: bounds!.x + bounds!.width * 0.6, y: bounds!.y + bounds!.height * 0.45 };
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x + 120, start.y + 60, { steps: 12 });
        const heldTransform = await world.getAttribute("style");

        releaseSecondPatch();
        await page.waitForTimeout(500);
        await expect(world).toHaveAttribute("style", heldTransform || "");

        await page.mouse.up();
        const panned = await waitForLocalCanvasViewportChange(page, project.id, beforeDrag);

        await page.unroute(`**${projectPath}`);
        await expect(page.locator(".canvas-topbar")).toHaveAttribute("data-save-status", "saved", { timeout: 20_000 });
        await expect.poll(async () => (await readCanvasProject(request, projectPath)).nodes.find((item) => item.id === "concurrent-node")?.position.x ?? 0).toBeGreaterThan(100);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByRole("status", { name: "项目正在加载中" })).toHaveCount(0, { timeout: 20_000 });
        await expect.poll(async () => readLocalCanvasViewport(page, project.id)).toEqual(panned);
        await expect.poll(async () => (await readWorldTransform(page)).x).toBeCloseTo(panned.x, 2);
        const restored = await readWorldTransform(page);
        expect(restored.y).toBeCloseTo(panned.y, 2);
        expect(restored.k).toBeCloseTo(panned.k, 2);
    } finally {
        releaseSecondPatch();
        await page.unroute(`**${projectPath}`);
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas video first and last frame roles persist and retry from the output snapshot", async ({ page, request }) => {
    test.setTimeout(120_000);
    const project = await createCanvasProject(request, {
        title: `Canvas 首尾帧 ${randomUUID().slice(0, 8)}`,
        viewport: { x: 36, y: 110, k: 1 },
        nodes: [
            { ...node("first-frame", "image", 430, 60, 220, 150, { content: "https://cdn.example.com/canvas-first.webp", remoteUrl: "https://cdn.example.com/canvas-first.webp", naturalWidth: 1280, naturalHeight: 720 }), title: "首帧图片" },
            { ...node("last-frame", "image", 430, 260, 220, 150, { content: "https://cdn.example.com/canvas-last.webp", remoteUrl: "https://cdn.example.com/canvas-last.webp", naturalWidth: 1280, naturalHeight: 720 }), title: "尾帧图片" },
            node("video-config", "config", 20, 90, 300, 180, { generationMode: "video", composerContent: "让画面从清晨平滑过渡到黄昏", size: "1280x720", seconds: "5", vquality: "720" }),
        ],
        connections: [
            { id: "first-frame-edge", fromNodeId: "first-frame", toNodeId: "video-config" },
            { id: "last-frame-edge", fromNodeId: "last-frame", toNodeId: "video-config" },
        ],
    });
    const submitted: Array<{ prompt: string; references: Array<{ type: string; role: string; url: string }>; clientRequestId: string }> = []; /* 现行重试契约：服务端确认原任务已退款才重新创建 */ await page.route("**/api/generation-tasks/video/canvas-video-task-*", (route) => { const taskId = new URL(route.request().url()).pathname.split("/").pop() || ""; return route.fulfill({ json: { ok: true, data: { task: { id: taskId, taskId, kind: "video", status: "error", needsReview: false, progressPercent: null, power: null, result: null, error: "E2E 视频上游失败", refundStatus: "refunded" } } } }); });

    await page.addInitScript(() => {
        if (!localStorage.getItem("vozeb-pro:theme_store")) localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: "light" }, version: 0 }));
    });
    await page.route("**/api/video-generation-tasks", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const body = route.request().postDataJSON() as { prompt: string; references: Array<{ type: string; role: string; url: string }>; config?: { model?: string } };
        submitted.push({ prompt: body.prompt, references: body.references, clientRequestId: route.request().headers()["x-vozeb-pro-client-request-id"] || "" });
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ task: { id: `canvas-video-task-${submitted.length}`, model: body.config?.model || "video-v1", durationSeconds: 5 } }) });
    });
    await page.route("**/api/video-tasks/**", async (route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ task: { status: "error", error: "E2E 视频上游失败", canRetry: true } }) });
    });

    try {
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("[data-canvas-surface]")).toBeVisible({ timeout: 20_000 });
        const configNode = page.locator('[data-node-id="video-config"]');
        await expect(configNode).toBeVisible();

        let settingsTrigger = configNode.getByRole("button", { name: /^视频设置：/ });
        await settingsTrigger.click();
        let settings = page.locator("[data-canvas-video-reference-settings]");
        await expect(settings).toBeVisible();
        await settings.getByRole("button", { name: "视频参考模式：首尾帧" }).click();
        await settings.getByRole("button", { name: /^设为视频首帧：(首帧图片|图片1)$/ }).click(); /* 候选按画布引用别名（@图片N）命名 */
        await settings.getByRole("button", { name: "选择视频尾帧" }).click();
        await settings.getByRole("button", { name: /^设为视频尾帧：(尾帧图片|图片2)$/ }).click();
        await expect(settings.getByText(/^(首帧图片|图片1)$/).first()).toBeVisible();
        await expect(settings.getByText(/^(尾帧图片|图片2)$/).first()).toBeVisible();
        settingsTrigger = configNode.getByRole("button", { name: /^视频设置：首尾帧/ });
        await settingsTrigger.click();
        await expect(settings).toBeHidden();

        await expect
            .poll(async () => {
                const stored = await readCanvasProject(request, `/api/canvas/projects/${project.id}`);
                return stored.nodes.find((item) => item.id === "video-config")?.metadata;
            })
            .toMatchObject({ videoReferenceMode: "first_last", videoFirstFrame: { nodeId: "first-frame" }, videoLastFrame: { nodeId: "last-frame" } });

        const collapseAgentPanel = page.getByRole("button", { name: "关闭 Agent 对话面板" });
        if (await collapseAgentPanel.isVisible().catch(() => false)) {
            await collapseAgentPanel.click();
            await expect(collapseAgentPanel).toBeHidden();
        }

        for (const width of [390, 430]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 932 });
            await settingsTrigger.click();
            await expect(settings).toBeVisible();
            const bounds = await settings.boundingBox();
            expect(bounds).not.toBeNull();
            expect(bounds!.x).toBeGreaterThanOrEqual(0);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
            await expectNoHorizontalOverflow(page, `Canvas 首尾帧 ${width}px`);
            await settingsTrigger.click();
            await expect(settings).toBeHidden();
        }

        await page.setViewportSize({ width: 1280, height: 900 });
        await page.evaluate(() => localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: "dark" }, version: 0 })));
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("html")).toHaveClass(/dark/);
        settingsTrigger = page.locator('[data-node-id="video-config"]').getByRole("button", { name: /^视频设置：首尾帧/ });
        await settingsTrigger.click();
        settings = page.locator("[data-canvas-video-reference-settings]");
        await expect(settings).toBeVisible();
        await expectNoHorizontalOverflow(page, "Canvas 首尾帧深色主题");
        await settingsTrigger.click();

        await page.locator('[data-node-id="video-config"]').getByRole("button", { name: "开始生成" }).click();
        await expect.poll(() => submitted.length).toBe(1);
        expect(submitted[0].references).toEqual([
            { type: "image", role: "first_frame", url: "https://cdn.example.com/canvas-first.webp" },
            { type: "image", role: "last_frame", url: "https://cdn.example.com/canvas-last.webp" },
        ]);
        const retryButton = page.getByRole("button", { name: "重试" });
        await expect(retryButton).toBeVisible({ timeout: 20_000 });

        settingsTrigger = page.locator('[data-node-id="video-config"]').getByRole("button", { name: /^视频设置：首尾帧/ });
        await settingsTrigger.click();
        settings = page.locator("[data-canvas-video-reference-settings]");
        await settings.getByRole("button", { name: "视频参考模式：普通参考" }).click();
        settingsTrigger = page.locator('[data-node-id="video-config"]').getByRole("button", { name: /^视频设置：普通参考/ });
        await settingsTrigger.click();
        await expect(settings).toBeHidden();

        await retryButton.click();
        await expect.poll(() => submitted.length).toBe(2);
        expect(submitted[1].prompt).toBe(submitted[0].prompt);
        expect(submitted[1].references).toEqual(submitted[0].references);
        expect(submitted[1].clientRequestId).not.toBe(submitted[0].clientRequestId);
        await expect
            .poll(async () => {
                const stored = await readCanvasProject(request, `/api/canvas/projects/${project.id}`);
                return stored.nodes.find((item) => item.type === "video")?.metadata?.videoReferences?.map((reference) => reference.role);
            })
            .toEqual(["first_frame", "last_frame"]);
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas opens the Agent rail at the intended width and keeps a fresh chat after deletion", async ({ page, request }) => {
    const project = await createCanvasProject(request, {
        title: `Canvas Agent 面板 ${randomUUID().slice(0, 8)}`,
        nodes: [
            { ...node("mention-image", "image", 80, 120, 220, 160, { content: `${E2E_PROTOCOL_ORIGIN}/media/fixture.png`, serverUrl: `${E2E_PROTOCOL_ORIGIN}/media/fixture.png` }), title: "协议引用图片" },
            { ...node("mention-video", "video", 340, 120, 220, 160, { content: `${E2E_PROTOCOL_ORIGIN}/media/fixture.mp4`, serverUrl: `${E2E_PROTOCOL_ORIGIN}/media/fixture.mp4` }), title: "协议引用视频" },
        ],
        connections: [],
        chatSessions: [
            {
                id: "agent-session",
                title: "待删除对话",
                messages: [{ id: "agent-message", role: "user", text: "删除后继续输入" }],
                createdAt: "2026-08-06T00:00:00.000Z",
                updatedAt: "2026-08-06T00:00:00.000Z",
            },
            {
                id: "agent-session-two",
                conversationId: "conversation-agent-two",
                title: "第二条对话",
                messages: [{ id: "agent-message-two", role: "user", text: "用于批量删除" }],
                createdAt: "2026-08-05T00:00:00.000Z",
                updatedAt: "2026-08-05T00:00:00.000Z",
            },
            {
                id: "agent-session-three",
                conversationId: "conversation-agent-three",
                title: "第三条对话",
                messages: [{ id: "agent-message-three", role: "user", text: "用于批量删除" }],
                createdAt: "2026-08-04T00:00:00.000Z",
                updatedAt: "2026-08-04T00:00:00.000Z",
            },
        ],
        activeChatId: "agent-session",
    });
    const deletedConversationIds: string[][] = [];
    let persistedAssistantSessions = project.chatSessions;

    try {
        const projectPath = `/api/canvas/projects/${project.id}`;
        await page.route(`**${projectPath}/assistant-conversations`, async (route) => {
            const body = route.request().postDataJSON() as { conversationIds: string[] };
            deletedConversationIds.push(body.conversationIds);
            const removed = new Set(body.conversationIds);
            persistedAssistantSessions = persistedAssistantSessions.filter((session) => !session.conversationId || !removed.has(session.conversationId));
            if (!persistedAssistantSessions.length) {
                persistedAssistantSessions = [{ id: "server-empty-session", title: "新对话", messages: [], createdAt: "2026-08-11T00:00:00.000Z", updatedAt: "2026-08-11T00:00:00.000Z" }];
            }
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({ code: 0, data: { deleted: body.conversationIds.length, chatSessions: persistedAssistantSessions, activeChatId: persistedAssistantSessions[0].id }, msg: "OK" }),
            });
        });
        await page.setViewportSize({ width: 1474, height: 900 });
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await openCanvasAgent(page);

        const panel = page.getByLabel("Canvas Agent 对话面板");
        await expect(panel).toBeVisible({ timeout: 20_000 });
        // 浮层面板默认宽 420（DEFAULT_PANEL_WIDTH），扣掉边框后实测 418
        await expect.poll(async () => Math.round((await panel.boundingBox())?.width || 0)).toBe(418);
        await expect(page.getByRole("button", { name: "关闭 Agent 对话", exact: true })).toHaveAttribute("aria-expanded", "true");

        await page.getByLabel("Canvas Agent 对话面板").getByRole("button", { name: "历史对话", exact: true }).click();
        await page.getByRole("button", { name: "修改标题：待删除对话" }).click();
        await page.getByRole("textbox", { name: "编辑对话标题" }).fill("已修改标题");
        await page.getByRole("textbox", { name: "编辑对话标题" }).press("Enter");
        await expect(page.getByText("已修改标题", { exact: true })).toBeVisible();
        await expect.poll(async () => (await readCanvasProject(request, projectPath)).chatSessions.find((session) => session.id === "agent-session")?.title).toBe("已修改标题");

        await page.getByRole("checkbox", { name: "选择对话：第二条对话" }).check();
        await page.getByRole("checkbox", { name: "选择对话：第三条对话" }).check();
        await page.getByRole("button", { name: "删除所选 (2)" }).click();
        let deleteDialog = page.getByRole("dialog", { name: "删除对话记录？" });
        await deleteDialog.getByRole("button", { name: /删\s*除/ }).click();
        await expect(page.getByText("第二条对话", { exact: true })).toHaveCount(0);
        await expect(page.getByText("第三条对话", { exact: true })).toHaveCount(0);
        expect(deletedConversationIds).toEqual([["conversation-agent-two", "conversation-agent-three"]]);
        await expect.poll(() => readCanvasChatState(request, projectPath)).toEqual({ sessions: 1, messages: 1 });

        await page.getByRole("button", { name: "删除对话：已修改标题" }).click();
        deleteDialog = page.getByRole("dialog", { name: "删除对话记录？" });
        await deleteDialog.getByRole("button", { name: /删\s*除/ }).click();

        // 历史与对话改为同一面板内切换视图（无 tab）：回到对话视图时头部重新出现「历史对话」按钮
        await expect(panel.getByRole("button", { name: "历史对话", exact: true })).toBeVisible();
        const agentComposer = page.getByRole("textbox", { name: "给 Agent 的消息" });
        await expect(agentComposer).toBeVisible();
        await expect(page.getByText("你好，我是你的画布助手", { exact: true })).toBeVisible();
        await expect.poll(() => page.locator("[data-canvas-agent-scroll]").evaluate((element) => element.scrollTop)).toBe(0);
        await expect.poll(() => readCanvasChatState(request, projectPath)).toEqual({ sessions: 1, messages: 0 });

        await agentComposer.fill("222@");
        const mentionPicker = page.getByTestId("canvas-agent-mention-picker");
        await expect(mentionPicker).toBeVisible();
        await expect(mentionPicker.getByRole("button", { name: "引用协议引用图片" })).toBeVisible();
        await expect(mentionPicker.locator("img")).toBeVisible();
        await mentionPicker.getByRole("button", { name: "引用协议引用图片" }).click();
        await expect(agentComposer).toHaveValue("222@图片1 ");
        await expect(mentionPicker).toBeHidden();
        const imageReferenceToken = panel.locator('[data-testid="canvas-agent-reference-token"][data-node-id="mention-image"]');
        await expect(imageReferenceToken.locator("img")).toBeVisible();
        await agentComposer.fill(`${await agentComposer.inputValue()}再参考@`);
        await expect(mentionPicker).toBeVisible();
        await mentionPicker.getByRole("tab", { name: /视频/ }).click();
        await expect(mentionPicker.getByRole("button", { name: "引用协议引用视频" })).toBeVisible();
        await expect(mentionPicker.locator("video")).toBeVisible();
        await mentionPicker.getByRole("button", { name: "引用协议引用视频" }).click();
        await expect(agentComposer).toHaveValue("222@图片1 再参考@视频1 ");
        await expect(mentionPicker).toBeHidden();
        const videoReferenceToken = panel.locator('[data-testid="canvas-agent-reference-token"][data-node-id="mention-video"]');
        await expect(videoReferenceToken.locator("video")).toBeVisible();
        await agentComposer.fill("检查弹层关闭@");
        await expect(mentionPicker).toBeVisible();
        await agentComposer.evaluate((element) => (element as HTMLTextAreaElement).blur());
        await expect(mentionPicker).toBeHidden();
        await agentComposer.fill("");

        const generationPreferencesTrigger = panel.getByRole("button", { name: /生成参数：/ });
        await expect
            .poll(() => panel.locator("[data-canvas-agent-toolbar] button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") || "")))
            .toEqual([expect.stringMatching(/^(继续)?添加参考素材$/), expect.stringMatching(/^(选择创作 Skill|当前 Skill：)/), expect.stringMatching(/^智能规划.*点击/), expect.stringMatching(/^(选择生成模型|已选择 \d+ 个模型)$/), expect.stringMatching(/^生成参数：/), expect.stringMatching(/^自动执行/), "发送"]);
        await expect.poll(async () => Math.round((await generationPreferencesTrigger.boundingBox())?.width || 0)).toBeLessThanOrEqual(128); /* 280eea4/049e4c6：工具行生成参数键上限 128px */
        await generationPreferencesTrigger.click();
        const generationPreferencesPanel = page.locator("[data-creative-generation-preferences]");
        await expect(generationPreferencesPanel).toBeVisible();
        await expect.poll(async () => Math.round((await generationPreferencesPanel.boundingBox())?.width || 0)).toBe(280);
        await expect
            .poll(async () => {
                const bounds = await generationPreferencesPanel.boundingBox();
                return bounds ? bounds.x >= 0 && bounds.x + bounds.width <= 1475 : false;
            })
            .toBe(true);
        await generationPreferencesTrigger.click();

        await closeCanvasAgentIfOpen(page);
        await expect(page.getByRole("button", { name: "打开 Agent 对话", exact: true })).toBeVisible();
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas Agent toolbar stays ordered and its generation settings fit narrow viewports", async ({ page, request }) => {
    const project = await createCanvasProject(request, { title: `Canvas 参数布局 ${randomUUID().slice(0, 8)}`, nodes: [], connections: [] });

    try {
        await page.addInitScript(() => localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: "light" }, version: 0 })));

        for (const width of [390, 430]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 932 });
            await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
            await openCanvasAgent(page);
            const panel = page.getByLabel("Canvas Agent 对话面板");
            const textarea = panel.getByRole("textbox", { name: "给 Agent 的消息" });
            const trigger = panel.getByRole("button", { name: /生成参数：/ });
            await expect(panel).toBeVisible({ timeout: 20_000 });
            /* 输入框自 280eea4 起自适应高度：空时单行（COMPOSER_MIN_HEIGHT 32），多行后长高 */
            await expect.poll(async () => Math.round((await textarea.boundingBox())?.height || 0)).toBeGreaterThanOrEqual(32);
            await textarea.fill("第一行\n第二行\n第三行");
            await expect.poll(async () => Math.round((await textarea.boundingBox())?.height || 0)).toBeGreaterThan(40);
            await textarea.fill("");
            await expect.poll(async () => Math.round((await trigger.boundingBox())?.width || 0)).toBeLessThanOrEqual(128); /* 280eea4/049e4c6：工具行生成参数键上限 128px */
            await expect
                .poll(() => panel.locator("[data-canvas-agent-toolbar] button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") || "")))
                .toEqual([expect.stringMatching(/^(继续)?添加参考素材$/), expect.stringMatching(/^(选择创作 Skill|当前 Skill：)/), expect.stringMatching(/^智能规划.*点击/), expect.stringMatching(/^(选择生成模型|已选择 \d+ 个模型)$/), expect.stringMatching(/^生成参数：/), expect.stringMatching(/^自动执行/), "发送"]);
            await expect
                .poll(async () => {
                    const controls = panel.locator("[data-creative-agent-controls='compact']");
                    /* 自 280eea4 起生成参数与「自动执行」同在 middle 容器内（嵌套两层），参数键改用 trigger 自身量取 */
                    const toolBoxes = await controls.locator(":scope > button").evaluateAll((buttons) =>
                        buttons.slice(0, 3).map((button) => {
                            const bounds = button.getBoundingClientRect();
                            return { left: bounds.left, right: bounds.right };
                        }),
                    );
                    const triggerBox = await trigger.boundingBox();
                    return {
                        leftToolGaps: toolBoxes.slice(1).map((box, index) => Math.round(box.left - toolBoxes[index].right)),
                        parameterAfterModel: triggerBox && toolBoxes[2] ? Math.round(triggerBox.x - toolBoxes[2].right) : null,
                        parameterX: triggerBox ? Math.round(triggerBox.x) : null,
                    };
                })
                .toMatchObject({ leftToolGaps: [4, 4], parameterAfterModel: 8 });
            await expect
                .poll(() =>
                    trigger
                        .locator("span")
                        .first()
                        .evaluate((element) => ({
                            text: element.textContent || "",
                            clipped: element.scrollWidth > element.clientWidth,
                            overflow: getComputedStyle(element).overflow,
                            textOverflow: getComputedStyle(element).textOverflow,
                        })),
                )
                .toMatchObject({ clipped: false, overflow: "visible", textOverflow: "clip" });

            await trigger.click();
            const visiblePreferencesPanel = page.locator("[data-creative-generation-preferences]:visible");
            await expect(visiblePreferencesPanel).toBeVisible();
            await expect.poll(async () => Math.round((await visiblePreferencesPanel.boundingBox())?.width || 0)).toBe(280);
            await expect
                .poll(async () => {
                    const bounds = await visiblePreferencesPanel.boundingBox();
                    return bounds ? bounds.x >= 0 && bounds.x + bounds.width <= width + 1 : false;
                })
                .toBe(true);
            await expectNoHorizontalOverflow(page, `Canvas Agent 参数 ${width}px`);
            await trigger.click();
            await expect(trigger).toHaveAttribute("aria-expanded", "false");
            await expect(page.locator("[data-creative-generation-preferences]:visible")).toHaveCount(0);
        }

        await closeCanvasAgentIfOpen(page);
        await page.getByRole("button", { name: "切换到深色主题" }).click();
        await expect(page.locator("html")).toHaveClass(/dark/);
        await openCanvasAgent(page);
        const darkTrigger = page.getByLabel("Canvas Agent 对话面板").getByRole("button", { name: /生成参数：/ });
        await darkTrigger.click();
        const darkPanel = page.locator("[data-creative-generation-preferences]:visible");
        await expect(darkPanel).toBeVisible();
        await expect.poll(async () => Math.round((await darkPanel.boundingBox())?.width || 0)).toBe(280);
        await expectNoHorizontalOverflow(page, "Canvas Agent 参数深色主题");
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas keeps project chat state isolated during client-side project navigation", async ({ page, request }) => {
    const project = await createCanvasProject(request, {
        title: `Canvas 会话隔离 ${randomUUID().slice(0, 8)}`,
        nodes: [],
        connections: [],
        chatSessions: [
            {
                id: "source-session",
                title: "只属于原画布",
                messages: [{ id: "source-message", role: "user", text: "这条消息不能进入新画布" }],
                createdAt: "2026-08-11T00:00:00.000Z",
                updatedAt: "2026-08-11T00:00:00.000Z",
            },
        ],
        activeChatId: "source-session",
    });
    let createdProjectId = "";

    try {
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await openCanvasAgent(page);
        await expect(page.getByText("这条消息不能进入新画布", { exact: true })).toBeVisible({ timeout: 20_000 });
        await page.getByRole("button", { name: "打开资产面板" }).click();
        await page.getByRole("button", { name: "新建画布" }).click();
        await expect.poll(() => new URL(page.url()).pathname.split("/").pop()).not.toBe(project.id);
        createdProjectId = new URL(page.url()).pathname.split("/").pop() || "";

        await openCanvasAgent(page);
        await expect(page.getByText("你好，我是你的画布助手", { exact: true })).toBeVisible({ timeout: 20_000 });
        await expect(page.getByText("这条消息不能进入新画布", { exact: true })).toHaveCount(0);
        await expect.poll(async () => (await readCanvasProject(request, `/api/canvas/projects/${createdProjectId}`)).chatSessions).toEqual([]);
    } finally {
        await deleteCanvasProject(request, project.id);
        if (createdProjectId) await deleteCanvasProject(request, createdProjectId);
    }
});

test("canvas separates project management from the command menu and keeps assets in a four-column rail", async ({ page, request }) => {
    const targetTitle = `Canvas 切换目标 ${randomUUID().slice(0, 8)}`;
    const target = await createCanvasProject(request, { title: targetTitle, nodes: [], connections: [] });
    const project = await createCanvasProject(request, {
        title: `Canvas 资产侧栏 ${randomUUID().slice(0, 8)}`,
        nodes: Array.from({ length: 5 }, (_, index) => node(`asset-${index + 1}`, "image", index * 180, 120, 160, 120, { content: "/logo.svg", naturalWidth: 160, naturalHeight: 120 })),
        connections: [],
    });

    try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        const surface = page.locator("[data-canvas-surface]");
        await expect(surface).toBeVisible({ timeout: 20_000 });
        await expectCanvasSaved(page);
        await expect(page.getByLabel("画布已保存")).toHaveCount(0);

        await page.getByRole("button", { name: "打开画布菜单" }).click();
        await expect(page.getByRole("menuitem", { name: "导入素材" })).toBeVisible();
        await expect(page.getByRole("menuitem", { name: "资产面板" })).toHaveCount(0);
        await expect(page.getByRole("menuitem", { name: "删除画布" })).toBeVisible();
        await expect(page.getByRole("menuitem", { name: "新建画布" })).toHaveCount(0);
        await expect(page.getByRole("menuitem", { name: "我的画布" })).toHaveCount(0);
        await page.getByRole("button", { name: "打开画布菜单" }).click();

        const closedWidth = (await surface.boundingBox())?.width || 0;
        await page.getByRole("button", { name: "打开资产面板" }).click();
        const panel = page.getByLabel("Canvas 资产面板");
        await expect(panel).toBeVisible();
        await expect.poll(async () => closedWidth - ((await surface.boundingBox())?.width || 0)).toBeGreaterThan(300);

        const cards = panel.locator('[data-testid="canvas-current-assets-grid"] > article');
        await expect(cards).toHaveCount(5);
        const cardBoxes = await cards.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect()).map(({ left, top, width }) => ({ left, top, width })));
        expect(new Set(cardBoxes.slice(0, 4).map((box) => Math.round(box.top))).size).toBe(1);
        expect(cardBoxes.slice(0, 4).map((box) => Math.round(box.left))).toEqual([...cardBoxes.slice(0, 4).map((box) => Math.round(box.left))].sort((a, b) => a - b));
        expect(cardBoxes[4].top).toBeGreaterThan(cardBoxes[0].top + cardBoxes[0].width);
        await expect(panel.getByText("asset-1", { exact: true })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "定位asset-1" })).toBeVisible();

        await panel.getByRole("button", { name: "切换画布" }).click();
        await page.getByRole("menuitem").filter({ hasText: targetTitle }).click();
        await expect.poll(() => new URL(page.url()).pathname).toBe(`/canvas/${target.id}`);

        for (const width of [390, 430]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 932 });
            await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
            await expect(surface).toBeVisible({ timeout: 20_000 }); await expect(page.getByRole("status", { name: "项目正在加载中" })).toHaveCount(0, { timeout: 20_000 }); await expectCanvasSaved(page); /* 加载完成后再量顶栏 */
            const topbarGeometry = await page.locator(".canvas-topbar").evaluate((topbar) => {
                const title = topbar.querySelector<HTMLElement>(".canvas-topbar-title");
                const assets = topbar.querySelector<HTMLElement>('[aria-label="打开资产面板"], [aria-label="关闭资产面板"]');
                const actions = topbar.querySelector<HTMLElement>(".canvas-topbar-actions");
                const controls = actions ? Array.from(actions.querySelectorAll<HTMLElement>("button, a")).filter((control) => getComputedStyle(control).display !== "none") : [];
                const bounds = (element: Element | null) => {
                    if (!element) return null;
                    const rect = element.getBoundingClientRect();
                    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
                };
                return {
                    viewportWidth: window.innerWidth,
                    documentWidth: document.documentElement.scrollWidth,
                    title: bounds(title),
                    assets: bounds(assets),
                    actions: bounds(actions),
                    controls: controls.map((control) => bounds(control)),
                };
            });
            expect(topbarGeometry.documentWidth).toBeLessThanOrEqual(width + 1);
            expect(topbarGeometry.title).not.toBeNull();
            expect(topbarGeometry.assets).not.toBeNull();
            expect(topbarGeometry.actions).not.toBeNull();
            /* 43a6bf1 起标题后多了保存状态图标，390 宽下左栏 calc(100vw - 196px) 只给标题留约 58px（截断显示） */
            expect(topbarGeometry.title!.width).toBeGreaterThanOrEqual(56);
            expect(topbarGeometry.assets!.width).toBeGreaterThanOrEqual(30);
            expect(topbarGeometry.title!.right).toBeLessThanOrEqual(topbarGeometry.assets!.left + 1);
            expect(topbarGeometry.title!.right).toBeLessThanOrEqual(topbarGeometry.actions!.left + 1);
            expect(topbarGeometry.controls.every((control) => control && control.left >= -1 && control.right <= topbarGeometry.viewportWidth + 1)).toBe(true);

            if (width === 390) {
                await page.getByRole("button", { name: "打开资产面板" }).click();
                const mobilePanel = page.getByLabel("Canvas 资产面板");
                await expect(mobilePanel).toBeVisible();
                await expect.poll(async () => (await mobilePanel.boundingBox())?.x ?? Number.NEGATIVE_INFINITY, { timeout: 3_000 }).toBeGreaterThanOrEqual(-1);
                const mobileBounds = await mobilePanel.boundingBox();
                expect(mobileBounds).not.toBeNull();
                expect(mobileBounds!.x).toBeGreaterThanOrEqual(0);
                expect(mobileBounds!.x + mobileBounds!.width).toBeLessThanOrEqual(width + 1);
                await expectNoHorizontalOverflow(page, "Canvas 资产侧栏 390px");
            }
        }
    } finally {
        await deleteCanvasProject(request, project.id);
        await deleteCanvasProject(request, target.id);
    }
});

test("canvas Agent keeps simultaneous runs bound to separate chats", async ({ page, request }) => {
    const project = await createCanvasProject(request, { title: `Canvas Agent 运行隔离 ${randomUUID().slice(0, 8)}`, nodes: [], connections: [] });
    const createBodies: Array<Record<string, unknown>> = [];
    const runs = new Map<string, Record<string, unknown>>();

    await page.route("**/api/agent/runs?**", async (route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { runs: [] }, msg: "OK" }) });
    });
    await page.route("**/api/agent/runs", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const body = route.request().postDataJSON() as Record<string, unknown>;
        createBodies.push(body);
        const index = createBodies.length;
        const run = {
            id: `run-${index}`,
            conversationId: `conversation-${index}`,
            inputMessageId: `input-${index}`,
            assistantMessageId: `assistant-${index}`,
            status: "running",
            surface: "canvas",
            projectId: project.id,
            assetIds: [],
            tasks: [],
        };
        runs.set(run.id, run);
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { run, created: true }, msg: "OK" }) });
    });
    await page.route(/\/api\/agent\/runs\/run-\d+$/, async (route) => {
        const runId = new URL(route.request().url()).pathname.split("/").pop() || "";
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { run: runs.get(runId) }, msg: "OK" }) });
    });
    await page.route(/\/api\/agent\/runs\/run-\d+\/events$/, async (route) => {
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: 'event: run.planning\ndata: {"data":{}}\n\n' });
    });

    try {
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await openCanvasAgent(page);
        const composer = page.getByRole("textbox", { name: "给 Agent 的消息" });
        await expect(composer).toBeVisible({ timeout: 20_000 });
        await composer.fill("第一条后台任务");
        await page.getByRole("button", { name: "发送" }).click();
        await expect.poll(() => createBodies.length).toBe(1);

        await page.getByRole("button", { name: "新建对话" }).click();
        await expect(composer).toBeEnabled();
        await composer.fill("第二条后台任务");
        await page.getByRole("button", { name: "发送" }).click();
        await expect.poll(() => createBodies.length).toBe(2);

        expect(createBodies.map((body) => body.conversationId)).toEqual([undefined, undefined]);
        await expect
            .poll(async () => {
                const sessions = (await readCanvasProject(request, `/api/canvas/projects/${project.id}`)).chatSessions;
                return sessions
                    .map((session) => session.conversationId)
                    .filter(Boolean)
                    .sort();
            })
            .toEqual(["conversation-1", "conversation-2"]);

        await page.getByLabel("Canvas Agent 对话面板").getByRole("button", { name: "历史对话", exact: true }).click();
        await page.getByRole("button", { name: "进入对话：第一条后台任务" }).click();
        await expect(page.getByText(/正在理解需求并分析当前画布|任务仍在后台运行/)).toBeVisible();
        await expect(page.getByText("第一条后台任务", { exact: true })).toBeVisible();
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas remains operable with 10001 nodes and 10000 connections", async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    const nodes = Array.from({ length: 10_001 }, (_, index) => node(`perf-node-${index}`, index % 9 === 0 ? "config" : "text", (index % 100) * 320, Math.floor(index / 100) * 240, 240, 160, { content: `节点 ${index}` }));
    const connections = Array.from({ length: 10_000 }, (_, index) => {
        const sourceIndex = (index * 17) % 10_001;
        let targetIndex = (index * 37 + 1) % 10_001;
        if (targetIndex === sourceIndex) targetIndex = (targetIndex + 1) % 10_001;
        return { id: `perf-edge-${index}`, fromNodeId: `perf-node-${sourceIndex}`, toNodeId: `perf-node-${targetIndex}` };
    });
    const project = await createCanvasProject(request, { title: `Canvas 性能回归 ${randomUUID().slice(0, 8)}`, viewport: { x: 80, y: 100, k: 1 }, nodes, connections });

    try {
        await page.addInitScript(() => localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: "dark" }, version: 0 })));
        const startedAt = Date.now();
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("[data-canvas-surface]")).toBeVisible({ timeout: 20_000 });
        await expect(page.locator('[data-node-id="perf-node-0"]')).toBeVisible();
        const interactiveMs = Date.now() - startedAt;
        const renderedNodeCount = await page.locator("[data-node-id]").count();
        expect(renderedNodeCount).toBeGreaterThan(0);
        expect(renderedNodeCount).toBeLessThan(nodes.length);

        await page.getByRole("button", { name: "打开小地图" }).click();
        await expect(page.locator("[data-canvas-minimap] canvas")).toBeVisible();
        expect(await page.locator("[data-canvas-minimap] [data-node-id]").count()).toBe(0);

        const surface = page.locator("[data-canvas-surface]");
        const bounds = await surface.boundingBox();
        expect(bounds).not.toBeNull();
        const navigationStartedAt = Date.now();
        await page.mouse.move(bounds!.x + bounds!.width - 35, bounds!.y + bounds!.height - 35);
        await page.mouse.down();
        await page.mouse.move(bounds!.x + bounds!.width - 155, bounds!.y + bounds!.height - 95, { steps: 8 });
        await page.mouse.up();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const navigationMs = Date.now() - navigationStartedAt;
        await page.waitForTimeout(500);
        await expectCanvasSaved(page);

        const surfaceImage = await surface.screenshot();
        const { data: surfacePixels, info: surfaceInfo } = await sharp(surfaceImage).raw().toBuffer({ resolveWithObject: true });
        const cornerPixels = [
            [4, 4],
            [surfaceInfo.width - 5, 4],
            [4, surfaceInfo.height - 5],
            [surfaceInfo.width - 5, surfaceInfo.height - 5],
        ].map(([x, y]) => {
            const offset = (y * surfaceInfo.width + x) * surfaceInfo.channels;
            return [surfacePixels[offset], surfacePixels[offset + 1], surfacePixels[offset + 2]];
        });
        expect(
            cornerPixels.some(([red, green, blue]) => red > 240 && green > 240 && blue > 240),
            "Canvas background must not become a white composite layer in dark mode",
        ).toBe(false);

        const firstNode = page.locator('[data-node-id="perf-node-0"]');
        const firstBounds = await firstNode.boundingBox();
        expect(firstBounds).not.toBeNull();
        const saveStartedAt = Date.now();
        const patchRequest = page.waitForRequest((request) => request.method() === "PATCH" && new URL(request.url()).pathname === `/api/canvas/projects/${project.id}`);
        await page.mouse.move(firstBounds!.x + 80, firstBounds!.y + 16);
        await page.mouse.down();
        await page.mouse.move(firstBounds!.x + 125, firstBounds!.y + 41, { steps: 6 });
        await page.mouse.up();
        await patchRequest;
        await expectCanvasSaved(page, 10_000);
        const saveMs = Date.now() - saveStartedAt;

        const metrics = { nodes: nodes.length, connections: connections.length, interactiveMs, navigationMs, saveMs, renderedNodeCount };
        await testInfo.attach("canvas-performance.json", { body: JSON.stringify(metrics, null, 2), contentType: "application/json" });
        expect(interactiveMs).toBeLessThan(20_000);
        expect(navigationMs).toBeLessThan(1_500);
        expect(saveMs).toBeLessThan(10_000);
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas restores all nine node types and opens text editing on a single click", async ({ page, request }) => {
    const project = await createCanvasProject(request, {
        title: `Canvas 节点矩阵 ${randomUUID().slice(0, 8)}`,
        viewport: { x: 90, y: 80, k: 0.75 },
        nodes: [
            node("matrix-image", "image", 40, 80, 240, 180, { content: "/logo.svg", naturalWidth: 240, naturalHeight: 180 }),
            node("matrix-panorama", "panorama", 340, 80, 300, 150, { content: "/logo.svg", naturalWidth: 300, naturalHeight: 150 }),
            node("matrix-text", "text", 700, 80, 260, 180, { content: "单击编辑文本" }),
            node("matrix-config", "config", 1020, 80, 300, 180, { generationMode: "image", model: "" }),
            node("matrix-video", "video", 40, 360, 260, 170, { content: "/logo.svg", mimeType: "video/mp4" }),
            node("matrix-audio", "audio", 340, 360, 260, 150, { content: "/logo.svg", mimeType: "audio/mpeg" }),
            node("matrix-brief", "brief", 700, 340, 320, 210, { agentBrief: { objective: "节点矩阵目标", deliverables: [{ type: "image", title: "主视觉", count: 1 }] } }),
            node("matrix-task", "task", 40, 640, 300, 180, { prompt: "任务恢复内容", agentTaskStatus: "completed", agentTaskAttempts: 1 }),
            node("matrix-brand", "brand-kit", 420, 620, 320, 200, { brandKit: { summary: "品牌方向恢复", keywords: ["电影感"] } }),
        ],
        connections: [],
    });
    const nodeTypes = new Map([
        ["matrix-image", "image"],
        ["matrix-panorama", "panorama"],
        ["matrix-text", "text"],
        ["matrix-config", "config"],
        ["matrix-video", "video"],
        ["matrix-audio", "audio"],
        ["matrix-brief", "brief"],
        ["matrix-task", "task"],
        ["matrix-brand", "brand-kit"],
    ]);
    const expectNodeTheme = async (theme: "light" | "dark") => {
        const colors =
            theme === "light"
                ? { fill: "rgb(238, 246, 251)", panel: "rgb(255, 255, 255)", stroke: "rgb(217, 231, 238)", text: "rgb(30, 41, 59)", subtle: "rgb(248, 250, 252)", subtleText: "rgb(71, 85, 105)" }
                : { fill: "rgb(32, 32, 35)", panel: "rgb(23, 23, 26)", stroke: "rgb(59, 59, 64)", text: "rgb(244, 244, 245)", subtle: "rgb(37, 37, 40)", subtleText: "rgb(195, 196, 200)" }; /* 深色取 src/lib/canvas-theme.ts dark.node（fill #202023 / panel #17171a / stroke #3b3b40 / text #f4f4f5 / subtleSurface #252528 / subtleText #c3c4c8） */

        for (const [id, type] of nodeTypes) {
            const frame = page.locator(`[data-node-id="${id}"] > div`).first();
            const expectedBackground = type === "config" ? colors.panel : colors.fill; /* 媒体节点外框也用节点底色（canvas-node.tsx nodeBackground） */
            await expect(frame, `${type} ${theme} border`).toHaveCSS("border-color", "rgba(0, 0, 0, 0)"); /* 节点外框是玻璃质感（canvas-node.tsx borderColor transparent，自基线 65b62bb 起），不再画描边 */
            await expect(frame, `${type} ${theme} background`).toHaveCSS("background-color", expectedBackground);
            await expect(frame, `${type} ${theme} text`).toHaveCSS("color", colors.text);
        }

        for (const chip of [page.locator('[data-node-id="matrix-brief"]').getByText("主视觉", { exact: true }), page.locator('[data-node-id="matrix-brand"]').getByText("电影感", { exact: true })]) {
            await expect(chip).toHaveCSS("background-color", colors.subtle);
            await expect(chip).toHaveCSS("border-color", colors.stroke);
            await expect(chip).toHaveCSS("color", colors.subtleText);
        }
    };

    try {
        await page.addInitScript(() => localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: "light" }, version: 0 })));
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("[data-canvas-surface]")).toBeVisible({ timeout: 20_000 });
        await expect.poll(async () => readCanvasViewport(request, `/api/canvas/projects/${project.id}`)).toEqual({ x: 90, y: 80, k: 0.75 });
        await expect(page.locator("[data-node-id]")).toHaveCount(9);
        await expect(page.locator('[data-node-id="matrix-brief"]').getByText("创作目标")).toBeVisible();
        await expect(page.locator('[data-node-id="matrix-brief"]').getByText("节点矩阵目标")).toBeVisible();
        await expect(page.locator('[data-node-id="matrix-task"]').getByText("任务恢复内容")).toBeVisible();
        await expect(page.locator('[data-node-id="matrix-brand"]').getByText("灵感与视觉方向")).toBeVisible();
        await expect(page.locator('[data-node-id="matrix-video"] video')).toBeVisible();
        await expect(page.locator('[data-node-id="matrix-audio"] audio')).toBeVisible();
        await expectNodeTheme("light");

        const surface = page.locator("[data-canvas-surface]");
        const imageNode = page.locator('[data-node-id="matrix-image"]');
        const nodeToolbar = page.locator("[data-canvas-hover-toolbar]");
        await imageNode.hover();
        await expect(nodeToolbar).toHaveCount(0);
        await imageNode.click({ position: { x: 48, y: 48 } });
        await expect(nodeToolbar).toBeVisible();
        await surface.click({ position: { x: 20, y: 20 } });
        await expect(nodeToolbar).toHaveCount(0);

        for (const item of [
            { id: "matrix-panorama", x: 340 },
            { id: "matrix-video", x: 40 },
        ]) {
            const movableNode = page.locator(`[data-node-id="${item.id}"]`);
            const bounds = await movableNode.boundingBox();
            expect(bounds).not.toBeNull();
            const start = { x: bounds!.x + bounds!.width * 0.35, y: bounds!.y + bounds!.height * 0.35 };
            await page.mouse.move(start.x, start.y);
            await page.mouse.down();
            await page.mouse.move(start.x + 64, start.y + 36, { steps: 6 });
            await page.mouse.up();
            await expect.poll(async () => (await readCanvasProject(request, `/api/canvas/projects/${project.id}`)).nodes.find((current) => current.id === item.id)?.position.x).toBeGreaterThan(item.x + 50);
        }
        await expectCanvasSaved(page);

        const textNode = page.locator('[data-node-id="matrix-text"]');
        /* 单击只选中（canvas-node.tsx handleNodeClick），双击进入编辑 */
        await textNode.click({ position: { x: 50, y: 80 } });
        await expect(textNode.locator("textarea")).toHaveCount(0);
        await textNode.dblclick({ position: { x: 50, y: 80 } });
        const textEditor = textNode.locator("textarea");
        await expect(textEditor).toBeVisible();
        await expect.poll(() => textEditor.evaluate((element) => document.activeElement === element)).toBe(true);
        await textEditor.fill("单击后立即可编辑");

        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator('[data-node-id="matrix-text"]').getByText("单击后立即可编辑")).toBeVisible();
        await page.getByRole("button", { name: "切换到深色主题" }).click();
        await expect(page.locator("html")).toHaveClass(/dark/);
        await expectNodeTheme("dark");
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

test("canvas Agent attachment remove badge stays compact and theme readable", async ({ page, request }) => {
    const project = await createCanvasProject(request, { title: `Canvas 删除角标 ${randomUUID().slice(0, 8)}`, nodes: [], connections: [] });

    try {
        await page.addInitScript(() => localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: "light" }, version: 0 })));
        await page.goto(`/canvas/${project.id}`, { waitUntil: "domcontentloaded" });
        await openCanvasAgent(page);
        const panel = page.getByRole("complementary", { name: "Canvas Agent 对话面板" });
        await expect(panel).toBeVisible({ timeout: 20_000 });
        await panel.locator('input[type="file"][multiple]').setInputFiles({
            name: "reference.png",
            mimeType: "image/png",
            buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3kgAAAABJRU5ErkJggg==", "base64"),
        });

        const removeButton = panel.getByRole("button", { name: "移除参考素材：reference.png" });
        const badge = removeButton.locator(":scope > span");
        await expect(removeButton).toBeVisible();
        await expect.poll(async () => (await removeButton.boundingBox())?.width).toBe(28);
        await expect.poll(async () => (await removeButton.boundingBox())?.height).toBe(28);
        await expect.poll(async () => (await badge.boundingBox())?.width).toBe(18); /* 280eea4 起移除角标 18px */
        await expect.poll(async () => (await badge.boundingBox())?.height).toBe(18); /* 280eea4 起移除角标 18px */
        const badgeGeometry = await removeButton.evaluate((button) => {
            const badgeElement = button.firstElementChild;
            const preview = button.parentElement;
            if (!badgeElement || !preview) return null;
            const badgeBounds = badgeElement.getBoundingClientRect();
            const previewBounds = preview.getBoundingClientRect();
            return {
                left: badgeBounds.left,
                top: badgeBounds.top,
                right: badgeBounds.right,
                bottom: badgeBounds.bottom,
                previewLeft: previewBounds.left,
                previewTop: previewBounds.top,
                previewRight: previewBounds.right,
                previewBottom: previewBounds.bottom,
            };
        });
        expect(badgeGeometry).not.toBeNull();
        expect(badgeGeometry!.left).toBeGreaterThanOrEqual(badgeGeometry!.previewLeft);
        expect(badgeGeometry!.top).toBeGreaterThanOrEqual(badgeGeometry!.previewTop - 6); /* 280eea4 起角标挂在缩略图右上角（-top-1.5 -right-1.5），允许外探 ≤6px */
        expect(badgeGeometry!.right).toBeLessThanOrEqual(badgeGeometry!.previewRight + 6);
        expect(badgeGeometry!.bottom).toBeLessThanOrEqual(badgeGeometry!.previewBottom);
        await expect(badge).toHaveCSS("background-color", "rgba(255, 255, 255, 0.94)");
        await expect(badge).toHaveCSS("border-color", "rgba(15, 23, 42, 0.16)");
        await expect(badge).toHaveCSS("color", "rgb(71, 85, 105)");
        await expect.poll(() => badge.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderRadius))).toBeGreaterThanOrEqual(10);

        await removeButton.hover();
        await expect(badge).toHaveCSS("background-color", "rgb(255, 241, 242)");
        await expect(badge).toHaveCSS("color", "rgb(220, 38, 38)");
        await panel.getByRole("textbox", { name: "给 Agent 的消息" }).click();
        await page.getByRole("button", { name: "切换到深色主题" }).click();
        await expect(page.locator("html")).toHaveClass(/dark/);
        await expect(badge).toHaveCSS("background-color", "rgba(15, 23, 42, 0.88)");
        await expect(badge).toHaveCSS("border-color", "rgba(255, 255, 255, 0.2)");
        await removeButton.press("ArrowDown");
        await expect.poll(() => removeButton.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
        await expect(badge).toHaveCSS("background-color", "rgb(42, 18, 21)");
        await expect(badge).toHaveCSS("border-color", "rgb(127, 29, 29)");
        await expect(badge).toHaveCSS("color", "rgb(248, 113, 113)");

        for (const width of [390, 430]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 932 });
            await removeButton.scrollIntoViewIfNeeded();
            const bounds = await removeButton.boundingBox();
            expect(bounds).not.toBeNull();
            expect(bounds!.x).toBeGreaterThanOrEqual(0);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
            await expectNoHorizontalOverflow(page, `Canvas 删除角标 ${width}px`);
        }

        await removeButton.click();
        await expect(removeButton).toHaveCount(0);
    } finally {
        await deleteCanvasProject(request, project.id);
    }
});

async function readCanvasNodeCount(request: APIRequestContext, path: string) {
    const response = await request.get(path);
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { data: { project: { nodes: unknown[] } } }).data.project.nodes.length;
}

type CanvasViewportValue = { x: number; y: number; k: number };

/* 视口只存本地：键与 use-canvas-store.ts 的 VIEWPORT_STORAGE_PREFIX 一致 */
async function readLocalCanvasViewport(page: Page, projectId: string): Promise<CanvasViewportValue | null> {
    return page.evaluate((id) => {
        const raw = window.localStorage.getItem(`rainmind:canvas-viewport:${id}`);
        return raw ? (JSON.parse(raw) as { x: number; y: number; k: number }) : null;
    }, projectId);
}

async function waitForLocalCanvasViewportChange(page: Page, projectId: string, previous: CanvasViewportValue) {
    await expect.poll(async () => {
        const current = await readLocalCanvasViewport(page, projectId);
        return Boolean(current) && (current!.x !== previous.x || current!.y !== previous.y || current!.k !== previous.k);
    }).toBe(true);
    /* 等写入去抖（300ms）落定，取最终值 */
    await page.waitForTimeout(800);
    return (await readLocalCanvasViewport(page, projectId))!;
}

async function readWorldTransform(page: Page): Promise<CanvasViewportValue> {
    const style = await page.locator("[data-canvas-world-viewport] > div").getAttribute("style");
    const match = style?.match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/);
    expect(match).not.toBeNull();
    return { x: Number(match![1]), y: Number(match![2]), k: Number(match![3]) };
}

async function readCanvasViewport(request: APIRequestContext, path: string) {
    const response = await request.get(path);
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { data: { project: { viewport: { x: number; y: number; k: number } } } }).data.project.viewport;
}

async function readCanvasChatState(request: APIRequestContext, path: string) {
    const response = await request.get(path);
    expect(response.ok(), await response.text()).toBe(true);
    const sessions = ((await response.json()) as { data: { project: { chatSessions: { messages: unknown[] }[] } } }).data.project.chatSessions;
    return { sessions: sessions.length, messages: sessions.reduce((count, session) => count + session.messages.length, 0) };
}

async function dragConnection(page: Page, sourceNode: Locator, targetNode: Locator) {
    const targetBounds = await targetNode.boundingBox();
    expect(targetBounds).not.toBeNull();
    await dragConnectionToPoint(page, sourceNode, targetBounds!.x + targetBounds!.width / 2, targetBounds!.y + targetBounds!.height / 2);
}

async function dragConnectionToPoint(page: Page, sourceNode: Locator, targetX: number, targetY: number) {
    await sourceNode.hover();
    const handle = sourceNode.locator('[data-canvas-handle="source"]');
    const bounds = await handle.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetX, targetY, { steps: 8 });
    await page.mouse.up();
}

async function dragSelectionBox(page: Page, nodes: Locator) {
    const boxes = await nodes.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect()).map(({ left, top, right, bottom }) => ({ left, top, right, bottom })));
    expect(boxes.length).toBeGreaterThan(0);
    const bounds = boxes.reduce((current, box) => ({ left: Math.min(current.left, box.left), top: Math.min(current.top, box.top), right: Math.max(current.right, box.right), bottom: Math.max(current.bottom, box.bottom) }), {
        left: Infinity,
        top: Infinity,
        right: -Infinity,
        bottom: -Infinity,
    });
    await page.mouse.move(bounds.left - 16, bounds.top - 16);
    await page.mouse.down();
    await page.mouse.move(bounds.right + 16, bounds.bottom + 16, { steps: 10 });
    await page.mouse.up();
}

async function expectSelectedNodeCount(page: Page, count: number) {
    /* 选中描边色随主题变了（不再是 #2f80ff），改读节点无障碍名里的「已选中」（canvasNodeAccessibleLabel） */
    await expect.poll(() => page.locator('[data-node-id][aria-label$="已选中"]').count()).toBe(count);
}
