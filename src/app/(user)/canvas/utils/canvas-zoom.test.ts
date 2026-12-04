import { describe, expect, it } from "vitest";

import {
    CANVAS_MAX_ZOOM,
    CANVAS_MIN_ZOOM,
    CANVAS_ZOOM_SLIDER_MAX,
    canvasSliderToZoom,
    canvasZoomShortcut,
    canvasZoomToSlider,
    clampCanvasZoom,
    detectCanvasWheelDevice,
    resolveCanvasWheelIntent,
    stepCanvasZoom,
    type CanvasWheelInput,
} from "./canvas-zoom";

const wheel = (input: Partial<CanvasWheelInput>): CanvasWheelInput => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...input });

describe("canvas zoom limits", () => {
    it("clamps the canvas zoom at 30% minimum", () => {
        expect(CANVAS_MIN_ZOOM).toBe(0.3);
        expect(CANVAS_MAX_ZOOM).toBe(5);
        expect(clampCanvasZoom(0.001)).toBe(0.3);
        expect(clampCanvasZoom(0.2)).toBe(0.3);
        expect(clampCanvasZoom(9)).toBe(5);
        expect(clampCanvasZoom(Number.NaN)).toBe(1);
    });
});

describe("stepCanvasZoom (Ctrl/Cmd + = / -, zoom bar − / +)", () => {
    it("walks the step ladder from 100%", () => {
        expect(stepCanvasZoom(1, 1)).toBe(1.25);
        expect(stepCanvasZoom(1, -1)).toBe(0.75);
    });
    it("snaps an off-ladder zoom to the next step in that direction", () => {
        expect(stepCanvasZoom(0.6, 1)).toBe(0.67);
        expect(stepCanvasZoom(0.6, -1)).toBe(0.5);
    });
    it("stops at the bounds instead of jumping past them", () => {
        expect(stepCanvasZoom(0.33, -1)).toBe(0.3);
        expect(stepCanvasZoom(0.3, -1)).toBe(0.3);
        expect(stepCanvasZoom(5, 1)).toBe(5);
    });
    it("reaches the minimum from 100% in a bounded number of presses", () => {
        let k = 1;
        let presses = 0;
        while (k > CANVAS_MIN_ZOOM && presses < 30) {
            k = stepCanvasZoom(k, -1);
            presses += 1;
        }
        expect(k).toBe(CANVAS_MIN_ZOOM);
        expect(presses).toBeLessThanOrEqual(13);
    });
});

describe("zoom slider (log scale)", () => {
    it("maps the ends and round-trips", () => {
        expect(canvasZoomToSlider(CANVAS_MIN_ZOOM)).toBe(0);
        expect(canvasZoomToSlider(CANVAS_MAX_ZOOM)).toBe(CANVAS_ZOOM_SLIDER_MAX);
        expect(canvasSliderToZoom(0)).toBe(CANVAS_MIN_ZOOM);
        expect(canvasSliderToZoom(CANVAS_ZOOM_SLIDER_MAX)).toBe(CANVAS_MAX_ZOOM);
        expect(canvasSliderToZoom(canvasZoomToSlider(0.5))).toBeCloseTo(0.5, 2);
    });
    it("gives the range below 100% a meaningful share of the travel and snaps to 100%", () => {
        expect(canvasZoomToSlider(1)).toBeGreaterThan(CANVAS_ZOOM_SLIDER_MAX / 3);
        expect(canvasSliderToZoom(canvasZoomToSlider(1) + 2)).toBe(1);
    });
});

describe("wheel device detection", () => {
    it("treats line/page deltas and 120-multiple wheelDelta as a mouse wheel", () => {
        expect(detectCanvasWheelDevice(wheel({ deltaY: 3, deltaMode: 1 }), null)).toBe("mouse");
        expect(detectCanvasWheelDevice(wheel({ deltaY: -100, wheelDeltaY: 120 }), "trackpad")).toBe("mouse");
        expect(detectCanvasWheelDevice(wheel({ deltaY: 100 }), null)).toBe("mouse");
        expect(detectCanvasWheelDevice(wheel({ deltaY: 53 }), null)).toBe("mouse");
    });
    it("treats horizontal deltas, the Mac -3x signature and small deltas as a trackpad", () => {
        expect(detectCanvasWheelDevice(wheel({ deltaX: 12 }), null)).toBe("trackpad");
        expect(detectCanvasWheelDevice(wheel({ deltaY: 4, wheelDeltaY: -12 }), null)).toBe("trackpad");
        expect(detectCanvasWheelDevice(wheel({ deltaY: 7.5 }), null)).toBe("trackpad");
    });
    it("keeps the previous verdict inside one gesture (momentum scrolls can be large)", () => {
        expect(detectCanvasWheelDevice(wheel({ deltaY: 80 }), "trackpad")).toBe("trackpad");
    });
});

describe("resolveCanvasWheelIntent (Figma conventions)", () => {
    it("mouse wheel zooms, ~12% per notch, anchored by the caller", () => {
        const intent = resolveCanvasWheelIntent(wheel({ deltaY: -100 }));
        expect(intent.kind).toBe("zoom");
        if (intent.kind === "zoom") expect(intent.factor).toBeCloseTo(1.12, 3);
    });
    it("two-finger trackpad scroll pans in both axes", () => {
        expect(resolveCanvasWheelIntent(wheel({ deltaY: 7.5 }))).toEqual({ kind: "pan", dx: -0, dy: -7.5, device: "trackpad" });
        expect(resolveCanvasWheelIntent(wheel({ deltaX: 12, deltaY: 3 }))).toEqual({ kind: "pan", dx: -12, dy: -3, device: "trackpad" });
    });
    it("Shift+mouse wheel pans horizontally", () => {
        expect(resolveCanvasWheelIntent(wheel({ deltaY: 100, shiftKey: true }))).toEqual({ kind: "pan", dx: -100, dy: 0, device: "mouse" });
    });
    it("pinch (ctrlKey + small deltas) follows the finger ratio: 20 × -3 ≈ 1.82×", () => {
        let factor = 1;
        let device = null as ReturnType<typeof detectCanvasWheelDevice> | null;
        for (let index = 0; index < 20; index += 1) {
            const intent = resolveCanvasWheelIntent(wheel({ deltaY: -3, ctrlKey: true }), device);
            expect(intent.kind).toBe("zoom");
            if (intent.kind === "zoom") factor *= intent.factor;
            device = intent.device;
        }
        expect(factor).toBeCloseTo(Math.exp(0.6), 3);
    });
    it("Ctrl/Cmd + mouse wheel zooms like a plain notch, and huge deltas are clamped", () => {
        const notch = resolveCanvasWheelIntent(wheel({ deltaY: -100, ctrlKey: true, wheelDeltaY: 120 }));
        expect(notch.kind === "zoom" && notch.factor).toBeCloseTo(1.12, 3);
        const huge = resolveCanvasWheelIntent(wheel({ deltaY: -2000, metaKey: true }));
        expect(huge.kind === "zoom" && huge.factor).toBeLessThan(1.2);
    });
});

describe("canvasZoomShortcut", () => {
    const key = (input: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, ...input });
    it("recognizes Ctrl/Cmd with = + - 0 on main and numeric keypads", () => {
        expect(canvasZoomShortcut(key({ ctrlKey: true, key: "=", code: "Equal" }))).toBe("in");
        expect(canvasZoomShortcut(key({ metaKey: true, key: "+", code: "Equal" }))).toBe("in");
        expect(canvasZoomShortcut(key({ ctrlKey: true, key: "+", code: "NumpadAdd" }))).toBe("in");
        expect(canvasZoomShortcut(key({ ctrlKey: true, key: "-", code: "Minus" }))).toBe("out");
        expect(canvasZoomShortcut(key({ ctrlKey: true, key: "-", code: "NumpadSubtract" }))).toBe("out");
        expect(canvasZoomShortcut(key({ ctrlKey: true, key: "0", code: "Digit0" }))).toBe("reset");
    });
    it("ignores the keys without a modifier, and with Alt", () => {
        expect(canvasZoomShortcut(key({ key: "=", code: "Equal" }))).toBeNull();
        expect(canvasZoomShortcut(key({ ctrlKey: true, altKey: true, key: "=", code: "Equal" }))).toBeNull();
        expect(canvasZoomShortcut(key({ ctrlKey: true, key: "a", code: "KeyA" }))).toBeNull();
    });
});
