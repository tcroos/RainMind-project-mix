import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ internal: vi.fn(), outbound: vi.fn() }));

vi.mock("@/lib/server/internal-origin", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/server/internal-origin")>()), fetchInternalApi: mocks.internal }));
vi.mock("@/lib/server/safe-outbound-fetch", () => ({ fetchSafeOutbound: mocks.outbound }));

import { imageReferenceToFile } from "./image-task-support";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
const png = () => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });

describe("imageReferenceToFile", () => {
    beforeEach(() => {
        mocks.internal.mockReset().mockImplementation(async () => png());
        mocks.outbound.mockReset().mockRejectedValue(new Error("出站地址不允许访问"));
    });

    it("reads a signed absolute URL on this site's own origin in-process instead of through the outbound guard", async () => {
        const url = "http://127.0.0.1:3001/api/generation-log-assets/permanent/2026/12/01/images/a.png?sig=abc";

        const file = await imageReferenceToFile({ dataUrl: "", url }, "input-reference.png", "http://127.0.0.1:3001", "session=1");

        expect(file.type).toBe("image/png");
        expect(mocks.internal).toHaveBeenCalledWith(url, expect.objectContaining({ headers: { cookie: "session=1" } }));
        expect(mocks.outbound).not.toHaveBeenCalled();
    });

    it("keeps third-party URLs on the guarded outbound fetch without forwarding the session", async () => {
        mocks.outbound.mockResolvedValue(png());
        const url = "https://cdn.example.com/a.png";

        await imageReferenceToFile({ dataUrl: "", url }, "input-reference.png", "http://127.0.0.1:3001", "session=1");

        expect(mocks.outbound).toHaveBeenCalledWith(url, expect.objectContaining({ headers: undefined }));
        expect(mocks.internal).not.toHaveBeenCalled();
    });
});
