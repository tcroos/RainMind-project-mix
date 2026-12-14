import { beforeEach, describe, expect, it, vi } from "vitest";

const webhook = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/payment-webhook-service", () => ({ processPaymentWebhook: webhook }));
vi.mock("@/lib/server/billing-service", () => ({
    BillingInputError: Error,
    isBillingInputError: () => false,
}));

import { GET, POST } from "./route";

const context = (provider: string) => ({ params: Promise.resolve({ provider }) });

describe("七相支付通知", () => {
    beforeEach(() => webhook.mockReset());

    it("保留 GET 参数并在到账后返回纯文本确认", async () => {
        webhook.mockResolvedValue({ orderId: "order", eventType: "qixiang.trade_success", orderStatus: "paid" });
        const response = await GET(new Request("https://app.test/notify?out_trade_no=one&name=a%2Bb&sign=s"), context("qixiang"));
        expect(webhook).toHaveBeenCalledWith(expect.objectContaining({ rawBody: "out_trade_no=one&name=a%2Bb&sign=s" }));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("success");
    });

    it("待核验时保留上游重试机会", async () => {
        webhook.mockResolvedValue({ pendingVerification: true });
        const response = await GET(new Request("https://app.test/notify?sign=s"), context("qixiang"));
        expect(response.status).toBe(503);
        expect(await response.text()).toBe("fail");
    });

    it("保留其他支付渠道的 POST JSON 响应", async () => {
        webhook.mockResolvedValue({ received: true });
        const response = await POST(new Request("https://app.test/notify", { method: "POST", body: "{}" }), context("stripe"));
        expect(await response.json()).toEqual({ received: true });
        expect((await GET(new Request("https://app.test/notify"), context("stripe"))).status).toBe(405);
    });
});
