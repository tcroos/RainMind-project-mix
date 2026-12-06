import { requireAdminUser } from "@/lib/server/admin-page-access";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { NewApiHealthConfigPanel } from "@/components/admin/newapi-health-config-panel";
import { AdminReturnButton } from "@/components/admin/admin-return-button";

export const dynamic = "force-dynamic";

export default async function NewApiHealthPage() {
    const user = await requireAdminUser();
    if (!hasAdminPermission(user, "system.manage")) {
        return <div className="p-6 text-sm text-[var(--ink-2)]">当前管理员没有系统管理权限。</div>;
    }
    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-4 sm:p-6">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h1 className="text-lg font-medium text-[var(--ink-1)]">模型健康数据源</h1>
                    <p className="mt-1 text-[13px] text-[var(--ink-2)]">配置 new-api 网关地址与访问密钥，用于展示模型成功率与耗时。</p>
                </div>
                <AdminReturnButton />
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-panel)] p-4 sm:p-5">
                <NewApiHealthConfigPanel />
            </div>
        </div>
    );
}
