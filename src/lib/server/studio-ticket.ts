import { createHmac, randomUUID } from "node:crypto";

export function signStudioTicket(subject: { userId: string; displayName: string }, secret: string, iat = Math.floor(Date.now() / 1000), audience = "lianjing-studio") {
    const claims = Buffer.from(JSON.stringify({ ...subject, iss: "rainmind-studio", aud: audience, iat, exp: iat + 60, nonce: randomUUID() })).toString("base64url");
    return `${claims}.${createHmac("sha256", secret).update(claims).digest("base64url")}`;
}
