import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRegistrationPolicy } from "@/lib/registration-policy";

const mocks = vi.hoisted(() => ({ user: vi.fn(), get: vi.fn(), save: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/lib/auth/request", () => ({ readJsonBody: (r: Request) => r.json() }));
vi.mock("@/lib/server/registration-policy-store", () => ({
    getRegistrationPolicy: mocks.get, saveRegistrationPolicy: mocks.save,
}));
vi.mock("@/lib/server/audit-log-store", () => ({ auditActorFromRequest: () => ({}), safeRecordAuditLog: mocks.audit }));

import { GET, PATCH } from "./route";

const editor = { id: "test-system", role: "admin", status: "active", adminPermissions: ["system.manage"] };
const request = (policy: unknown = defaultRegistrationPolicy) => new Request("http://localhost/api/admin/registration-policy", {
    method: "PATCH", body: JSON.stringify({ policy, revision: 1 }),
});
describe("registration policy admin access", () => {
    beforeEach(() => { vi.clearAllMocks(); mocks.user.mockResolvedValue(editor); });
    it.each([
        [null, 401], [{ ...editor, role: "user" }, 403], [{ ...editor, status: "disabled" }, 403],
        [{ ...editor, adminPermissions: ["users.read"] }, 403],
    ] as const)("denies unauthorized reads and writes for %j", async (account, code) => {
        mocks.user.mockResolvedValue(account);
        expect((await GET(request())).status).toBe(code);
        expect((await PATCH(request())).status).toBe(code);
        expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.get).not.toHaveBeenCalled();
    });
    it("rejects an empty domain list before persisting", async () => {
        expect((await PATCH(request({ ...defaultRegistrationPolicy, allowed: [] }))).status).toBe(400);
        expect(mocks.save).not.toHaveBeenCalled();
    });
    it("records a successful update by the authorized actor", async () => {
        mocks.save.mockResolvedValue({ revision: 2, policy: defaultRegistrationPolicy });
        expect((await PATCH(request())).status).toBe(200);
        expect(mocks.save).toHaveBeenCalledWith(defaultRegistrationPolicy, 1, editor.id);
        expect(mocks.audit).toHaveBeenCalledTimes(1);
    });
});
