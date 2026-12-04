import { describe, expect, it } from "vitest";

import { qixiangDecimalCents, qixiangSafeEqual, qixiangSign, qixiangYuan } from "./qixiang-payment";

describe("qixiang payment helpers", () => {
    it("signs with ASCII-sorted fields, excludes sign fields and does not URL-encode", () => {
        const sign = qixiangSign(
            { pid: "5168", type: "wxpay", name: "测试商品", money: "7.30", sign: "old", sign_type: "MD5", empty: "" },
            "TESTKEY",
        );
        expect(sign).toBe("7234b6500134cfdcfc2855c8cc7981f6");
        expect(qixiangSafeEqual(sign.toUpperCase(), sign)).toBe(true);
        expect(qixiangSafeEqual("abc", "abcd")).toBe(false);
    });

    it("converts yuan amounts and cents without float drift", () => {
        expect(qixiangYuan(730)).toBe("7.30");
        expect(qixiangDecimalCents("7.30")).toBe(730);
        expect(qixiangDecimalCents("1420")).toBe(142000);
        expect(qixiangDecimalCents("7.3x")).toBeUndefined();
    });
});
