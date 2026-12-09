import { describe, expect, it } from "vitest";

import { normalizeVideoRequotePatch } from "./agent-run-video-requote";

describe("视频确认卡改参数的请求体校验", () => {
    it("接受模型 / 时长 / 画幅 / 清晰度，至少一项", () => {
        expect(normalizeVideoRequotePatch({ taskId: "t1", model: " video-pro ", seconds: "8", ratio: "9:16", quality: "1080p" })).toEqual({ ok: true, taskId: "t1", values: { model: "video-pro", seconds: 8, ratio: "9:16", quality: "1080p" } });
        expect(normalizeVideoRequotePatch({ taskId: "t1", ratio: "1280x720" })).toMatchObject({ ok: true, values: { ratio: "1280x720" } });
    });

    it("拒绝缺任务、空改动与越界值", () => {
        expect(normalizeVideoRequotePatch({ seconds: 5 })).toMatchObject({ ok: false });
        expect(normalizeVideoRequotePatch({ taskId: "t1" })).toMatchObject({ ok: false, message: "没有需要修改的参数" });
        expect(normalizeVideoRequotePatch({ taskId: "t1", seconds: 0 })).toMatchObject({ ok: false });
        expect(normalizeVideoRequotePatch({ taskId: "t1", seconds: 4.5 })).toMatchObject({ ok: false });
        expect(normalizeVideoRequotePatch({ taskId: "t1", ratio: "宽屏" })).toMatchObject({ ok: false });
        expect(normalizeVideoRequotePatch({ taskId: "t1", quality: "<script>" })).toMatchObject({ ok: false });
    });
});
