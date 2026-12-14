import { NextResponse } from "next/server";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { getObjectStorageRuntimeConfig } from "@/lib/server/object-storage-config";
import { putObjectBytes } from "@/lib/server/object-storage-client";
import { bannerKey } from "@/lib/server/banner-key";

import { getCurrentUser } from "@/lib/auth/session";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { readRequestBodyBytes, RequestBodyTooLargeError } from "@/lib/server/request-body-limit";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 轮播图最大 10MB
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

function extFromMime(mime: string): string {
    const map: Record<string, string> = {
        "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/avif": ".avif",
    };
    return map[mime] || ".png";
}

export async function POST(request: Request) {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (!hasAdminPermission(user, "content.manage")) return NextResponse.json({ error: "当前管理员没有内容管理权限" }, { status: 403 });

    try {
        const contentType = request.headers.get("content-type") || "";
        if (!contentType.toLowerCase().includes("multipart/form-data")) {
            return NextResponse.json({ error: "请使用表单上传图片" }, { status: 400 });
        }
        let form: FormData;
        try {
            const bytes = await readRequestBodyBytes(request, MAX_UPLOAD_BYTES + 1024 * 1024);
            form = await new Request(request.url, { method: "POST", headers: { "content-type": contentType }, body: bytes }).formData();
        } catch (error) {
            if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ error: "图片过大，最大 10MB" }, { status: 413 });
            return NextResponse.json({ error: "上传内容格式不正确" }, { status: 400 });
        }
        const file = form.get("file");
        if (!(file instanceof File) || !file.size) return NextResponse.json({ error: "缺少图片文件" }, { status: 400 });
        if (file.size > MAX_UPLOAD_BYTES) return NextResponse.json({ error: "图片过大，最大 10MB" }, { status: 413 });

        // 实际 MIME 从文件头判断，不信任客户端声明
        const bytes = Buffer.from(await file.arrayBuffer());
        let mime = "";
        if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mime = "image/png";
        else if (bytes[0] === 0xff && bytes[1] === 0xd8) mime = "image/jpeg";
        else if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") mime = "image/webp";
        else if (bytes.subarray(0, 3).toString() === "GIF") mime = "image/gif";
        if (!ALLOWED_MIME.has(mime)) return NextResponse.json({ error: "仅支持 PNG/JPEG/WebP/GIF 图片" }, { status: 400 });

        const storage = await getObjectStorageRuntimeConfig();
        if (!storage.enabled) return NextResponse.json({ error: "请先启用共享对象存储" }, { status: 503 });
        const fileName = `${randomUUID()}${extFromMime(mime)}`;
        await putObjectBytes(storage, { key: bannerKey(storage.prefix, fileName), bytes, contentType: mime });
        if (mime !== "image/gif") {
            const key = bannerKey(storage.prefix, fileName);
            for (const width of [800, 1600]) {
                try {
                    const webp = await sharp(bytes, { limitInputPixels: 36000000 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 83 }).toBuffer();
                    await putObjectBytes(storage, { key: key + "." + width + ".webp", bytes: webp, contentType: "image/webp" });
                } catch { break; } // 原图仍可用
            }
        }
        const url = `/api/carousel/media/${fileName}`;

        await safeRecordAuditLog({
            action: "admin.carousel.upload",
            actor: auditActorFromRequest(request, user),
            target: { type: "carousel_upload" },
            metadata: { url, bytes: bytes.length, mime },
        });
        return NextResponse.json({ url, bytes: bytes.length, mimeType: mime });
    } catch (error) {
        console.error("Carousel upload failed", error instanceof Error ? error.name : "unknown");
        return NextResponse.json({ error: "轮播上传失败，请检查对象存储配置" }, { status: 500 });
    }
}
