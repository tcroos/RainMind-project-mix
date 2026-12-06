import { expect, type APIRequestContext, type Page } from "@playwright/test";

export function node(id: string, type: string, x: number, y: number, width: number, height: number, metadata: Record<string, unknown>) {
    return { id, type, title: id, position: { x, y }, width, height, metadata };
}

export async function createCanvasProject(request: APIRequestContext, project: Record<string, unknown>) {
    const response = await request.post("/api/canvas/projects", { data: { title: project.title, project } });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { data: { project: { id: string } } }).data.project;
}

export async function deleteCanvasProject(request: APIRequestContext, id: string) {
    const response = await request.delete("/api/canvas/projects", { data: { ids: [id] } });
    expect(response.ok(), await response.text()).toBe(true);
}

export async function readCanvasProject(request: APIRequestContext, path: string) {
    const response = await request.get(path);
    expect(response.ok(), await response.text()).toBe(true);
    return (
        (await response.json()) as {
            data: {
                project: {
                    nodes: Array<{
                        id: string;
                        type: string;
                        position: { x: number; y: number };
                        width: number;
                        height: number;
                        metadata?: {
                            videoReferenceMode?: string;
                            videoFirstFrame?: { nodeId?: string };
                            videoLastFrame?: { nodeId?: string };
                            videoReferences?: Array<{ role: string }>;
                            [key: string]: unknown;
                        };
                    }>;
                    chatSessions: Array<{ id: string; title?: string; messages?: unknown[] }>;
                };
            };
        }
    ).data.project;
}

export async function expectCanvasSaved(page: Page, timeout = 5_000) {
    await expect(page.locator(".canvas-topbar")).toHaveAttribute("data-save-status", "saved", { timeout });
}

export async function expectNoHorizontalOverflow(page: Page, label: string) {
    const widths = await page.evaluate(() => ({ clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
    expect(widths.scrollWidth, `${label} document overflow`).toBeLessThanOrEqual(widths.clientWidth + 1);
}

/**
 * Agent 面板自 #24 起不再在桌面端自动展开，默认收成右下角呼吸球；需要面板的用例先显式打开。
 * 已经打开（例如首页种子带入）时直接返回面板。
 */
export async function openCanvasAgent(page: Page) {
    const panel = page.getByLabel("Canvas Agent 对话面板");
    if (await panel.isVisible().catch(() => false)) return panel;
    // 呼吸球有常驻的呼吸动画，Playwright 判定为「不稳定」会一直重试；等它可见后强制点击。
    const orb = page.getByRole("button", { name: "打开 Agent 对话", exact: true });
    await expect(orb).toBeVisible({ timeout: 20_000 });
    // 页面刚水合时第一次点击可能被吞掉：没展开就再点一次（只在仍是「打开」状态时点，避免把面板关掉）
    for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await panel.isVisible().catch(() => false)) break;
        if ((await orb.getAttribute("aria-expanded").catch(() => null)) !== "true") await orb.click({ force: true });
        await panel.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    }
    await expect(panel).toBeVisible({ timeout: 20_000 });
    return panel;
}

export async function closeCanvasAgentIfOpen(page: Page) {
    const close = page.getByRole("button", { name: "关闭 Agent 对话面板" });
    if (!(await close.isVisible().catch(() => false))) return;
    await close.click();
    await expect(close).toBeHidden();
}
