import { afterEach, describe, expect, it } from "vitest";

import {
    CANVAS_AGENT_PANEL_STORAGE_KEY,
    installCanvasAgentToggleTracker,
    noteCanvasAgentToggleIntent,
    readCanvasAgentPanelPreference,
    recentCanvasAgentToggleIntent,
    resetCanvasAgentToggleIntent,
    resolveCanvasAgentPanelMount,
    shouldRememberCanvasAgentClose,
    writeCanvasAgentPanelPreference,
} from "./canvas-agent-panel-preference";

function memoryStorage() {
    const map = new Map<string, string>();
    return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), map };
}

afterEach(() => resetCanvasAgentToggleIntent());

describe("Canvas Agent panel open/closed memory", () => {
    it("stores per user and falls back to the global key", () => {
        const storage = memoryStorage();
        expect(readCanvasAgentPanelPreference("u1", storage)).toBeNull();
        writeCanvasAgentPanelPreference("closed", "u1", storage);
        expect(storage.map.get(`${CANVAS_AGENT_PANEL_STORAGE_KEY}:u1`)).toBe("closed");
        expect(readCanvasAgentPanelPreference("u1", storage)).toBe("closed");
        expect(readCanvasAgentPanelPreference(undefined, storage)).toBe("closed");
        writeCanvasAgentPanelPreference("open", "u2", storage);
        expect(readCanvasAgentPanelPreference("u1", storage)).toBe("closed");
        expect(readCanvasAgentPanelPreference("u2", storage)).toBe("open");
    });

    it("ignores garbage and missing storage", () => {
        const storage = memoryStorage();
        storage.map.set(CANVAS_AGENT_PANEL_STORAGE_KEY, "maybe");
        expect(readCanvasAgentPanelPreference(undefined, storage)).toBeNull();
        expect(readCanvasAgentPanelPreference("u1", null)).toBeNull();
        expect(() => writeCanvasAgentPanelPreference("open", "u1", null)).not.toThrow();
    });

    it("keeps the first-visit auto open, but stays closed after the user closed it", () => {
        expect(resolveCanvasAgentPanelMount({ hasInitialPrompt: false, preference: null, recentIntent: null })).toEqual({ reason: "auto", keepOpen: true });
        expect(resolveCanvasAgentPanelMount({ hasInitialPrompt: false, preference: "open", recentIntent: null }).keepOpen).toBe(true);
        expect(resolveCanvasAgentPanelMount({ hasInitialPrompt: false, preference: "closed", recentIntent: null })).toEqual({ reason: "auto", keepOpen: false });
    });

    it("always opens for the home-page Agent seed and for an orb click", () => {
        expect(resolveCanvasAgentPanelMount({ hasInitialPrompt: true, preference: "closed", recentIntent: null })).toEqual({ reason: "seed", keepOpen: true });
        expect(resolveCanvasAgentPanelMount({ hasInitialPrompt: false, preference: "closed", recentIntent: { open: true } })).toEqual({ reason: "user", keepOpen: true, remember: "open" });
    });

    it("only remembers explicit closes", () => {
        expect(shouldRememberCanvasAgentClose({ explicit: true, recentIntent: null, suppressed: false })).toBe(true);
        expect(shouldRememberCanvasAgentClose({ explicit: false, recentIntent: { open: false }, suppressed: false })).toBe(true);
        // 拖连线时程序性收起
        expect(shouldRememberCanvasAgentClose({ explicit: false, recentIntent: null, suppressed: false })).toBe(false);
        // 自动展开被偏好收起
        expect(shouldRememberCanvasAgentClose({ explicit: false, recentIntent: null, suppressed: true })).toBe(false);
    });

    it("expires orb intents after the window", () => {
        noteCanvasAgentToggleIntent(true, 1_000);
        expect(recentCanvasAgentToggleIntent(1_500)).toEqual({ open: true, at: 1_000 });
        expect(recentCanvasAgentToggleIntent(3_000)).toBeNull();
    });

    it("records orb clicks from data-open (the state before the click)", () => {
        let listener: ((event: Event) => void) | undefined;
        installCanvasAgentToggleTracker({ addEventListener: ((_type: string, handler: (event: Event) => void) => (listener = handler)) as Document["addEventListener"] });
        // 模块加载时在 node 环境没有 document，这里第一次真正安装
        expect(listener).toBeDefined();
        const orb = { dataset: { open: "false" } };
        listener!({ target: { closest: () => orb } } as unknown as Event);
        expect(recentCanvasAgentToggleIntent()?.open).toBe(true);
        orb.dataset.open = "true";
        listener!({ target: { closest: () => orb } } as unknown as Event);
        expect(recentCanvasAgentToggleIntent()?.open).toBe(false);
        resetCanvasAgentToggleIntent();
        listener!({ target: { closest: () => null } } as unknown as Event);
        expect(recentCanvasAgentToggleIntent()).toBeNull();
    });
});
