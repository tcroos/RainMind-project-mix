import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import { AuthInputError } from "@/lib/auth/store-foundation";
import type { SignupGuard } from "@/lib/registration-policy";
import type { QueryExecutor } from "@/lib/server/database";

export const signupSchema = `CREATE TABLE IF NOT EXISTS public.vozeb_pro_signup_checks (
    code_id text PRIMARY KEY, token_hash text UNIQUE, device_hash text NOT NULL,
    ip_hash text, created_at timestamptz NOT NULL DEFAULT now(), registered_at timestamptz
);
CREATE INDEX IF NOT EXISTS signup_checks_device ON public.vozeb_pro_signup_checks(device_hash, created_at);
CREATE INDEX IF NOT EXISTS signup_checks_ip ON public.vozeb_pro_signup_checks(ip_hash, registered_at);
CREATE INDEX IF NOT EXISTS signup_checks_created ON public.vozeb_pro_signup_checks(created_at);`;
export const signupCookie = "__Host-rm-signup";
export type SignupProof = { device: string; ip: string | null; token?: string };

export function signupSiteKey() {
    if (!process.env.RAINMIND_TURNSTILE_SECRET || !process.env.RAINMIND_TURNSTILE_SITE_KEY ||
        (process.env.RAINMIND_SIGNUP_SALT?.length ?? 0) < 32) throw new AuthInputError("注册验证尚未配置，请联系管理员", 503);
    return process.env.RAINMIND_TURNSTILE_SITE_KEY;
}

function digest(label: string, value: string) {
    return createHmac("sha256", process.env.RAINMIND_SIGNUP_SALT!).update(label + ":" + value).digest("hex");
}

export function browserId(request: Request) {
    if (!process.env.RAINMIND_SIGNUP_SALT) return;
    const raw = request.headers.get("cookie")?.split(";").map(s => s.trim()).find(s => s.startsWith(signupCookie + "="))?.slice(signupCookie.length + 1);
    if (!raw || !/^[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(raw)) return;
    const [id, sig] = raw.split(".");
    if (timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(digest("sign", id), "hex"))) return id;
}

export function issueBrowserCookie() {
    const id = randomUUID();
    return id + "." + digest("sign", id);
}

type Action = "signup_code" | "signup_confirm";
async function verify(token: unknown, ip: string, action: Action) {
    if (typeof token !== "string" || !token.trim() || token.length > 2048) throw new AuthInputError("请完成人机验证后重试", 403);
    let data;
    try {
        const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
            method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6500),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ secret: process.env.RAINMIND_TURNSTILE_SECRET, response: token, remoteip: ip === "unknown" ? undefined : ip }),
        });
        if (!response.ok) throw new Error();
        data = await response.json();
    } catch {
        throw new AuthInputError("人机验证服务暂不可用，请稍后重试", 503);
    }
    if (data?.success !== true || data.hostname !== "rainmind.net" || data.action !== action) {
        throw new AuthInputError("人机验证未通过或已过期，请重新验证", 403);
    }
    return digest("token", token);
}

// 外部请求必须放在注册事务和全局写锁之外。
export async function signupProof(guard: SignupGuard | undefined, request: Request, ip: string, token: unknown, action: Action): Promise<SignupProof | undefined> {
    if (!guard || guard.mode === "off") return;
    signupSiteKey();
    const id = browserId(request);
    if (!id && guard.mode === "enforce") throw new AuthInputError("请允许本站 Cookie 并刷新注册页再试", 403);
    const proof: SignupProof = { device: digest("browser", id || randomUUID()), ip: ip === "unknown" ? null : digest("ip", ip) };
    if (action === "signup_code" || token) {
        try {
            proof.token = await verify(token, ip, action);
        } catch (error) {
            console.info("Signup challenge", { action, mode: guard.mode, result: "rejected" });
            if (guard.mode === "enforce") throw error;
        }
    }
    return proof;
}

// Both paths run under lockAuthMutation in the same transaction as the email code or account.
export async function recordSignupCode(db: QueryExecutor, guard: SignupGuard | undefined, proof: SignupProof | undefined, codeId: string) {
    if (!guard || guard.mode === "off") return;
    if (!proof || !proof.token) {
        if (guard.mode === "enforce") throw new AuthInputError("请重新获取验证码", 403);
        if (!proof) return;
    }
    await db.query("DELETE FROM public.vozeb_pro_signup_checks WHERE created_at < now() - interval '48 hours'");
    const stats = await db.query(`SELECT
        count(*) FILTER (WHERE registered_at > now() - interval '24 hours') AS successes,
        count(*) FILTER (WHERE created_at > now() - $2::int * interval '1 minute') AS recent
        FROM public.vozeb_pro_signup_checks WHERE device_hash=$1`, [proof.device, guard.cooldownMinutes]);
    if (+stats.rows[0].successes >= guard.devicePerDay || +stats.rows[0].recent >= 5) {
        console.info("Signup limit", { mode: guard.mode, stage: "code" });
        if (guard.mode === "enforce") throw new AuthInputError("当前浏览器注册过于频繁，请稍后再试或联系管理员", 429);
    }
    const result = await db.query(`INSERT INTO public.vozeb_pro_signup_checks(code_id,token_hash,device_hash,ip_hash)
        VALUES ($1,$2,$3,$4) ON CONFLICT (token_hash) DO NOTHING RETURNING code_id`, [codeId, proof.token ?? null, proof.device, proof.ip]);
    if (!result.rows.length && guard.mode === "enforce") throw new AuthInputError("人机验证已使用，请重试", 403);
}

export async function completeSignup(db: QueryExecutor, guard: SignupGuard | undefined, proof: SignupProof | undefined, codeId: string) {
    if (!guard || guard.mode === "off") return;
    const record = await db.query(`SELECT token_hash, device_hash, ip_hash FROM public.vozeb_pro_signup_checks
        WHERE code_id=$1 AND registered_at IS NULL AND created_at > now() - interval '10 minutes' FOR UPDATE`, [codeId]);
    const grant = record.rows[0];
    if (!proof || !grant?.token_hash || grant.device_hash !== proof.device) {
        if (guard.mode === "enforce") throw new AuthInputError("请在当前浏览器重新获取邮箱验证码", 403);
        if (!proof || !grant) return;
    }
    const stats = await db.query(`SELECT
        (SELECT count(*) FROM public.vozeb_pro_signup_checks WHERE device_hash=$1 AND registered_at>now()-interval '24 hours') AS device,
        (SELECT count(*) FROM public.vozeb_pro_signup_checks WHERE ip_hash IN ($2,$3) AND registered_at>now()-interval '1 hour') AS ip`,
        [proof.device, proof.ip, grant.ip_hash]);
    const { device, ip } = stats.rows[0];
    if (+device >= guard.devicePerDay) {
        console.info("Signup limit", { mode: guard.mode, stage: "register" });
        if (guard.mode === "enforce") throw new AuthInputError("当前浏览器已达到 24 小时注册上限，请稍后再试或联系管理员", 429);
    }
    if (+ip >= guard.ipPerHour && !proof.token) {
        console.info("Signup step-up", { mode: guard.mode });
        if (guard.mode === "enforce") throw new AuthInputError("当前网络注册较多，请再次完成人机验证后提交，邮箱验证码仍然有效", 428);
    }
    await db.query("UPDATE public.vozeb_pro_signup_checks SET registered_at=now(), ip_hash=COALESCE($2,ip_hash) WHERE code_id=$1", [codeId, proof.ip]);
}
