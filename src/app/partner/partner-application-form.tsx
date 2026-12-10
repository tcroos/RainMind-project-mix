"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, CheckCircle2 } from "lucide-react";

const RESOURCES = ["AI 视频模型通道", "AI 绘画/生图通道", "大语言模型 API", "AIGC 社群/自媒体流量", "算力/特色微调模型", "导航站/流量互换"] as const;
const inputClass = "min-h-11 w-full rounded-[9px] border border-[var(--hairline)] bg-[#faf9f7] px-3 py-2 text-sm text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)] focus:border-[var(--brand-500)] focus:ring-2 focus:ring-[var(--brand-soft)] dark:bg-[#151516]";

function Field({ label, children }: { label: string; children: ReactNode }) {
    return <label className="grid min-w-0 gap-1.5 text-sm font-medium">{label}{children}</label>;
}

export function PartnerApplicationForm() {
    const submitting = useRef(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [submitted, setSubmitted] = useState(false);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (submitting.current) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        const read = (key: string) => String(data.get(key) ?? "").trim();
        const siteUrl = read("siteUrl");
        if (siteUrl && !/^https?:\/\//i.test(siteUrl)) {
            setError("请输入以 http:// 或 https:// 开头的网址。");
            return;
        }
        submitting.current = true;
        setPending(true);
        setError("");
        setSubmitted(false);
        try {
            const response = await fetch("/api/partner-applications", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    contactName: read("contactName"), partnerRole: read("partnerRole"), brandName: read("brandName"),
                    siteUrl, contactInfo: read("contactInfo"), resourceDesc: read("resourceDesc"), selectedTags: data.getAll("selectedTags"),
                }),
            });
            const payload = await response.json().catch(() => null);
            if (!response.ok || payload?.ok !== true) throw new Error(payload?.error || "提交失败，请稍后重试。");
            form.reset();
            setSubmitted(true);
        } catch (cause) {
            setError(cause instanceof Error && cause.name !== "TypeError" ? cause.message : "连接失败，请稍后重试。");
        } finally {
            submitting.current = false;
            setPending(false);
        }
    }

    return (
        <section id="application" aria-labelledby="application-title" className="scroll-mt-24 rounded-[20px] border border-[var(--hairline)] bg-white p-5 sm:p-8 dark:bg-[#19191a]">
            <h2 id="application-title" className="text-[24px] font-semibold tracking-[-0.035em]">提交合作申请</h2>
            <form className="mt-6 grid gap-5" onSubmit={submit}>
                <fieldset disabled={pending} className="grid min-w-0 gap-4.5">
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="联系人"><input name="contactName" className={inputClass} autoComplete="name" maxLength={80} required placeholder="姓名或称呼" /></Field>
                        <Field label="合作身份">
                            <select name="partnerRole" aria-label="合作身份" className={inputClass} defaultValue="" required>
                                <option value="" disabled>选择合作身份</option>
                                <option>中转站站长</option><option>渠道资源方</option><option>模型与算力合作商</option><option value="其他">其他合作形式</option>
                            </select>
                        </Field>
                        <Field label="站点或品牌"><input name="brandName" className={inputClass} autoComplete="organization" maxLength={120} required /></Field>
                        <Field label="网址 / 渠道链接（选填）"><input name="siteUrl" type="url" className={inputClass} autoComplete="url" maxLength={300} placeholder="https://" /></Field>
                    </div>
                    <Field label="联系方式"><input name="contactInfo" className={inputClass} maxLength={200} required placeholder="微信、Telegram 或邮箱" /></Field>
                    <fieldset className="min-w-0">
                        <legend className="text-sm font-medium">可提供资源（选填，可多选）</legend>
                        <div className="mt-2.5 flex flex-wrap gap-2">
                            {RESOURCES.map((resource) => (
                                <label key={resource} className="cursor-pointer">
                                    <input name="selectedTags" type="checkbox" value={resource} className="peer sr-only" />
                                    <span className="inline-flex rounded-full border border-[var(--hairline)] px-3 py-1.5 text-xs text-[var(--ink-2)] transition hover:bg-[var(--surface-soft)] peer-checked:border-[var(--brand-line)] peer-checked:bg-[var(--brand-soft)] peer-checked:text-[var(--ink-1)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--brand-500)]">{resource}</span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <Field label="合作说明（选填）"><textarea name="resourceDesc" className={inputClass} rows={3} maxLength={2000} placeholder="可提供的模型、渠道或希望合作的方式" /></Field>
                </fieldset>
                {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
                {submitted && <p role="status" className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="size-4 shrink-0" aria-hidden />申请已提交，我们会通过你填写的联系方式跟进。</p>}
                <button type="submit" disabled={pending} aria-busy={pending} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[9px] bg-[var(--ink-1)] px-5 text-sm font-semibold text-[var(--surface-canvas)] transition hover:opacity-85 disabled:opacity-60 sm:w-fit">
                    {pending ? "提交中…" : "提交申请"} <ArrowUpRight className="size-4" aria-hidden />
                </button>
            </form>
        </section>
    );
}
