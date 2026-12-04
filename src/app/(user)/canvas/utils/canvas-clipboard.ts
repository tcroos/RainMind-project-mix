/**
 * 画布剪贴板判定：粘贴时以「系统剪贴板里实际是什么」为准。
 *
 * 复制节点时除了存进内部剪贴板，还会往系统剪贴板写一个带标记的文本（以及自定义 MIME）。
 * 粘贴时：
 * 1. 系统剪贴板里有文件（截图、拷贝的图片/视频/音频）→ 粘文件；
 * 2. 系统剪贴板里是本次复制节点写进去的标记 → 粘内部节点；
 * 3. 有其他文本 → 新建文本节点（说明用户复制节点之后又复制了别的文字）；
 * 4. 剪贴板什么都读不到、但内部有节点 → 粘内部节点（兜底，例如浏览器没写进系统剪贴板）。
 * 5. 剪贴板里是别的画布/别的标签页/刷新前复制的节点标记，而本页没有复制过节点 → "foreign-nodes"：
 *    节点数据只在复制时的那个页面里，这里粘不出来，要明确告诉用户原因（以前是静默无反应）。
 */

export const CANVAS_NODES_MIME = "application/x-rainmind-canvas-nodes";
const MARKER_PREFIX = "[RainMind 画布节点";

export function canvasClipboardMarkerText(token: string, count: number) {
    return `${MARKER_PREFIX} ×${count}] #${token}`;
}

/** 从系统剪贴板的自定义 MIME 或文本标记里读出复制节点时的 token。 */
export function readCanvasClipboardToken(customData: string | undefined | null, text: string | undefined | null) {
    const custom = customData?.trim();
    if (custom) return custom;
    const match = text?.trim().match(/^\[RainMind 画布节点 ×\d+\] #([\w-]+)$/);
    return match?.[1] || null;
}

type ClipboardFileSource = { files?: ArrayLike<File> | null; items?: ArrayLike<{ kind: string; getAsFile: () => File | null }> | null };

/** 剪贴板里的全部文件（优先 items，与 clipboardImageFiles 一致）。 */
export function clipboardFiles(source: ClipboardFileSource) {
    const itemFiles = Array.from(source.items || [])
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
    return itemFiles.length ? itemFiles : Array.from(source.files || []);
}

export type CanvasPasteSource = "files" | "nodes" | "foreign-nodes" | "text" | "none";

export function resolveCanvasPasteSource({ fileCount, clipboardToken, text, internalToken }: { fileCount: number; clipboardToken: string | null; text: string; internalToken: string | null }): CanvasPasteSource {
    if (fileCount > 0) return "files";
    if (internalToken && clipboardToken === internalToken) return "nodes";
    if (clipboardToken) return internalToken ? "nodes" : "foreign-nodes";
    if (text.trim()) return "text";
    return internalToken ? "nodes" : "none";
}

export const CANVAS_FOREIGN_NODES_PASTE_MESSAGE = "这些节点是在其他画布或刷新页面前复制的，暂不支持跨画布粘贴节点。请回到原画布粘贴；图片和视频可以先下载，再拖进这个画布。";

/** 画布支持的文件，用于提示文案（与 canvasFileKind / 上传入口的 accept 保持一致） */
export const CANVAS_SUPPORTED_FILE_HINT = "支持图片（PNG、JPG、WebP、GIF）、视频（MP4、WebM、MOV）和音频（MP3、WAV）";

/**
 * 拖入/粘贴了不支持的文件时的提示：说清是哪些文件、为什么不行、支持什么。
 * HEIC 单独说明（浏览器多半无法显示，需先转成 JPG/PNG）。
 */
export function canvasUnsupportedFilesMessage(files: Pick<File, "name" | "type">[], { partial = false }: { partial?: boolean } = {}) {
    if (!files.length) return null;
    const names = files.slice(0, 3).map((file) => file.name || "未命名文件");
    const list = `${names.join("、")}${files.length > 3 ? ` 等 ${files.length} 个文件` : ""}`;
    const heic = files.some((file) => /\.(heic|heif)$/i.test(file.name) || /image\/hei[cf]/i.test(file.type));
    const lead = partial ? `已跳过不支持的文件：${list}。` : `无法添加 ${list}：画布暂不支持这种文件。`;
    return `${lead}${heic ? "HEIC 照片请先转成 JPG 或 PNG。" : ""}${CANVAS_SUPPORTED_FILE_HINT}。`;
}

export type CanvasFileKind = "image" | "video" | "audio";

export function canvasFileKind(file: Pick<File, "type" | "name">): CanvasFileKind | null {
    const type = file.type.toLowerCase();
    if (type.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif|heic|heif)$/i.test(file.name)) return "image";
    if (type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(file.name)) return "video";
    if (type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name)) return "audio";
    return null;
}
