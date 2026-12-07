"use client";

import { Panel, PanelHeader } from "@/components/admin/admin-panel";
import { PartnerApplicationsPanel } from "@/components/admin/partner-applications-panel";

export function AdminPartnerApplicationsSection() {
    return (
        <Panel>
            <PanelHeader
                title="合作申请"
                description="查看生态联盟入驻申请，跟进处理状态。"
            />
            <div className="p-4 sm:p-5">
                <PartnerApplicationsPanel />
            </div>
        </Panel>
    );
}
