import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { signStudioTicket } from "./studio-ticket";

it("signs a one-minute ticket with a fresh nonce for each exchange", () => {
    const secret = "a".repeat(32);
    const subject = { userId: "person-1", displayName: "Test User" };
    const [claims, signature] = signStudioTicket(subject, secret, 100).split(".");
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ ...subject, iat: 100, exp: 160, aud: "lianjing-studio", iss: "rainmind-studio" });
    expect(signature).toBe(createHmac("sha256", secret).update(claims).digest("base64url"));
    expect(signStudioTicket(subject, secret, 100).split(".")[0]).not.toBe(claims);
});
