/**
 * 画布 Agent 的「看图」能力：判断文本模型能不能看图、把图片 / 视频关键帧变成模型能读到的输入。
 *
 * - 能力判断（agentModelSupportsVision）：渠道模型配置 supportsImageInput（模型级优先）> 环境变量
 *   AGENT_VISION_MODELS / AGENT_TEXT_ONLY_MODELS（逗号分隔的子串，命中即算）> 模型名推断。推断不出时按「能看」处理
 *   （保持原有行为：图片被上游拒绝时规划 / 复盘会退回纯文本）。明确不能看图时：不给 view 工具、不附图、复盘不评价画面。
 * - 取图（loadVisionImage）：data: 原样；站内 /api/ 地址带会话取回；http(s) 地址一律在服务端取回后内联为 base64
 *   （本地 / 内网 / 测试桩地址上游访问不到；外网地址也内联，避免上游取图失败让模型「凭空评价」），取图走出站安全检查。
 *   结果统一缩到长边 ≤1024px 的 JPEG。
 * - 视频关键帧（extractVideoKeyframes）：运行环境有 ffmpeg 时取首 / 中 / 尾三帧；没有 ffmpeg 或取帧失败时退回
 *   结果里的封面 / 海报图。
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SystemModelChannel } from "@/lib/auth/store-types";
import { resolveChannelModelConfig } from "@/lib/channel-protocol-registry";
import { normalizeModelId } from "@/lib/model-capability";

export const AGENT_VISION_IMAGE_MAX_EDGE = 1024;
/** 模型看不到图时，规划 / 复盘提示词里的统一说明。 */
export const AGENT_NO_VISION_NOTE = "你当前看不到任何图片或视频画面：不要描述、评价或猜测画面内容（构图、颜色、人物外观、动作等），只根据节点标题、提示词与文本判断。";
export const AGENT_VISION_MAX_FETCH_BYTES = 8_000_000;
export const AGENT_VISION_MAX_VIDEO_BYTES = 60_000_000;
export const AGENT_VISION_DEFAULT_KEYFRAMES = 3;

type VisionCandidate = { upstreamModel: string; channel?: Pick<SystemModelChannel, "advancedConfig"> };

/** 已知能看图的模型名（多模态）。 */
const VISION_MODEL_PATTERN =
    /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|gpt-5|(?:^|[-_/])o[34](?:$|[-_])|chatgpt-4o|claude-(?:3|sonnet|opus|haiku|4)|gemini|gemma-3|qwen[\d.]*-?vl|qwen-?vl|qvq|qwen[\d.]*-omni|glm-[\d.]+v|glm-4v|cogvlm|doubao.*(?:vision|seed-1\.[6-9])|(?:^|[-_/])(?:vl|vision|multimodal|omni)(?:$|[-_/])|-vl(?:$|[-_])|vision|pixtral|llava|internvl|minicpm-v|step-1v|step-1o|yi-vision|grok-(?:2-vision|4)|llama-4|llama-3\.2-(?:11|90)b-vision|mistral-(?:small|medium)-3/u;
/** 已知只能读文本的模型名。 */
const TEXT_ONLY_MODEL_PATTERN = /deepseek(?!.*(?:vl|vision|janus|ocr))|(?:^|[-_/])o1-mini|gpt-3\.5|text-davinci|(?:^|[-_/])qwq(?:$|[-_])|codestral/u;

export type AgentVisionSupport = { supported: boolean; source: "config" | "env" | "name" | "default" };

/** 文本模型能否接收图片输入。env 默认读 process.env，单测可注入。 */
export function agentModelVisionSupport(candidate: VisionCandidate | undefined, env: Record<string, string | undefined> = process.env): AgentVisionSupport {
    if (!candidate) return { supported: false, source: "default" };
    const advanced = candidate.channel?.advancedConfig;
    const modelConfig = advanced ? resolveChannelModelConfig(advanced, candidate.upstreamModel) : undefined;
    const configured = modelConfig?.supportsImageInput ?? advanced?.supportsImageInput;
    if (typeof configured === "boolean") return { supported: configured, source: "config" };
    const id = normalizeModelId(candidate.upstreamModel);
    const listed = (value: string | undefined) =>
        (value || "")
            .split(",")
            .map((item) => item.trim().toLowerCase())
            .filter(Boolean)
            .some((item) => id.includes(item));
    if (listed(env.AGENT_TEXT_ONLY_MODELS)) return { supported: false, source: "env" };
    if (listed(env.AGENT_VISION_MODELS)) return { supported: true, source: "env" };
    if (TEXT_ONLY_MODEL_PATTERN.test(id)) return { supported: false, source: "name" };
    if (VISION_MODEL_PATTERN.test(id)) return { supported: true, source: "name" };
    return { supported: true, source: "default" };
}

export function agentModelSupportsVision(candidate: VisionCandidate | undefined, env?: Record<string, string | undefined>) {
    return agentModelVisionSupport(candidate, env).supported;
}

export type VisionFetch = (url: string, init: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export type VisionLoaderDeps = {
    /** 站内 /api/ 地址取回（带会话 cookie）。 */
    fetchInternal?: VisionFetch;
    /** 站外 / 本地 http(s) 地址取回（默认走出站安全检查）。 */
    fetchExternal?: VisionFetch;
    /** 缩图；返回空串表示失败（该图不附）。 */
    downscale?: (dataUrl: string, maxEdge: number) => Promise<string>;
};

/**
 * 把图片地址变成模型能读到的输入：
 * - 公网 https 地址：上游能直接访问，原样返回（inline=true 时也取回内联）；
 * - data:：缩图后返回（缩图失败时原样返回）；
 * - 站内 /api/、http://、内网 / 本机 https（含本地测试桩）：服务端取回后内联为 data:image/jpeg;base64（≤1024px）。
 * 取不到 / 不是图片 / 过大时返回空串（该图不附）。
 */
export async function loadVisionImage(value: string, origin: string, cookie: string, deps: VisionLoaderDeps & { inline?: boolean } = {}): Promise<string> {
    const url = (value || "").trim();
    if (!url) return "";
    const downscale = deps.downscale || downscaleVisionDataUrl;
    if (/^data:image\//iu.test(url)) return url.length <= AGENT_VISION_MAX_FETCH_BYTES * 1.4 ? (await downscale(url, AGENT_VISION_IMAGE_MAX_EDGE)) || url : "";
    if (!deps.inline && isModelReachableUrl(url)) return url;
    const bytes = await fetchMediaBytes(url, origin, cookie, AGENT_VISION_MAX_FETCH_BYTES, deps, "image/");
    if (!bytes) return "";
    return (await downscale(`data:${bytes.contentType};base64,${bytes.buffer.toString("base64")}`, AGENT_VISION_IMAGE_MAX_EDGE)) || "";
}

/** 上游模型能直接访问的地址：https 且主机不是本机 / 内网 / 保留地址。 */
export function isModelReachableUrl(value: string) {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.protocol !== "https:") return false;
    const host = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && !host.includes(":")) return false;
    const version = isIP(host);
    if (version === 4) {
        const [a, b] = host.split(".").map(Number);
        return !(a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
    }
    if (version === 6) return !(host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80") || host === "::");
    return true;
}

/** 取回媒体字节：/api/ 走站内；http(s) 走出站。contentPrefix 限定 content-type（image/ 或 video/）。 */
export async function fetchMediaBytes(url: string, origin: string, cookie: string, maxBytes: number, deps: VisionLoaderDeps, contentPrefix: string) {
    try {
        let response: Response;
        if (url.startsWith("/api/")) {
            const fetchInternal = deps.fetchInternal || defaultInternalFetch;
            response = await fetchInternal(`${origin}${url}`, { headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(20_000) });
        } else if (/^https?:\/\//iu.test(url)) {
            const fetchExternal = deps.fetchExternal || defaultExternalFetch;
            response = await fetchExternal(url, { signal: AbortSignal.timeout(20_000) });
        } else return undefined;
        const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        const length = Number(response.headers.get("content-length") || 0);
        if (!response.ok || length > maxBytes) return undefined;
        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length || buffer.length > maxBytes) return undefined;
        const sniffed = sniffContentType(buffer);
        const type = contentType.startsWith(contentPrefix) ? contentType : sniffed?.startsWith(contentPrefix) ? sniffed : "";
        if (!type) return undefined;
        return { buffer, contentType: type };
    } catch {
        return undefined;
    }
}

function sniffContentType(buffer: Buffer) {
    if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
    if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    if (buffer.length >= 6 && buffer.toString("ascii", 0, 3) === "GIF") return "image/gif";
    if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp") return "video/mp4";
    if (buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return "video/webm";
    return undefined;
}

async function defaultInternalFetch(url: string, init: { headers?: Record<string, string>; signal?: AbortSignal }) {
    const { fetchInternalApi } = await import("@/lib/server/internal-origin");
    return fetchInternalApi(url, { ...init, cache: "no-store" });
}

async function defaultExternalFetch(url: string, init: { headers?: Record<string, string>; signal?: AbortSignal }) {
    const { fetchSafeOutbound } = await import("@/lib/server/safe-outbound-fetch");
    return fetchSafeOutbound(url, { ...init, cache: "no-store" });
}

export async function downscaleVisionDataUrl(dataUrl: string, maxEdge: number) {
    const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/iu.exec(dataUrl);
    if (!match) return "";
    try {
        const sharp = (await import("sharp")).default;
        const output = await sharp(Buffer.from(match[1], "base64"), { failOn: "none" })
            .rotate()
            .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 82 })
            .toBuffer();
        return `data:image/jpeg;base64,${output.toString("base64")}`;
    } catch {
        return "";
    }
}

/* ---------------------------------- 视频关键帧 ---------------------------------- */

export type KeyframeDeps = VisionLoaderDeps & {
    /** 是否有 ffmpeg（默认探测一次 PATH / FFMPEG_PATH）。 */
    ffmpegAvailable?: () => Promise<boolean>;
    /** 从本地视频文件取一帧（秒），返回 JPEG 字节；失败抛错。 */
    grabFrame?: (file: string, seconds: number) => Promise<Buffer>;
    /** 视频时长（秒）；取不到返回 undefined。 */
    probeDuration?: (file: string) => Promise<number | undefined>;
};

export type VideoKeyframes = { frames: string[]; source: "ffmpeg" | "poster" | "none" };

/**
 * 取视频关键帧：ffmpeg 可用时取首 / 中 / 尾（count 帧，均匀分布）；否则用封面 / 海报（posterUrls，按顺序取）。
 * fallbackSeconds：取不到时长时按任务秒数估算中段 / 尾段位置。
 */
export async function extractVideoKeyframes(input: { videoUrl?: string; posterUrls?: string[]; origin: string; cookie: string; count?: number; fallbackSeconds?: number }, deps: KeyframeDeps = {}): Promise<VideoKeyframes> {
    const count = Math.max(1, Math.min(6, input.count || AGENT_VISION_DEFAULT_KEYFRAMES));
    const available = await (deps.ffmpegAvailable || ffmpegAvailable)().catch(() => false);
    if (available && input.videoUrl) {
        const frames = await ffmpegKeyframes(input.videoUrl, input.origin, input.cookie, count, input.fallbackSeconds, deps).catch(() => []);
        if (frames.length) return { frames, source: "ffmpeg" };
    }
    const posters: string[] = [];
    for (const url of input.posterUrls || []) {
        if (posters.length >= count) break;
        const image = await loadVisionImage(url, input.origin, input.cookie, deps).catch(() => "");
        if (image) posters.push(image);
    }
    return posters.length ? { frames: posters, source: "poster" } : { frames: [], source: "none" };
}

/** 关键帧时间点：首帧（0.1s）、均匀分布的中间帧、尾帧（结尾前 0.2s）。 */
export function keyframeTimes(duration: number | undefined, count: number) {
    const total = duration && Number.isFinite(duration) && duration > 0.5 ? duration : 0;
    if (!total) return [0];
    if (count === 1) return [Math.min(0.1, total / 2)];
    const start = Math.min(0.1, total / 10);
    const end = Math.max(start, total - 0.2);
    return Array.from({ length: count }, (_, index) => Number((start + ((end - start) * index) / (count - 1)).toFixed(2)));
}

async function ffmpegKeyframes(videoUrl: string, origin: string, cookie: string, count: number, fallbackSeconds: number | undefined, deps: KeyframeDeps) {
    const bytes = await fetchMediaBytes(videoUrl, origin, cookie, AGENT_VISION_MAX_VIDEO_BYTES, deps, "video/");
    if (!bytes) return [];
    const dir = await mkdtemp(path.join(tmpdir(), "agent-keyframes-"));
    try {
        const file = path.join(dir, "input.bin");
        await writeFile(file, bytes.buffer);
        const duration = (await (deps.probeDuration || probeDuration)(file).catch(() => undefined)) || fallbackSeconds;
        const times = keyframeTimes(duration, count);
        const grab = deps.grabFrame || ((videoFile: string, seconds: number) => grabFrame(videoFile, seconds, dir));
        const downscale = deps.downscale || downscaleVisionDataUrl;
        const frames: string[] = [];
        for (const seconds of times) {
            const jpeg = await grab(file, seconds).catch(() => undefined);
            if (!jpeg?.length) continue;
            const image = await downscale(`data:image/jpeg;base64,${jpeg.toString("base64")}`, AGENT_VISION_IMAGE_MAX_EDGE);
            if (image) frames.push(image);
        }
        return frames;
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}

let ffmpegProbe: Promise<boolean> | undefined;

function ffmpegBinary() {
    return process.env.FFMPEG_PATH || "ffmpeg";
}

function ffprobeBinary() {
    return process.env.FFPROBE_PATH || "ffprobe";
}

/** 运行环境里有没有 ffmpeg（只探测一次）。AGENT_VISION_FFMPEG=0 强制关闭（走封面兜底）。 */
export function ffmpegAvailable() {
    if (process.env.AGENT_VISION_FFMPEG === "0") return Promise.resolve(false);
    ffmpegProbe ??= run(ffmpegBinary(), ["-version"], 5_000)
        .then((result) => result.code === 0)
        .catch(() => false);
    return ffmpegProbe;
}

async function probeDuration(file: string) {
    const result = await run(ffprobeBinary(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file], 10_000);
    const value = Number(result.stdout.toString("utf8").trim());
    return result.code === 0 && Number.isFinite(value) && value > 0 ? value : undefined;
}

async function grabFrame(file: string, seconds: number, dir: string) {
    const out = path.join(dir, `frame-${Math.round(seconds * 1000)}.jpg`);
    const result = await run(ffmpegBinary(), ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", "scale='min(1024,iw)':-2", "-q:v", "3", out], 20_000);
    if (result.code !== 0) throw new Error(`ffmpeg exited ${result.code}`);
    return readFile(out);
}

function run(command: string, args: string[], timeoutMs: number) {
    return new Promise<{ code: number | null; stdout: Buffer }>((resolve, reject) => {
        const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, stdout: Buffer.concat(chunks) });
        });
    });
}

/* ---------------------------------- 任务产物的视觉输入 ---------------------------------- */

export type TaskVisualItem = Record<string, unknown>;

/** 结果条目里最适合取回的地址：站内持久地址 > https > http > data:。 */
export function preferredMediaUrl(item: TaskVisualItem) {
    const candidates = [item.serverUrl, item.url, item.remoteUrl, item.dataUrl].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
    return candidates.find((value) => value.startsWith("/api/")) || candidates.find((value) => /^https:\/\//iu.test(value)) || candidates.find((value) => /^http:\/\//iu.test(value)) || candidates.find((value) => value.startsWith("data:")) || candidates[0];
}

export function posterUrls(item: TaskVisualItem) {
    return [item.coverUrl, item.posterUrl, item.thumbnailUrl, item.firstFrame].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
}
