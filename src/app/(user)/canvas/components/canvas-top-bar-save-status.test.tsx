import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    useParams: () => ({ id: "canvas-save-status" }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/layout/user-status-actions", () => ({ UserStatusActions: () => null }));

import type { CanvasProjectSaveState } from "../stores/use-canvas-store";
import { CanvasTopBar, SAVE_STATUS_SLOT_CLASS, buildConflictMenuItems, saveErrorTooltip, savingStatusLabel } from "./canvas-top-bar";

function render(saveState?: CanvasProjectSaveState) {
    return renderToStaticMarkup(
        <CanvasTopBar
            title="保存状态"
            titleDraft="保存状态"
            isTitleEditing={false}
            onTitleDraftChange={vi.fn()}
            onStartTitleEditing={vi.fn()}
            onFinishTitleEditing={vi.fn()}
            onCancelTitleEditing={vi.fn()}
            saveState={saveState}
            canUndo={false}
            canRedo={false}
            onWorkbench={vi.fn()}
            onDeleteProject={vi.fn()}
            onImportImage={vi.fn()}
            onUndo={vi.fn()}
            onRedo={vi.fn()}
            assetsOpen={false}
            onToggleAssets={vi.fn()}
        />,
    );
}

describe("Canvas top bar save status", () => {
    it("shows a quiet saved state by default", () => {
        const markup = render();
        expect(markup).toContain('data-save-status="saved"');
        expect(markup).toContain("已保存");
        expect(markup).not.toContain("重试");
    });

    it("shows saving progress", () => {
        expect(render({ status: "saving" })).toContain("保存中…");
    });

    it("首次保存里的网络抖动静默重试仍显示「保存中…」，不再出现「重新保存中」", () => {
        const markup = render({ status: "saving", message: "网络波动，正在重新保存" });
        expect(markup).toContain("保存中…");
        expect(markup).not.toContain("重新保存中");
        expect(markup).toContain('title="网络波动，正在重新保存"');
    });

    it("只有失败后的重试才显示「重试中…」；冲突处理各有文案", () => {
        expect(savingStatusLabel({ status: "saving", phase: "retry" })).toBe("重试中…");
        expect(savingStatusLabel({ status: "saving", phase: "retry", message: "网络波动，正在重新保存" })).toBe("重试中…");
        expect(savingStatusLabel({ status: "saving", phase: "reload" })).toBe("载入中…");
        expect(savingStatusLabel({ status: "saving", phase: "overwrite" })).toBe("覆盖中…");
        expect(savingStatusLabel(undefined)).toBe("保存中…");
    });

    it("已保存用 muted 色（浅色 #64748b，对比度 ≥ 4.5:1），不再用 faint #94a3b8", () => {
        const markup = render();
        expect(markup).toContain("color:#64748b");
        expect(markup).not.toContain("color:#94a3b8");
    });

    it("状态标签放在固定宽度的槽位里，四种状态宽度一致，不再推动「资产」按钮", () => {
        const slot = `class="${SAVE_STATUS_SLOT_CLASS}"`;
        for (const state of [undefined, { status: "saving" }, { status: "error", message: "x" }, { status: "conflict", message: "y" }] as (CanvasProjectSaveState | undefined)[]) {
            expect(render(state)).toContain(slot);
        }
        expect(SAVE_STATUS_SLOT_CLASS).toMatch(/\bw-8\b/);
        expect(SAVE_STATUS_SLOT_CLASS).toMatch(/sm:w-auto/);
        expect(SAVE_STATUS_SLOT_CLASS).toMatch(/sm:min-w-\[64px\]/);
        expect(SAVE_STATUS_SLOT_CLASS).toContain("shrink-0");
    });

    it("顶栏标题可截断：左组 flex-1 min-w-0，右组 shrink-0，标题按钮 min-w-0 truncate", () => {
        const markup = render();
        expect(markup).toMatch(/canvas-topbar-left[^"]*min-w-0 flex-1/);
        expect(markup).toMatch(/canvas-topbar-actions[^"]*shrink-0/);
        expect(markup).toMatch(/canvas-topbar-title-button[^"]*min-w-0[^"]*truncate/);
    });

    it("shows a visible failure with a retry button", () => {
        const markup = render({ status: "error", message: "网络异常，画布保存失败", nextRetryAt: Date.now() + 5_000 });
        expect(markup).toContain('data-save-status="error"');
        expect(markup).toContain("保存失败");
        expect(markup).toContain('aria-label="重试保存"');
        expect(markup).toContain('role="alert"');
    });

    it("重试按钮点击区 24px 高、窄屏只剩图标；浅色错误字用 #b91c1c（≥ 4.5:1）", () => {
        const markup = render({ status: "error", message: "网络异常，画布保存失败" });
        expect(markup).toMatch(/class="canvas-save-retry[^"]*\bh-6\b[^"]*\bmin-w-6\b/);
        expect(markup).toContain("color:#b91c1c");
        expect(markup).not.toContain("color:#dc2626");
        expect(markup).toContain('<span class="hidden sm:inline">重试</span>');
    });

    it("失败 tooltip 只说一遍", () => {
        const offline = saveErrorTooltip({ status: "error", message: "网络已断开，恢复连接后会自动保存", offline: true }, 0);
        expect(offline).toBe("网络已断开，恢复连接后会自动保存");
        expect(saveErrorTooltip({ status: "error", message: "网络已断开", offline: true }, 0)).toBe("网络已断开，恢复联网后会自动重试");
        expect(saveErrorTooltip({ status: "error", message: "网络异常，画布保存失败", nextRetryAt: 1 }, 5)).toBe("网络异常，画布保存失败，5 秒后自动重试");
        expect(saveErrorTooltip({ status: "error" }, 0)).toBe("画布保存失败，可点击重试");
    });

    it("shows a conflict with an explicit resolution entry", () => {
        const markup = render({ status: "conflict", message: "画布项目已在其他页面更新" });
        expect(markup).toContain("版本冲突");
        expect(markup).toContain("处理");
        expect(markup).toContain('aria-label="处理版本冲突"');
        expect(markup).toContain('aria-haspopup="menu"');
        /* 播报交给隐藏的 alert，按钮保留按钮语义 */
        expect(markup).toMatch(/<span class="sr-only" role="alert">版本冲突，本页改动尚未保存<\/span>/);
        expect(markup).not.toMatch(/<button[^>]*role="alert"/);
    });

    it("冲突菜单：另存为副本第一、覆盖第二、载入最新版本最后且为危险色", () => {
        const items = buildConflictMenuItems({ onSaveCopy: vi.fn(), onOverwrite: vi.fn(), onReload: vi.fn() }) as { key?: string; type?: string; danger?: boolean; label?: string }[];
        expect(items.map((item) => item.key ?? item.type)).toEqual(["copy", "overwrite", "divider", "reload"]);
        expect(items[3]).toMatchObject({ danger: true, label: "载入最新版本（会丢弃本页改动）" });
        expect(items[0].danger).toBeFalsy();
    });
});
