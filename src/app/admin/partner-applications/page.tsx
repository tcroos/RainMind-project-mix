import { requireAdminUser } from "@/lib/server/admin-page-access";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { PartnerApplicationsPanel } from "@/components/admin/partner-applications-panel";
import { AdminReturnButton } from "@/components/admin/admin-return-button";

export const dynamic = "force-dynamic";

export default async function PartnerApplicationsPage() {
    const user = await requireAdminUser();
    if (!hasAdminPermission(user, "content.manage")) {
        return <div className="p-6 text-sm text-[var(--ink-2)]">当前管理员没有内容管理权限。</div>;
    }
    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 sm:p-6">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h1 className="text-lg font-medium text-[var(--ink-1)]">合作申请管理</h1>
                    <p className="mt-1 text-[13px] text-[var(--ink-2)]">查看生态联盟入驻申请，跟进处理状态。</p>
                </div>
                <AdminReturnButton />
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-panel)] p-4 sm:p-5">
                <PartnerApplicationsPanel />
            </div>
        </div>
    );
}
