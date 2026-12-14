import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRegistrationPolicy, defaultSignupGuard, parseRegistrationPolicy } from "@/lib/registration-policy";
import { signupCookie, browserId, issueBrowserCookie, completeSignup, recordSignupCode, signupProof } from "./signup-guard";
import type { QueryExecutor } from "./database";

const guard = { ...defaultSignupGuard, mode: "enforce" } as const;
const proof = { device: "device", ip: "a", token: "valid" };
const grant = { device_hash: "device", token_hash: "valid", ip_hash: "a" };
function database(...rows: unknown[][]) {
    const query = vi.fn(async () => ({ rows: rows.shift() ?? [] }));
    return { query } as unknown as QueryExecutor;
}
function request(cookie = issueBrowserCookie()) {
    return new Request("https://rainmind.net/register", { headers: { cookie: signupCookie + "=" + cookie } });
}
describe("signup protection", () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        vi.stubEnv("RAINMIND_SIGNUP_SALT", "a".repeat(64));
        vi.stubEnv("RAINMIND_TURNSTILE_SITE_KEY", "test-site");
        vi.stubEnv("RAINMIND_TURNSTILE_SECRET", "test-secret");
        vi.stubGlobal("fetch", fetchMock.mockReset());
    });
    afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
    it("preserves older policy revisions and validates limits", () => {
        expect(parseRegistrationPolicy(defaultRegistrationPolicy).guard).toBeUndefined();
        for (const value of [0,-1,2.1,101]) expect(() => parseRegistrationPolicy({ ...defaultRegistrationPolicy, guard: { ...guard, ipPerHour: value } })).toThrow();
        expect(parseRegistrationPolicy({ ...defaultRegistrationPolicy, guard }).guard).toEqual(guard);
    });
    it("only recognizes cookies issued by this deployment", () => {
        const c = issueBrowserCookie();
        expect(browserId(request(c))).toBe(c.slice(0,36));
        expect(browserId(request((c[0] === "0" ? "1" : "0") + c.slice(1)))).toBeUndefined();
    });
    it("makes no network calls for off, missing, oversized or unsigned challenges", async () => {
        expect(await signupProof(undefined, request(), "unknown", "xyz", "signup_code")).toBeUndefined();
        for (const token of ["", "a".repeat(2049)]) await expect(signupProof(guard, request(), "unknown", token, "signup_code")).rejects.toMatchObject({ status: 403 });
        await expect(signupProof(guard, request("bad"), "unknown", "test", "signup_code")).rejects.toMatchObject({ status: 403 });
        expect(fetchMock).not.toHaveBeenCalled();
    });
    it.each([[false,"rainmind.net","signup_code"],[true,"other.invalid","signup_code"],[true,"rainmind.net","signup_confirm"]])("rejects invalid token scope %s %s %s",async (success,hostname,action) => {
        fetchMock.mockResolvedValue(Response.json({ success, hostname, action }));
        await expect(signupProof(guard, request(), "unknown", "test", "signup_code")).rejects.toMatchObject({ status: 403 });
    });
    it("uses one verification for normal registration and stores only hashes", async () => {
        fetchMock.mockResolvedValue(Response.json({ success:true, hostname:"rainmind.net", action:"signup_code" }));
        const req = request();
        const verified = await signupProof(guard, req, "192.0.2.5", "dummy-token", "signup_code");
        const signup = await signupProof(guard, req, "192.0.2.5", undefined, "signup_confirm");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(verified?.device).toBe(signup?.device);
        expect(JSON.stringify(verified)).not.toMatch(/192\.0\.2|dummy-token|test-secret/);
        const db = database([{...grant,device_hash:verified!.device}],[{ device:1, ip:2 }]);
        await completeSignup(db,guard,signup,"one");
        expect(db.query).toHaveBeenCalledTimes(3);
    });
    it("does not silently disable enforcement during outages", async () => {
        fetchMock.mockRejectedValue(new Error("timeout"));
        await expect(signupProof(guard,request(),"unknown","test","signup_code")).rejects.toMatchObject({status:503});
        await expect(signupProof({...guard, mode:"observe"},request(),"unknown","test","signup_code")).resolves.toHaveProperty("device");
    });
    it("requires matching browser and a verified code receipt", async () => {
        for (const row of [[], [{...grant, device_hash:"other"}], [{...grant,token_hash:null}]]) {
            await expect(completeSignup(database(row), guard, proof, "one")).rejects.toMatchObject({status:403});
        }
    });
    it("rejects reuse and limits bursts before SMTP", async () => {
        await expect(recordSignupCode(database([],[{ successes:0,recent:0 }],[]),guard,proof,"one")).rejects.toMatchObject({status:403});
        await expect(recordSignupCode(database([],[{ successes:0,recent:5 }]),guard,proof,"one")).rejects.toMatchObject({status:429});
    });
    it("checks both issuance and completed signups under the transaction lock", async () => {
        await expect(recordSignupCode(database([],[{ successes:2,recent:0 }]),guard,proof,"one")).rejects.toMatchObject({status:429});
        await expect(completeSignup(database([grant],[{device:2,ip:0}]),guard,proof,"one")).rejects.toMatchObject({status:429});
    });
    it("requires an additional challenge only after three registrations on a network", async () => {
        const db = database([grant],[{device:0,ip:3}]);
        await expect(completeSignup(db,guard,{...proof,token:undefined},"one")).rejects.toMatchObject({status:428});
        expect(db.query).toHaveBeenCalledTimes(2);
        await completeSignup(database([grant],[{device:0,ip:3}]),guard,{...proof,token:"new"},"one");
    });
});
