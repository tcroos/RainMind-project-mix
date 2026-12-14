import { NextResponse } from "next/server";

import { BillingInputError, isBillingInputError } from "@/lib/server/billing-service";
import { processPaymentWebhook } from "@/lib/server/payment-webhook-service";
import { readRequestBodyText, RequestBodyTooLargeError } from "@/lib/server/request-body-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
    params: Promise<{ provider: string }>;
};
const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

export async function POST(request: Request, context: RouteContext) {
    return handleWebhook(request, context);
}

export async function GET(request: Request, context: RouteContext) {
    const { provider } = await context.params;
    if (provider !== "qixiang") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    return handleWebhook(request, context);
}

async function handleWebhook(request: Request, context: RouteContext) {
    try {
        const { provider } = await context.params;
        const rawBody = request.method === "GET" ? new URL(request.url).search.slice(1) : await readRequestBodyText(request, MAX_WEBHOOK_BODY_BYTES);
        if (rawBody.length > MAX_WEBHOOK_BODY_BYTES) return new Response(null, { status: 413 });
        const result = await processPaymentWebhook({
            provider,
            rawBody,
            headers: request.headers,
        });
        if (provider === "qixiang") {
            if (result.processing || result.pendingVerification) return new Response("fail", { status: 503 });
            if (result.orderId && result.eventType === "qixiang.trade_success" && (result.orderStatus === "paid" || result.duplicate)) {
                return new Response("success", { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
            }
            return new Response("fail", { status: 400 });
        }
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ error: error.message }, { status: error.status });
        if (isBillingInputError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
        if (error instanceof BillingInputError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error("Payment webhook failed", error);
        return NextResponse.json({ error: "支付回调处理失败" }, { status: 500 });
    }
}
