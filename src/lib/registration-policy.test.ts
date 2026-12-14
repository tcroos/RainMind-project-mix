import { describe, expect, it } from "vitest";
import { defaultRegistrationPolicy, parseRegistrationPolicy, registrationDecision } from "./registration-policy";

const policy = parseRegistrationPolicy({ ...defaultRegistrationPolicy, mode: "enforce" });

describe("public signup domains", () => {
    it.each(["a@QQ.COM", "a+b@gmail.com", " 微笑@163.com ", "a@88.com"])("allows exact domain %s", email => {
        expect(registrationDecision(policy, email)).toBe("allow");
    });
    it.each(["", "a@euploading.com", "a@evilqq.com", "a@qq.com.euploading.com", "a@corp.qq.com", "a@QQ.COM.", "a@elsewhere.com@qq.com", "a@ｑｑ.com"])("rejects %s", email => {
        expect(registrationDecision(policy, email)).toBe("reject");
    });
    it("makes observe and off non-blocking", () => {
        expect(registrationDecision({ ...policy, mode:"observe" }, "a@unknown.test")).toBe("observe");
        expect(registrationDecision(defaultRegistrationPolicy, "a@unknown.test")).toBe("allow");
    });
    it("normalizes admin input and rejects unsafe changes", () => {
        expect(parseRegistrationPolicy({ ...policy, allowed:["QQ.COM", " qq.com "] }).allowed).toEqual(["qq.com"]);
        for (const allowed of [[], ["qq.com", "euploading.com"], ["*.qq.com"], ["http://qq.com"], ["qq.com."], ["q@x.com"]]) {
            expect(() => parseRegistrationPolicy({ ...policy, allowed })).toThrow();
        }
        expect(() => parseRegistrationPolicy({ ...policy, mode:"no" })).toThrow();
    });
});
