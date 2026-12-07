"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Space, Table, Tag, message } from "antd";
import { RefreshCw } from "lucide-react";

type Application = {
    id: string;
    contactName: string;
    partnerRole: string;
    brandName: string;
    siteUrl: string;
    resourceDesc: string;
    contactInfo: string;
    selectedTags: string[];
    status: "pending" | "processing" | "processed" | "rejected";
    remark: string;
    createdAt: string;
    updatedAt: string;
};

const STATUS_META: Record<Application["status"], { label: string; color: string }> = {
    pending: { label: "待处理", color: "gold" },
    processing: { label: "跟进中", color: "blue" },
    processed: { label: "已处理", color: "green" },
    rejected: { label: "已拒绝", color: "red" },
};

export function PartnerApplicationsPanel() {
    const [items, setItems] = useState<Application[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState<string>("all");
    const [keyword, setKeyword] = useState("");
    const [loading, setLoading] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({ page: String(page), pageSize: "20" });
            if (status !== "all") params.set("status", status);
            if (keyword) params.set("keyword", keyword);
            const res = await fetch(`/api/admin/partner-applications?${params}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "读取失败");
            setItems(data.items || []);
            setTotal(data.total || 0);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取失败");
        } finally {
            setLoading(false);
        }
    }, [page, status, keyword]);

    useEffect(() => { void load(); }, [load]);

    const updateStatus = async (id: string, nextStatus: Application["status"]) => {
        try {
            const res = await fetch(`/api/admin/partner-applications/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ status: nextStatus }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "更新失败");
            message.success("状态已更新");
            await load();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "更新失败");
        }
    };

    const columns = [
        { title: "品牌 / 联系人", key: "brand", render: (_: unknown, r: Application) => (
            <div>
                <div className="text-[13px] font-medium text-[var(--ink-1)]">{r.brandName}</div>
                <div className="text-[11px] text-[var(--ink-3)]">{r.contactName} · {r.partnerRole}</div>
            </div>
        ) },
        { title: "联系方式", dataIndex: "contactInfo", key: "contactInfo", render: (v: string) => <span className="text-[12px]">{v}</span> },
        { title: "资源 / 标签", key: "tags", render: (_: unknown, r: Application) => (
            <div className="flex flex-wrap gap-1">
                {r.selectedTags.map((t) => <Tag key={t} className="text-[11px]">{t}</Tag>)}
            </div>
        ) },
        { title: "渠道链接", dataIndex: "siteUrl", key: "siteUrl", render: (v: string) => v ? (
            <a href={v} target="_blank" rel="noreferrer" className="text-[12px] text-blue-500 hover:underline">访问</a>
        ) : <span className="text-[var(--ink-3)]">—</span> },
        { title: "提交时间", dataIndex: "createdAt", key: "createdAt", render: (v: string) => <span className="text-[12px]">{new Date(v).toLocaleString("zh-CN")}</span> },
        { title: "状态", key: "status", render: (_: unknown, r: Application) => (
            <Select
                size="small"
                value={r.status}
                onChange={(v) => void updateStatus(r.id, v)}
                style={{ width: 100 }}
                options={Object.entries(STATUS_META).map(([value, meta]) => ({ value, label: meta.label }))}
            />
        ) },
    ];

    return (
        <div className="flex flex-col gap-4">
            <Space wrap>
                <Select
                    value={status}
                    onChange={(v) => { setStatus(v); setPage(1); }}
                    style={{ width: 130 }}
                    options={[{ value: "all", label: "全部状态" }, ...Object.entries(STATUS_META).map(([value, meta]) => ({ value, label: meta.label }))]}
                />
                <Input.Search
                    allowClear
                    placeholder="搜索联系人 / 品牌 / 联系方式"
                    style={{ width: 280 }}
                    onSearch={(v) => { setKeyword(v); setPage(1); }}
                    onChange={(e) => { if (!e.target.value) { setKeyword(""); setPage(1); } }}
                />
                <Button icon={<RefreshCw />} loading={loading} onClick={() => void load()}>刷新</Button>
                <span className="text-[12px] text-[var(--ink-3)]">共 {total} 条申请</span>
            </Space>

            <Table
                rowKey="id"
                size="small"
                loading={loading}
                dataSource={items}
                columns={columns}
                pagination={{ current: page, pageSize: 20, total, onChange: setPage, showSizeChanger: false }}
                expandable={{
                    expandedRowRender: (r) => (
                        <div className="rounded bg-[var(--surface-soft)] p-3 text-[12px] leading-relaxed">
                            <div><strong>资源说明：</strong>{r.resourceDesc || "（未填写）"}</div>
                            <div className="mt-1"><strong>网址：</strong>{r.siteUrl || "（未填写）"}</div>
                            {r.remark ? <div className="mt-1"><strong>备注：</strong>{r.remark}</div> : null}
                        </div>
                    ),
                }}
            />
        </div>
    );
}
