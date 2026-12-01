/**
 * Agent 面板「上次是开还是关」的记忆（style-review P0-2）。
 *
 * 页面在项目加载完后会在 ≥1024px 屏上自动展开一次 Agent 面板（use-canvas-generation-actions 的 auto-open）。
 * 用户关掉后刷新又展开很烦，所以：
 * - 用户点 X 或点呼吸球关掉 → 记成 closed；用户点呼吸球打开 → 记成 open
 * - 面板挂载时判断这次是谁打开的：首页 Agent 种子带入（有 initialPrompt）一律打开；
 *   刚点过呼吸球算用户打开；其余就是自动展开，偏好为 closed 时立刻收起
 * - 没有记录（首次进入）保持原行为：桌面端自动展开，方便发现 Agent
 *
 * 记忆按用户分 key，同时写一份全局 key 兜底（用户信息还没加载出来时也能读到）。
 */

export type CanvasAgentPanelPreference = "open" | "closed";
export type CanvasAgentPanelMountReason = "seed" | "user" | "auto";
export type CanvasAgentPanelMountDecision = { reason: CanvasAgentPanelMountReason; keepOpen: boolean; remember?: CanvasAgentPanelPreference };

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export const CANVAS_AGENT_PANEL_STORAGE_KEY = "rainmind:canvas-agent-panel";
/** 呼吸球点击到面板挂载之间的最长间隔；自动展开不会有这样一次点击 */
export const CANVAS_AGENT_TOGGLE_INTENT_WINDOW_MS = 1500;
/** 呼吸球按钮（canvas-toolbar.tsx），data-open 表示点击前面板是否已开 */
export const CANVAS_AGENT_ORB_SELECTOR = ".canvas-agent-orb";

export function canvasAgentPanelStorageKey(userId?: string | number | null) {
    return userId === undefined || userId === null || userId === "" ? CANVAS_AGENT_PANEL_STORAGE_KEY : `${CANVAS_AGENT_PANEL_STORAGE_KEY}:${userId}`;
}

function defaultStorage(): PreferenceStorage | null {
    try {
        return typeof window === "undefined" ? null : window.localStorage;
    } catch {
        return null;
    }
}

function parsePreference(value: string | null): CanvasAgentPanelPreference | null {
    return value === "open" || value === "closed" ? value : null;
}

export function readCanvasAgentPanelPreference(userId?: string | number | null, storage: PreferenceStorage | null = defaultStorage()): CanvasAgentPanelPreference | null {
    if (!storage) return null;
    try {
        const own = userId === undefined || userId === null || userId === "" ? null : parsePreference(storage.getItem(canvasAgentPanelStorageKey(userId)));
        return own ?? parsePreference(storage.getItem(CANVAS_AGENT_PANEL_STORAGE_KEY));
    } catch {
        return null;
    }
}

export function writeCanvasAgentPanelPreference(preference: CanvasAgentPanelPreference, userId?: string | number | null, storage: PreferenceStorage | null = defaultStorage()) {
    if (!storage) return;
    try {
        storage.setItem(CANVAS_AGENT_PANEL_STORAGE_KEY, preference);
        if (userId !== undefined && userId !== null && userId !== "") storage.setItem(canvasAgentPanelStorageKey(userId), preference);
    } catch {
        // 隐私模式 / 配额满：不记也不影响使用
    }
}

/* ── 呼吸球点击意图 ─────────────────────────────────────────────── */

type ToggleIntent = { open: boolean; at: number };
let lastToggleIntent: ToggleIntent | null = null;

export function noteCanvasAgentToggleIntent(open: boolean, at = Date.now()) {
    lastToggleIntent = { open, at };
}

/** 读最近一次呼吸球点击（窗口内有效），不清除：同一次点击可能先后被挂载判断和关闭判断读到 */
export function recentCanvasAgentToggleIntent(now = Date.now(), windowMs = CANVAS_AGENT_TOGGLE_INTENT_WINDOW_MS): ToggleIntent | null {
    if (!lastToggleIntent) return null;
    return now - lastToggleIntent.at <= windowMs && now >= lastToggleIntent.at ? lastToggleIntent : null;
}

export function resetCanvasAgentToggleIntent() {
    lastToggleIntent = null;
}

let trackerInstalled = false;

/** 在 document 捕获阶段记录呼吸球点击；幂等，页面模块加载时自动装上 */
export function installCanvasAgentToggleTracker(target: Pick<Document, "addEventListener"> | null = typeof document === "undefined" ? null : document) {
    if (!target || trackerInstalled) return;
    trackerInstalled = true;
    target.addEventListener(
        "click",
        (event) => {
            const element = event.target as Element | null;
            const orb = typeof element?.closest === "function" ? element.closest<HTMLElement>(CANVAS_AGENT_ORB_SELECTOR) : null;
            if (!orb) return;
            // data-open 是点击前的状态：原来关着 → 这次是打开
            noteCanvasAgentToggleIntent(orb.dataset.open !== "true");
        },
        true,
    );
}

/**
 * 面板挂载时决定是否保持打开。
 * - seed：首页带需求进来，必须打开（不改偏好）
 * - user：刚点了呼吸球打开 → 打开并记成 open
 * - auto：自动展开，偏好为 closed 时收起；没有记录时保持打开（首次进入的默认）
 */
export function resolveCanvasAgentPanelMount({ hasInitialPrompt, preference, recentIntent }: { hasInitialPrompt: boolean; preference: CanvasAgentPanelPreference | null; recentIntent: { open: boolean } | null }): CanvasAgentPanelMountDecision {
    if (hasInitialPrompt) return { reason: "seed", keepOpen: true };
    if (recentIntent?.open) return { reason: "user", keepOpen: true, remember: "open" };
    return { reason: "auto", keepOpen: preference !== "closed" };
}

/**
 * 面板开始关闭时是否记成 closed：点 X（explicit）或刚点了呼吸球关闭才算；
 * 拖连线等程序性收起、以及自动展开被偏好收起都不改偏好。
 */
export function shouldRememberCanvasAgentClose({ explicit, recentIntent, suppressed }: { explicit: boolean; recentIntent: { open: boolean } | null; suppressed: boolean }) {
    if (suppressed) return false;
    return explicit || recentIntent?.open === false;
}

installCanvasAgentToggleTracker();
