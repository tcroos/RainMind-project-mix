"use client";

import { Panel, PanelHeader } from "@/components/admin/admin-panel";
import { CarouselManagerPanel } from "@/components/admin/carousel-manager-panel";

export function AdminCarouselSection() {
    return (
        <Panel>
            <PanelHeader
                title="首页轮播"
                description="管理首页 Banner 的图片链接、跳转链接与左下角分类胶囊，支持增删与排序。"
            />
            <div className="p-4 sm:p-5">
                <CarouselManagerPanel />
            </div>
        </Panel>
    );
}
