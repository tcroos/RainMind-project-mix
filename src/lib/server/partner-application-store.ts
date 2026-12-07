import { randomUUID } from "node:crypto";
import { postgresQuery } from "@/lib/server/database";

export type PartnerApplicationStatus = "pending" | "processing" | "processed" | "rejected";

export type PartnerApplication = {
    id: string;
    contactName: string;
    partnerRole: string;
    brandName: string;
    siteUrl: string;
    resourceDesc: string;
    contactInfo: string;
    selectedTags: string[];
    status: PartnerApplicationStatus;
    remark: string;
    createdAt: string;
    updatedAt: string;
};

type Row = {
    id: string;
    contact_name: string;
    partner_role: string;
    brand_name: string;
    site_url: string | null;
    resource_desc: string | null;
    contact_info: string;
    selected_tags: string[] | null;
    status: PartnerApplicationStatus;
    remark: string | null;
    created_at: Date;
    updated_at: Date;
};

function toModel(row: Row): PartnerApplication {
    return {
        id: row.id,
        contactName: row.contact_name,
        partnerRole: row.partner_role,
        brandName: row.brand_name,
        siteUrl: row.site_url || "",
        resourceDesc: row.resource_desc || "",
        contactInfo: row.contact_info,
        selectedTags: Array.isArray(row.selected_tags) ? row.selected_tags : [],
        status: row.status,
        remark: row.remark || "",
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
    };
}

const COLUMNS = `id, contact_name, partner_role, brand_name, site_url, resource_desc, contact_info, selected_tags, status, remark, created_at, updated_at`;

export async function createPartnerApplication(input: {
    contactName: string;
    partnerRole: string;
    brandName: string;
    siteUrl: string;
    resourceDesc: string;
    contactInfo: string;
    selectedTags: string[];
}): Promise<PartnerApplication> {
    const id = randomUUID();
    const result = await postgresQuery<Row>(
        `INSERT INTO partner_applications (id, contact_name, partner_role, brand_name, site_url, resource_desc, contact_info, selected_tags, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'pending')
         RETURNING ${COLUMNS}`,
        [id, input.contactName, input.partnerRole, input.brandName, input.siteUrl || null, input.resourceDesc || null, input.contactInfo, JSON.stringify(input.selectedTags)],
    );
    return toModel(result.rows[0]);
}

export async function listPartnerApplications(options: { page: number; pageSize: number; status?: string; keyword?: string }): Promise<{ items: PartnerApplication[]; total: number }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (options.status && ["pending", "processing", "processed", "rejected"].includes(options.status)) {
        values.push(options.status);
        conditions.push(`status = $${values.length}`);
    }
    if (options.keyword) {
        values.push(`%${options.keyword}%`);
        conditions.push(`(contact_name ILIKE $${values.length} OR brand_name ILIKE $${values.length} OR contact_info ILIKE $${values.length})`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const page = Math.max(1, options.page);
    const pageSize = Math.min(100, Math.max(1, options.pageSize));
    const offset = (page - 1) * pageSize;
    const [list, count] = await Promise.all([
        postgresQuery<Row>(`SELECT ${COLUMNS} FROM partner_applications ${where} ORDER BY created_at DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, pageSize, offset]),
        postgresQuery<{ total: string }>(`SELECT count(*)::text AS total FROM partner_applications ${where}`, values),
    ]);
    return { items: list.rows.map(toModel), total: Number(count.rows[0]?.total) || 0 };
}

export async function updatePartnerApplicationStatus(id: string, status: PartnerApplicationStatus, remark?: string): Promise<PartnerApplication | null> {
    const result = await postgresQuery<Row>(
        `UPDATE partner_applications SET status=$2, remark=COALESCE($3, remark), updated_at=now()
         WHERE id=$1 RETURNING ${COLUMNS}`,
        [id, status, remark ?? null],
    );
    return result.rows[0] ? toModel(result.rows[0]) : null;
}
