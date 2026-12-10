import type { Metadata } from "next";
import { headers } from "next/headers";
import { ArrowDown, ArrowUpRight } from "lucide-react";

import { PublicHeader } from "@/components/layout/public-header";
import { PublicPageReturn } from "@/components/layout/public-page-return";
import { getCurrentUser } from "@/lib/auth/session";
import { getPublicSiteSettings } from "@/lib/server/site-metadata";
import { workspaceReferrerPath, workspaceReturnPath } from "@/lib/workspace-return";
import { PartnerApplicationForm } from "./partner-application-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "生态合作 | RainMind",
    description: "RainMind 面向 API 中转站、模型与算力团队、渠道资源方招募生态合作伙伴。",
};

const opportunities = [
    { title: "模型与算力接入", description: "接入图像、视频及语言模型，提供特色模型或稳定通道。" },
    { title: "工作台推荐", description: "优质模型可进入官方推荐，直接触达创作者。" },
    { title: "渠道与联合运营", description: "按量结算、分润与渠道互推。" },
];

export default async function PartnerPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
    const [params, request, site] = await Promise.all([searchParams, headers(), getPublicSiteSettings()]);
    const from = workspaceReturnPath(params?.from) ?? workspaceReferrerPath(request.get("referer"), request.get("host"));
    const returnTo = from ?? ((await getCurrentUser()) ? "/create" : "/");
    const contactLinks = Object.entries(site.socials)
        .filter(([, social]) => social.enabled && social.label.trim() && social.url.trim())
        .map(([key, social]) => ({ key, label: social.label, url: social.url }));
    const contactImageUrl = site.contactImageUrl.trim();

    return (
        <main className="app-scroll-page bg-[#fbfaf8] text-[var(--ink-1)] dark:bg-[#111112]">
            <PublicHeader siteTitle={site.title} maxWidthClass="max-w-[1200px]" wordmark>
                <PublicPageReturn href={returnTo} />
            </PublicHeader>
            <div className="mx-auto grid w-full max-w-[1200px] items-start gap-10 px-5 pb-20 pt-10 sm:px-8 lg:grid-cols-[minmax(0,0.86fr)_minmax(0,1.34fr)] lg:gap-14 lg:pt-[clamp(56px,10vh,108px)] xl:gap-20">
                <div className="min-w-0 lg:pt-3">
                    <section aria-labelledby="partner-title">
                        <h1 id="partner-title" className="text-[clamp(2.6rem,6vw,5rem)] font-semibold leading-[1.04] tracking-[-0.075em]">生态合作</h1>
                        <p className="mt-4 max-w-[340px] text-sm leading-7 text-[var(--ink-2)] sm:mt-6 sm:text-base">
                            面向 API 中转站、渠道资源方与模型算力团队，让优质模型和通道进入 RainMind 创作工作台。
                        </p>
                        <a href="#application" className="mt-4 inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold !text-[var(--brand-600)] hover:underline lg:sr-only lg:focus:not-sr-only">
                            申请合作 <ArrowDown className="size-4" aria-hidden />
                        </a>
                    </section>

                    <section aria-labelledby="opportunities-title" className="mt-7 border-t border-[var(--hairline)] pt-5 sm:mt-9">
                        <h2 id="opportunities-title" className="text-sm font-semibold">合作方向</h2>
                        <dl className="mt-4 space-y-4">
                            {opportunities.map(({ title, description }) => (
                                <div key={title} className="grid gap-1">
                                    <dt className="text-sm font-medium text-[var(--ink-1)]">{title}</dt>
                                    <dd className="text-sm leading-6 text-[var(--ink-2)]">{description}</dd>
                                </div>
                            ))}
                        </dl>
                    </section>
                    {contactLinks.length || contactImageUrl ? (
                        <div className="mt-7 space-y-4 border-t border-[var(--hairline)] pt-5">
                            {contactLinks.length ? (
                                <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                                    {contactLinks.map(({ key, label, url }) => (
                                        <a key={key} href={url} target={/^https?:\/\//i.test(url) ? "_blank" : undefined} rel={/^https?:\/\//i.test(url) ? "noreferrer" : undefined} className="inline-flex min-h-9 items-center gap-1.5 font-medium text-[var(--ink-2)] hover:text-[var(--brand-600)] hover:underline">
                                            {label} <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
                                        </a>
                                    ))}
                                </div>
                            ) : null}
                            {contactImageUrl ? <div><p className="text-xs text-[var(--ink-3)]">联系资料</p><img src={contactImageUrl} alt="站点联系资料" className="mt-2 max-h-64 w-full max-w-[280px] rounded-xl object-contain object-left" /></div> : null}
                        </div>
                    ) : null}
                </div>
                <PartnerApplicationForm />
            </div>
        </main>
    );
}
