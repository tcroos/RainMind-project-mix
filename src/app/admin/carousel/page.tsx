import { requireAdminUser } from "@/lib/server/admin-page-access";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { CarouselManagerPanel } from "@/components/admin/carousel-manager-panel";
import { AdminReturnButton } from "@/components/admin/admin-return-button";

export const dynamic = "force-dynamic";

export default async function CarouselPage() {
    const user = await requireAdminUser();
    if (!hasAdminPermission(user, "content.manage")) {
        return <div className="p-6 text-sm text-[var(--ink-2)]">当前管理员没有内容管理权限。</div>;
    }
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h1 className="text-lg font-medium text-[var(--ink-1)]">首页轮播图管理</h1>
                    <p className="mt-1 text-[13px] text-[var(--ink-2)]">管理首页 Banner 的图片链接、跳转链接与左下角分类胶囊，支持增删。</p>
                </div>
                <AdminReturnButton />
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-panel)] p-4 sm:p-5">
                <CarouselManagerPanel />
            </div>
        </div>
    );
}
