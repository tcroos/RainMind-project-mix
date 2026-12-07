import { describe, expect, it } from "vitest";

import { canvasAgentRiskPolicy, canvasAgentRiskPolicyLabel, canvasAgentRunRiskPolicy, updateCanvasAgentRiskPolicy } from "./canvas-agent-risk-policy";

describe("对话级「自动执行」", () => {
    it("默认关闭、阈值 50 点；关闭时不随请求发送", () => {
        expect(canvasAgentRiskPolicy(undefined)).toEqual({ autoExecuteCostly: false, maxAutoPoints: 50 });
        expect(canvasAgentRunRiskPolicy(undefined)).toBeUndefined();
        expect(canvasAgentRunRiskPolicy({ autoExecuteCostly: false, maxAutoPoints: 100 })).toBeUndefined();
        expect(canvasAgentRunRiskPolicy({ autoExecuteCostly: true, maxAutoPoints: 100 })).toEqual({ autoExecuteCostly: true, maxAutoPoints: 100 });
    });

    it("更新：开关与阈值分别改，阈值取整并限制在 0–2000", () => {
        const on = updateCanvasAgentRiskPolicy(undefined, { autoExecuteCostly: true });
        expect(on).toEqual({ autoExecuteCostly: true, maxAutoPoints: 50 });
        expect(updateCanvasAgentRiskPolicy(on, { maxAutoPoints: 99.6 })).toEqual({ autoExecuteCostly: true, maxAutoPoints: 100 });
        expect(updateCanvasAgentRiskPolicy(on, { maxAutoPoints: 99999 }).maxAutoPoints).toBe(2000);
        expect(updateCanvasAgentRiskPolicy(on, { maxAutoPoints: Number.NaN }).maxAutoPoints).toBe(50);
    });

    it("按钮文案：关闭只显示图标，打开显示阈值", () => {
        expect(canvasAgentRiskPolicyLabel(undefined)).toBe("");
        expect(canvasAgentRiskPolicyLabel({ autoExecuteCostly: true, maxAutoPoints: 100 })).toBe("≤100");
    });
});
