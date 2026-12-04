import { createHash, timingSafeEqual } from "node:crypto";

import { BillingInputError } from "@/lib/server/billing-errors";
import { getPaymentRuntimeEnv, type PaymentRuntimeConfig } from "@/lib/server/payment-config-store";
import { fetchSafeOutbound } from "@/lib/server/safe-outbound-fetch";

/** 七相易支付 V1：参数按 ASCII 升序拼 a=b&c=d（值不编码），再 md5(拼接串 + KEY)。 */
export function qixiangSign(params: Record<string, string>, key: string): string {
    const content = Object.keys(params)
        .filter((name) => name !== "sign" && name !== "sign_type" && params[name] !== "")
        .sort()
        .map((name) => `${name}=${params[name]}`)
        .join("&");
    return createHash("md5").update(`${content}${key}`, "utf8").digest("hex");
}

export function qixiangSafeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left.toLowerCase(), "utf8");
    const b = Buffer.from(right.toLowerCase(), "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
}

export function qixiangApiUrl(paymentConfig: PaymentRuntimeConfig, kind: "checkout" | "query" | "refund"): string {
    if (kind === "checkout") return getPaymentRuntimeEnv(paymentConfig, "VOZEB_PRO_QIXIANG_API_URL") || "https://api.payqixiang.cn/mapi.php";
    if (kind === "query") return getPaymentRuntimeEnv(paymentConfig, "VOZEB_PRO_QIXIANG_QUERY_URL") || "https://api.payqixiang.cn/api.php?act=order";
    return getPaymentRuntimeEnv(paymentConfig, "VOZEB_PRO_QIXIANG_REFUND_URL") || "https://api.payqixiang.cn/api.php?act=refund";
}

export function qixiangKey(paymentConfig: PaymentRuntimeConfig): string {
    const key = getPaymentRuntimeEnv(paymentConfig, "VOZEB_PRO_QIXIANG_KEY");
    if (!key) throw new BillingInputError("缺少支付配置：七相商户 MD5 密钥", 500);
    return key;
}

export function qixiangPid(paymentConfig: PaymentRuntimeConfig): string {
    const pid = getPaymentRuntimeEnv(paymentConfig, "VOZEB_PRO_QIXIANG_PID");
    if (!pid) throw new BillingInputError("缺少支付配置：七相商户 PID", 500);
    return pid;
}

export async function qixiangPostForm(url: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const body = new URLSearchParams(params);
    const response = await fetchSafeOutbound(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
        body: body.toString(),
        signal: AbortSignal.timeout(20_000),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new BillingInputError(`七相支付接口请求失败（${response.status}）`, 502);
    return payload;
}

export function qixiangDecimalCents(value: unknown): number | undefined {
    const text = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return undefined;
    const [yuan, fraction = ""] = text.split(".");
    const cents = Number(yuan) * 100 + Number(fraction.padEnd(2, "0"));
    return Number.isSafeInteger(cents) ? cents : undefined;
}

export function qixiangYuan(cents: number): string {
    return (Math.max(0, Math.floor(cents)) / 100).toFixed(2);
}
