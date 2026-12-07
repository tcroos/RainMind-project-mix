import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "RainMind 中转站生态联盟 - 合作招募",
    description: "汇聚优质算力与渠道，共筑 AIGC 图文视频新生态。申请加入 RainMind 生态联盟。",
};

export default function PartnerPage() {
    return (
        <div className="fixed inset-0 z-0 bg-[#040711]">
            <iframe
                src="/partner.html"
                title="RainMind 生态联盟合作页"
                className="size-full border-0"
                allow="clipboard-write"
            />
            <Link
                href="/"
                className="fixed bottom-5 right-5 z-[100] inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-black/60 px-3.5 py-2 text-xs font-medium text-white backdrop-blur-md transition hover:bg-black/80"
                aria-label="返回站点首页"
            >
                <ArrowLeft className="size-3.5" />
                返回首页
            </Link>
        </div>
    );
}
