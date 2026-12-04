import { saveAs } from "file-saver";

import { createZip } from "@/lib/zip";
import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import { APP_EXPORT_ID, collectStorageKeys } from "@/lib/storage-keys";
import { exportFileExtension, safeExportFileName } from "@/lib/export-file";
import type { CanvasExportAsset, CanvasExportFile } from "../export-types";
import type { CanvasProject } from "../stores/use-canvas-store";
import { describeCanvasError } from "./canvas-user-error";

export type CanvasExportProgress = { phase: "assets" | "zip"; done: number; total: number };
export type CanvasExportResult = { fileName: string; assetCount: number; missingCount: number };

type ExportMessageApi = {
    open: (config: { key: string; type: "loading" | "success" | "error" | "warning"; content: string; duration?: number }) => unknown;
};

function dateToken(now: Date) {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
}

/** 文件名里不能出现的字符换成空格并收拢；太长截断；空的用「未命名画布」 */
export function safeCanvasFileTitle(title: string | undefined) {
    const cleaned = (title || "")
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^[.\s]+|[.\s]+$/g, "")
        .slice(0, 60)
        .trim();
    return cleaned || "未命名画布";
}

/** 导出文件名：单个画布用「画布名-日期.zip」，多个用「画布导出-N个-日期.zip」（以前是时间戳+哈希，用户在下载目录里认不出） */
export function canvasExportFileName(projects: Pick<CanvasProject, "title">[], now = new Date()) {
    if (projects.length === 1) return `${safeCanvasFileTitle(projects[0].title)}-${dateToken(now)}.zip`;
    return `画布导出-${projects.length}个-${dateToken(now)}.zip`;
}

export async function exportCanvasProjects(projects: CanvasProject[], options: { onProgress?: (progress: CanvasExportProgress) => void; now?: Date } = {}): Promise<CanvasExportResult> {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const work = projects.map((project) => ({ project, keys: Array.from(collectStorageKeys(project, (key) => key.startsWith("permanent/") || key.startsWith("temporary/"))) }));
    const total = work.reduce((sum, item) => sum + item.keys.length, 0);
    let done = 0;
    let missingCount = 0;
    options.onProgress?.({ phase: "assets", done, total });
    const exportedProjects = await Promise.all(
        work.map(async ({ project, keys }) => {
            const files: CanvasExportAsset[] = [];
            await Promise.all(
                keys.map(async (storageKey) => {
                    try {
                        const blob = storageKey.includes("/images/") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                        if (!blob) {
                            missingCount += 1;
                            return;
                        }
                        const path = `projects/${project.id}/files/${safeExportFileName(storageKey)}.${exportFileExtension(blob.type, storageKey)}`;
                        files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
                        zipFiles.push({ name: path, data: blob });
                    } catch {
                        // 单个素材读不到不拖垮整个导出：计数后在完成提示里说明
                        missingCount += 1;
                    } finally {
                        done += 1;
                        options.onProgress?.({ phase: "assets", done, total });
                    }
                }),
            );
            return { project, files };
        }),
    );

    options.onProgress?.({ phase: "zip", done, total });
    const data: CanvasExportFile = { app: APP_EXPORT_ID, version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
    const zip = await createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    const fileName = canvasExportFileName(projects, options.now);
    saveAs(zip, fileName);
    return { fileName, assetCount: zipFiles.length, missingCount };
}

/** 进度文案（纯函数，便于测试） */
export function canvasExportProgressText(progress: CanvasExportProgress) {
    if (progress.phase === "zip") return "正在生成压缩包…";
    if (!progress.total) return "正在导出画布…";
    return `正在打包素材 ${progress.done}/${progress.total}…`;
}

/**
 * 带反馈的导出：开始就出加载提示并随进度更新，完成后提示文件名，失败给出原因。
 * 列表页卡片、列表批量导出、画布内菜单共用。
 */
export async function exportCanvasProjectsWithFeedback(message: ExportMessageApi, load: () => Promise<CanvasProject[]> | CanvasProject[], key = "canvas-export") {
    message.open({ key, type: "loading", content: "正在准备导出…", duration: 0 });
    try {
        const projects = await load();
        let lastText = "";
        const result = await exportCanvasProjects(projects, {
            onProgress: (progress) => {
                const text = canvasExportProgressText(progress);
                if (text === lastText) return;
                lastText = text;
                message.open({ key, type: "loading", content: text, duration: 0 });
            },
        });
        const missing = result.missingCount ? `，${result.missingCount} 个素材读取失败未包含` : "";
        message.open({ key, type: result.missingCount ? "warning" : "success", content: `已导出 ${result.fileName}（${result.assetCount} 个素材${missing}）`, duration: 4 });
        return result;
    } catch (error) {
        const described = describeCanvasError(error instanceof Error ? error.message : "");
        const content = described.category === "network" ? "导出失败：网络连接中断，请检查网络后重试" : described.raw && !described.hasDetails ? `导出失败：${described.raw}` : "导出失败，请稍后重试";
        message.open({ key, type: "error", content, duration: 5 });
        return null;
    }
}
