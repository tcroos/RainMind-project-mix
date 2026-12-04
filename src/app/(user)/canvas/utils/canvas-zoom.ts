/**
 * 画布缩放边界与导航惯例（第 14 条）。
 *
 * 最小缩放原来是 30%：内容稍微铺开一点，「缩放到全部内容（Shift+1）」就被夹在 30%，远处的节点仍在屏幕外。
 * 现在降到 2%（Figma 是 2%）；缩放提交后节点按 LOD 档位渲染（canvas-live-scale.ts），低于 10% 的档位不再细分，
 * 所以低缩放不会额外放大渲染开销。
 */
export const CANVAS_MIN_ZOOM = 0.02;
export const CANVAS_MAX_ZOOM = 5;

export function clampCanvasZoom(k: number) {
    if (!Number.isFinite(k) || k <= 0) return 1;
    return Math.min(CANVAS_MAX_ZOOM, Math.max(CANVAS_MIN_ZOOM, k));
}

/**
 * Ctrl/Cmd + = / -、缩放条 − / + 走的档位（与 Figma 的放大/缩小档位同一思路：低倍时步子小、高倍时步子大）。
 * 原来是 ±10 个百分点，在 2% 附近一步就会跳出好几倍，所以改成按档位走。
 */
export const CANVAS_ZOOM_STEPS = [0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5] as const;

/** 从当前缩放走到下一个档位；当前值不在档位上时，先走到最近的那个方向上的档位 */
export function stepCanvasZoom(k: number, direction: 1 | -1) {
    const current = clampCanvasZoom(k);
    const epsilon = 1e-3;
    if (direction > 0) return CANVAS_ZOOM_STEPS.find((step) => step > current * (1 + epsilon)) ?? CANVAS_MAX_ZOOM;
    for (let index = CANVAS_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
        if (CANVAS_ZOOM_STEPS[index] < current * (1 - epsilon)) return CANVAS_ZOOM_STEPS[index];
    }
    return CANVAS_MIN_ZOOM;
}

/**
 * 缩放滑杆用对数刻度：2%–500% 是 250 倍的范围，线性滑杆在 100% 以下几乎没有行程。
 * 滑杆值 0–1000 ↔ 缩放 CANVAS_MIN_ZOOM–CANVAS_MAX_ZOOM。
 */
export const CANVAS_ZOOM_SLIDER_MAX = 1000;
const LOG_MIN = Math.log(CANVAS_MIN_ZOOM);
const LOG_RANGE = Math.log(CANVAS_MAX_ZOOM) - LOG_MIN;

export function canvasZoomToSlider(k: number) {
    return Math.round(((Math.log(clampCanvasZoom(k)) - LOG_MIN) / LOG_RANGE) * CANVAS_ZOOM_SLIDER_MAX);
}

export function canvasSliderToZoom(value: number) {
    const ratio = Math.min(1, Math.max(0, value / CANVAS_ZOOM_SLIDER_MAX));
    const k = Math.exp(LOG_MIN + ratio * LOG_RANGE);
    /* 落在 100% 附近时吸附到 100%，方便用滑杆回到原尺寸 */
    if (Math.abs(k - 1) < 0.03) return 1;
    return clampCanvasZoom(Number(k.toFixed(k < 0.1 ? 3 : 2)));
}

/* ───────────────────────── 滚轮 / 触控板 ───────────────────────── */

export type CanvasWheelInput = {
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    /** 非标准属性：Chrome/Safari 的鼠标滚轮是 ±120 的倍数，Mac 触控板等于 -3 × deltaY */
    wheelDeltaY?: number;
};

export type CanvasWheelDevice = "mouse" | "trackpad";

export type CanvasWheelIntent =
    | { kind: "zoom"; factor: number; device: CanvasWheelDevice }
    | { kind: "pan"; dx: number; dy: number; device: CanvasWheelDevice };

/** 同一次手势内两个 wheel 事件的最大间隔；间隔内沿用上一次的设备判定，避免一次手势里平移/缩放来回跳 */
export const CANVAS_WHEEL_GESTURE_GAP_MS = 160;

const LINE_HEIGHT_PX = 16;
const PAGE_HEIGHT_PX = 800;

function pixelDelta(delta: number, deltaMode: number) {
    if (deltaMode === 1) return delta * LINE_HEIGHT_PX;
    if (deltaMode === 2) return delta * PAGE_HEIGHT_PX;
    return delta;
}

/**
 * 判断一次 wheel 是鼠标滚轮还是触控板（浏览器没有直接的字段，只能按特征猜）：
 * - deltaMode 为行/页：一定是鼠标滚轮（Firefox）；
 * - 有横向分量：触控板双指或横向滚轮，二者都应平移；
 * - wheelDeltaY === -3 × deltaY：Chrome/Safari 在 Mac 触控板上的特征；
 * - wheelDeltaY 是 120 的倍数：Chrome 鼠标滚轮的特征；
 * - 其余按幅度：一格鼠标滚轮 ≥ 50px（Windows 100、Linux 53），触控板单个事件通常只有几像素，并且常是小数。
 */
export function detectCanvasWheelDevice(input: CanvasWheelInput, previous: CanvasWheelDevice | null): CanvasWheelDevice {
    if (input.deltaMode !== 0) return "mouse";
    if (input.deltaX !== 0 && !input.shiftKey) return "trackpad";
    const wheelDeltaY = input.wheelDeltaY;
    if (typeof wheelDeltaY === "number" && wheelDeltaY !== 0 && input.deltaY !== 0) {
        if (Math.abs(wheelDeltaY + 3 * input.deltaY) < 1) return "trackpad";
        if (Math.abs(wheelDeltaY) % 120 === 0) return "mouse";
    }
    if (previous) return previous;
    const magnitude = Math.abs(input.deltaY);
    if (magnitude >= 50) return "mouse";
    return "trackpad";
}

/** 鼠标滚轮一格（100px）缩放 1.12 倍左右；以前是 1.055，滚三格才 +17%，比 Figma 慢一半 */
const MOUSE_WHEEL_ZOOM_BASE = 1.12;
/** 捏合：Chrome 把捏合合成为 ctrlKey 的 wheel，deltaY ≈ -100 × ln(缩放比例)，所以按 e^(-deltaY/100) 还原手指的缩放比例 */
const PINCH_ZOOM_DIVISOR = 100;
/** 单个事件最多按这么多像素计，防止某些驱动一次报几百像素造成跳变 */
const MAX_WHEEL_DELTA = 120;

/**
 * Figma 惯例：
 * - 鼠标滚轮：缩放（本产品一直如此，用户已习惯；以鼠标为锚点）；Shift+滚轮：横向平移；
 * - 触控板双指（任意方向）/ 横向滚轮：平移；
 * - 捏合（浏览器合成为 ctrlKey wheel）、Ctrl/⌘+滚轮：缩放，捏合按手指实际比例缩放。
 */
export function resolveCanvasWheelIntent(input: CanvasWheelInput, previous: CanvasWheelDevice | null = null): CanvasWheelIntent {
    const device = detectCanvasWheelDevice(input, previous);
    const deltaX = Math.max(-MAX_WHEEL_DELTA, Math.min(MAX_WHEEL_DELTA, pixelDelta(input.deltaX, input.deltaMode)));
    const deltaY = Math.max(-MAX_WHEEL_DELTA, Math.min(MAX_WHEEL_DELTA, pixelDelta(input.deltaY, input.deltaMode)));
    if (input.ctrlKey || input.metaKey) {
        const factor = device === "trackpad" ? Math.exp(-deltaY / PINCH_ZOOM_DIVISOR) : Math.pow(MOUSE_WHEEL_ZOOM_BASE, -deltaY / 100);
        return { kind: "zoom", factor, device };
    }
    if (device === "trackpad") return { kind: "pan", dx: -deltaX, dy: -deltaY, device };
    if (input.shiftKey) {
        /* Shift+滚轮：横向平移。部分系统已经把 Shift+滚轮换成了 deltaX，两种都认 */
        const horizontal = deltaX !== 0 ? deltaX : deltaY;
        return { kind: "pan", dx: -horizontal, dy: 0, device };
    }
    if (deltaX !== 0 && deltaY === 0) return { kind: "pan", dx: -deltaX, dy: 0, device };
    return { kind: "zoom", factor: Math.pow(MOUSE_WHEEL_ZOOM_BASE, -deltaY / 100), device };
}

/* ───────────────────────── 键盘 ───────────────────────── */

type ZoomShortcutEvent = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey">;

/**
 * Ctrl/Cmd + = / + / - / 0（含小键盘）。按 code 和 key 都认：不同键盘布局下 = 和 + 在同一个键上，
 * Shift 与否都算放大。返回 null 表示不是缩放快捷键。
 */
export function canvasZoomShortcut(event: ZoomShortcutEvent): "in" | "out" | "reset" | null {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
    if (event.code === "Equal" || event.code === "NumpadAdd" || event.key === "=" || event.key === "+") return "in";
    if (event.code === "Minus" || event.code === "NumpadSubtract" || event.key === "-" || event.key === "_") return "out";
    if (event.code === "Digit0" || event.code === "Numpad0" || event.key === "0") return "reset";
    return null;
}
