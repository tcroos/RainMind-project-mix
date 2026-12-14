"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getBillingOrder, type BillingOrder } from "@/services/api/billing";

export function PaymentOrderStatus({ orderId, returnToWallet = false }: { orderId: string; returnToWallet?: boolean }) {
    const router = useRouter();
    const [status, setStatus] = useState<BillingOrder["status"]>("pending");
    const [timedOut, setTimedOut] = useState(false);

    useEffect(() => {
        let active = true;
        let timer: ReturnType<typeof setTimeout>;
        const deadline = Date.now() + 5 * 60_000;
        const check = async () => {
            try {
                const { order } = await getBillingOrder(orderId);
                if (!active) return;
                setStatus(order.status);
                if (order.status === "paid") {
                    if (returnToWallet) router.replace(`/wallet?orderId=${encodeURIComponent(orderId)}`);
                    else router.refresh();
                    return;
                }
                if (order.status !== "pending") return;
            } catch {
                if (!active) return;
            }
            if (Date.now() < deadline) timer = setTimeout(check, 3000);
            else setTimedOut(true);
        };
        void check();
        return () => { active = false; clearTimeout(timer); };
    }, [orderId, returnToWallet, router]);

    const label = status === "paid" ? "支付成功，积分已到账"
        : status !== "pending" ? "订单已结束，请在钱包查看详情"
        : timedOut ? "暂未确认到账，请在钱包查看订单"
        : returnToWallet ? "扫码完成后将自动返回钱包" : "正在确认到账…";
    return <p className="my-3 text-center text-sm text-stone-500 dark:text-stone-400" role="status">{label}</p>;
}
