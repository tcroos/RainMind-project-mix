import { describe, expect, it } from "vitest";

import { addStoryboardShot, clampShotSeconds, removeStoryboardShot, STORYBOARD_MAX_SHOTS, storyboardTotals, updateStoryboardShot } from "./canvas-agent-storyboard-editor";

const shots = [
    { title: "开场", content: "清晨街角", shotSize: "全景", seconds: 4 },
    { title: "相遇", content: "猫追蝴蝶", seconds: 5 },
];

describe("分镜编辑", () => {
    it("合计时长与预计积分随编辑实时变化；任何一镜估不出价时积分为 undefined", () => {
        expect(storyboardTotals(shots)).toEqual({ seconds: 9, points: undefined });
        expect(storyboardTotals(shots, (seconds) => seconds * 2)).toEqual({ seconds: 9, points: 18 });
        expect(storyboardTotals(updateStoryboardShot(shots, 0, { seconds: 8 }), (seconds) => seconds * 2)).toEqual({ seconds: 13, points: 26 });
        expect(storyboardTotals(shots, (seconds) => (seconds > 4 ? undefined : 1)).points).toBeUndefined();
    });
    it("时长夹在 1–15 秒并取整", () => {
        expect(clampShotSeconds(0)).toBe(1);
        expect(clampShotSeconds(99)).toBe(15);
        expect(clampShotSeconds(4.4)).toBe(4);
        expect(updateStoryboardShot(shots, 1, { seconds: 40 })[1]!.seconds).toBe(15);
    });
    it("删除镜头（至少保留一镜）、在指定镜后插入并沿用景别与时长、不超过上限", () => {
        expect(removeStoryboardShot(shots, 0)).toEqual([shots[1]]);
        expect(removeStoryboardShot([shots[0]!], 0)).toEqual([shots[0]]);
        const added = addStoryboardShot(shots, 0);
        expect(added).toHaveLength(3);
        expect(added[1]).toEqual({ title: "新镜头", content: "", seconds: 4, shotSize: "全景" });
        const full = Array.from({ length: STORYBOARD_MAX_SHOTS }, () => shots[1]!);
        expect(addStoryboardShot(full)).toHaveLength(STORYBOARD_MAX_SHOTS);
    });
});
