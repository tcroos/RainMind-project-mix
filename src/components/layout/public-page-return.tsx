import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export function PublicPageReturn({ href }: { href: string }) {
    return (
        <Link
            href={href}
            className="inline-flex min-h-9 items-center gap-2 rounded-full border border-[var(--hairline)] px-3 text-sm font-medium text-[var(--ink-2)] transition-colors hover:bg-[var(--surface-soft)] hover:text-[var(--ink-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-500)]"
        >
            <ArrowLeft className="size-4" aria-hidden />
            {href === "/" ? "返回首页" : href === "/create" ? "返回工作台" : "返回上一页"}
        </Link>
    );
}
