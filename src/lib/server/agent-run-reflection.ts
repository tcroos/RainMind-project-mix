/**
 * 画布 Agent 执行后的「复盘发言」：任务全部完成后再调用一次文本模型，让它看到真实产物（文本原文、图片缩略到 ≤1024px），
 * 用对话口吻流式说出做了什么、一句诚实的自评，并给出 2–3 个可点击的下一步建议。
 *
 * - 只在画布入口、且 AGENT_REFLECTION !== "0" 时启用；失败一律静默回退到原有完成文案（调用方处理）。
 * - 计费：同一个规划文本模型、独立的计费幂等键 agent-reflection（图片被拒时纯文本重试用 agent-reflection-text-only）；
 *   上游返回无效结构由 onInvalidResponse 当场退回；拿到结果但内容不可用（空消息 / 解析失败）时由这里退回；
 *   调用方在发言没能落库（run 已被取消 / 接管）时调用 refund 退回。
 * - 事件：run.reflection.started → run.agent.text（id=reflection，流式增量）→ run.reflection.completed { suggestions } |
 *   run.reflection.failed（前端据此撤掉已显示的半截发言）。
 */
import { refundUserPoints } from "@/lib/auth/store";
import type { getAuthSettings } from "@/lib/auth/store";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { maintenanceWorkerContextHeaders } from "@/lib/server/maintenance-auth";
import { rankTextPlanningCandidates, requestStructuredText, type PlanningMessage, type TextPlanningCandidate } from "@/lib/server/text-planning-runtime";
import { GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import type { AgentFunctionCallResult } from "./agent-function-call";
import { taskResultItems } from "./agent-run-execution-helpers";
import { resultSummary } from "./agent-run-messages";
import type { AgentRun } from "./agent-run-store";
import { createPlanningEventSink, type PlanningEvent } from "./agent-planning-events";
import { AGENT_NO_VISION_NOTE, agentModelSupportsVision, extractVideoKeyframes, loadVisionImage, posterUrls, preferredMediaUrl } from "./agent-vision";
import { selfCheckRedoSuggestions } from "./agent-run-self-check";
import { hasSystemAiCharge, readSystemAiBilling, systemAiBillingHeaders, systemAiIdempotencyKey } from "./system-ai-billing";

export const AGENT_REFLECTION_TEXT_ID = "reflection";
export const AGENT_REFLECTION_MAX_IMAGES = 6;
/** 每个视频任务最多附几张关键帧（首 / 中 / 尾）。 */
export const AGENT_REFLECTION_FRAMES_PER_VIDEO = 3;
export const AGENT_REFLECTION_IMAGE_MAX_EDGE = 1024;

/** AGENT_REFLECTION=0 关闭；单测环境默认关闭（AGENT_REFLECTION=1 打开），避免既有执行器用例多出一次模型调用。 */
export function agentReflectionEnabled(env: Record<string, string | undefined> = process.env) {
    if (env.AGENT_REFLECTION === "0") return false;
    return !env.VITEST || env.AGENT_REFLECTION === "1";
}

export type AgentReflection = { message: string; suggestions: string[]; call: AgentFunctionCallResult; model: string };

export const agentReflectionTool = {
    name: "write_reflection",
    description: "创作任务全部完成后，对用户说的收尾发言：做了什么、一句诚实的自评、下一步建议。",
    parameters: {
        type: "object",
        additionalProperties: false,
        required: ["message", "suggestions"],
        properties: {
            message: { type: "string", description: "直接对用户说的话（中文，2–4 句，不超过 160 字）：先说做了什么，再用一两句诚实地评价结果（好的地方与不足），不要列出下一步建议。" },
            suggestions: {
                type: "array",
                minItems: 2,
                maxItems: 3,
                items: { type: "string", description: "用户可以直接发给你的下一步指令，祈使句，8–24 字，例如「把猫换成侧脸构图再画一张」。" },
            },
        },
    },
};

const REFLECTION_SYSTEM_PROMPT = [
    "你是画布创作 Agent。刚才你按计划在画布上完成了下面这些创作任务，现在对用户做一次简短的收尾发言。",
    "要求：",
    "1. message 用第一人称、口语化的中文直接对用户说话，总共 2–4 句、不超过 160 字：一句说明做了什么，再用一两句诚实、具体地评价（附了图片就说出构图、风格、与需求契合度上真实的优缺点；没附图片就只评价需求与文本，不要提「看不到图片」，也不要编造画面细节）。",
    "2. 不要复述任务清单、不要写「已完成 N 个任务」这类模板话，不要提及计费、模型名、内部字段。",
    "3. suggestions 给 2–3 条用户可以一键发送的下一步指令，要具体、可执行、和这次的产物直接相关，每条不超过 20 字。",
    "4. 标注「未附图」的结果你没有看到画面：只能评价需求与提示词，绝不能描述它的构图、颜色或人物外观。",
].join("\n");

/** 模型看不到图片时追加在系统提示末尾。 */
export const REFLECTION_NO_VISION_PROMPT = `重要：${AGENT_NO_VISION_NOTE}评价只针对需求理解、提示词与文本结果。提到风格、颜色、构图时只能说成「我在提示词里要求了…」，不要写「画面是…」「区分很清楚」「效果不错」这类对成图的断言；最后一句提醒用户自己看一下成图是否符合预期。`;

type Settings = Awaited<ReturnType<typeof getAuthSettings>>;

export type AgentReflectionDeps = {
    request?: typeof requestStructuredText;
    refund?: (userId: string, model: string, call: Pick<AgentFunctionCallResult, "pointsCost" | "pointsRecordId">) => Promise<unknown>;
    loadImage?: (url: string) => Promise<string>;
    /** 视频关键帧（data: 图片）；默认 ffmpeg 取首 / 中 / 尾，取不到用封面。 */
    loadVideoFrames?: (videoUrl: string | undefined, posters: string[], seconds?: number) => Promise<string[]>;
    /** 覆盖模型看图能力判断（单测用）。 */
    visionSupported?: boolean;
};

/**
 * 运行复盘发言。返回 undefined 表示没有发言（关闭 / 没有可评价的产物 / 调用失败），调用方用原有完成文案。
 * emit：落库一条 run 事件（调用方保证只在本执行器仍持有 run 时写入）。
 */
export async function runAgentReflection(
    input: { run: AgentRun; origin: string; cookie: string; settings: Settings; emit: (event: PlanningEvent) => Promise<unknown>; signal?: AbortSignal },
    deps: AgentReflectionDeps = {},
): Promise<AgentReflection | undefined> {
    const { run } = input;
    if (!agentReflectionEnabled() || run.surface !== "canvas") return undefined;
    const completed = run.tasks.filter((task) => task.status === "completed");
    if (!completed.length) return undefined;
    const model = input.settings.defaultModels.textModel;
    const candidates = model ? rankTextPlanningCandidates(resolveLogicalModelCandidates(input.settings, "text", model).map((candidate) => ({ ...candidate, channelId: candidate.channel.id }))) : [];
    const candidate = candidates[0];
    if (!model || !candidate) return undefined;
    const request = deps.request || requestStructuredText;
    const refund = deps.refund || refundReflectionCall;
    const sink = createPlanningEventSink({ emit: input.emit, secrets: [REFLECTION_SYSTEM_PROMPT] });
    // 看图门控：模型不能看图时不取图、不附图，系统提示明确禁止评价画面（避免凭空描述）。
    const visionSupported = deps.visionSupported ?? agentModelSupportsVision(candidate);
    const { text, images } = await reflectionInput(run, input.origin, input.cookie, deps.loadImage, { visionSupported, loadVideoFrames: deps.loadVideoFrames });
    const systemPrompt = visionSupported ? REFLECTION_SYSTEM_PROMPT : `${REFLECTION_SYSTEM_PROMPT}\n${REFLECTION_NO_VISION_PROMPT}`;
    const messages: PlanningMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: text, ...(images.length ? { images } : {}) },
    ];
    let streamed = false;
    try {
        await sink.event({ type: "run.reflection.started" });
        const attempt = async (useImages: boolean, scope: string) => {
            const streamer = createJsonStringFieldStreamer("message", (delta) => {
                streamed = true;
                sink.text(AGENT_REFLECTION_TEXT_ID, delta);
            });
            const key = systemAiIdempotencyKey(scope, run.userId, run.id, candidate.channel.id, candidate.upstreamModel);
            const call = await request({
                origin: input.origin,
                cookie: input.cookie,
                candidate,
                messages: useImages ? messages : messages.map(({ images: _images, ...message }) => message),
                tool: agentReflectionTool,
                headers: reflectionHeaders(input.cookie, model, key, candidate),
                signal: input.signal,
                allowRepair: false,
                stream: true,
                onArgumentsDelta: (delta) => streamer.push(delta),
                onInvalidResponse: async (headers) => {
                    const billing = readSystemAiBilling(headers);
                    if (hasSystemAiCharge(billing)) await refund(run.userId, model, billing);
                },
            });
            return { arguments: call.arguments, protocol: call.protocol, elapsedMs: call.elapsedMs, transport: call.transport, ...(call.usage ? { usage: call.usage } : {}), ...readSystemAiBilling(call.headers) } as AgentFunctionCallResult;
        };
        let call: AgentFunctionCallResult;
        try {
            call = await attempt(images.length > 0, "agent-reflection");
        } catch (error) {
            // 渠道不认图片输入：纯文本再试一次（此时还没有任何正文流出）。
            if (!images.length || streamed || input.signal?.aborted || error instanceof GenerationSubmissionUncertainError) throw error;
            call = await attempt(false, "agent-reflection-text-only");
        }
        const parsed = parseAgentReflection(call.arguments);
        if (!parsed) {
            await refund(run.userId, model, call).catch((error: unknown) => console.error("Agent reflection refund failed", error instanceof Error ? error.message : error));
            throw new Error("复盘发言内容不可用");
        }
        // 自检没通过的镜头：重画建议放在最前面（一键发送即走原有的重画路径）。
        const suggestions = mergeSuggestions(selfCheckRedoSuggestions(run), parsed.suggestions);
        await sink.event({ type: "run.reflection.completed", data: { suggestions } });
        await sink.flush();
        return { ...parsed, suggestions, call, model };
    } catch (error) {
        console.warn("Agent reflection skipped", error instanceof Error ? error.message : error);
        await sink.event({ type: "run.reflection.failed" }).catch(() => undefined);
        await sink.flush().catch(() => undefined);
        return undefined;
    } finally {
        sink.close();
    }
}

export async function refundReflectionCall(userId: string, model: string, call: Pick<AgentFunctionCallResult, "pointsCost" | "pointsRecordId">) {
    if (hasSystemAiCharge(call)) await refundUserPoints(userId, model, call.pointsCost!, "text", 1, undefined, call.pointsRecordId, undefined, { detachedFromTask: true });
}

function reflectionHeaders(cookie: string, model: string, key: string, candidate: TextPlanningCandidate) {
    const headers = new Headers({ "Content-Type": "application/json", "Idempotency-Key": key, "X-Client-Request-Id": key, ...systemAiBillingHeaders(model, key, candidate.upstreamModel) });
    const workerHeaders = maintenanceWorkerContextHeaders(cookie);
    if (workerHeaders) Object.entries(workerHeaders).forEach(([name, value]) => headers.set(name, value));
    else if (cookie) headers.set("cookie", cookie);
    return headers;
}

function mergeSuggestions(first: string[], rest: string[]) {
    return [...first, ...rest].filter((item, index, list) => item && list.indexOf(item) === index).slice(0, 3);
}

/**
 * 复盘输入：用户原话、计划回复、每项任务（文本给原文，图片按顺序附图，视频附关键帧，音频只给描述）。
 * visionSupported=false：一张图都不取，图片 / 视频只给提示词。
 */
export async function reflectionInput(
    run: AgentRun,
    origin: string,
    cookie: string,
    loadImage?: (url: string) => Promise<string>,
    options: { visionSupported?: boolean; loadVideoFrames?: AgentReflectionDeps["loadVideoFrames"] } = {},
) {
    const visionSupported = options.visionSupported !== false;
    const images: string[] = [];
    const lines: string[] = [];
    let index = 0;
    for (const task of run.tasks) {
        index += 1;
        const head = `${index}. 「${task.title}」（${TYPE_LABELS[task.type] || task.type}，${task.status === "completed" ? "已完成" : task.status === "failed" ? `失败：${(task.error || "").slice(0, 120)}` : task.status}）`;
        if (task.status !== "completed") {
            lines.push(head);
            continue;
        }
        if (task.type === "text") {
            lines.push(`${head}\n结果原文：\n${resultSummary(task.result).slice(0, 1500)}`);
            continue;
        }
        if (!visionSupported && (task.type === "image" || task.type === "video")) {
            lines.push(`${head}\n（未附图）生成提示：${promptExcerpt(task.prompt)}${task.seconds ? `；时长 ${task.seconds} 秒` : ""}`);
            continue;
        }
        if (task.type === "video") {
            const room = Math.min(AGENT_REFLECTION_FRAMES_PER_VIDEO, AGENT_REFLECTION_MAX_IMAGES - images.length);
            const item = taskResultItems(task.result)[0];
            const frames =
                room > 0 && item
                    ? await Promise.resolve()
                          .then(() => (options.loadVideoFrames ? options.loadVideoFrames(preferredMediaUrl(item), posterUrls(item), task.seconds) : extractVideoKeyframes({ videoUrl: preferredMediaUrl(item), posterUrls: posterUrls(item), origin, cookie, fallbackSeconds: task.seconds }).then((result) => result.frames)))
                          .catch(() => [] as string[])
                    : [];
            const shown = frames.slice(0, Math.max(0, room));
            const from = images.length + 1;
            images.push(...shown);
            const detail = `${task.seconds ? `；时长 ${task.seconds} 秒` : ""}${task.ratio ? `；画幅 ${task.ratio}` : ""}`;
            lines.push(shown.length ? `${head}\n对应附图第 ${from}${shown.length > 1 ? `–${from + shown.length - 1}` : ""} 张（视频关键帧，按时间顺序）。生成提示：${promptExcerpt(task.prompt)}${detail}` : `${head}\n（未附图）生成提示：${promptExcerpt(task.prompt)}${detail}`);
            continue;
        }
        if (task.type === "image") {
            const urls = reflectionImageUrls(task.result).slice(0, Math.max(0, AGENT_REFLECTION_MAX_IMAGES - images.length));
            const loaded: string[] = [];
            for (const url of urls) {
                const image = await Promise.resolve()
                    .then(() => (loadImage ? loadImage(url) : loadVisionImage(url, origin, cookie, { inline: true })))
                    .catch(() => "");
                if (image) loaded.push(image);
            }
            const from = images.length + 1;
            images.push(...loaded);
            lines.push(loaded.length ? `${head}\n对应附图第 ${from}${loaded.length > 1 ? `–${from + loaded.length - 1}` : ""} 张。生成提示：${promptExcerpt(task.prompt)}` : `${head}\n（未附图）生成提示：${promptExcerpt(task.prompt)}`);
            continue;
        }
        lines.push(`${head}\n生成提示：${promptExcerpt(task.prompt)}${task.seconds ? `；时长 ${task.seconds} 秒` : ""}${task.ratio ? `；画幅 ${task.ratio}` : ""}`);
    }
    const reply = run.pendingCanvasPlan?.reply || "";
    const selfCheck = selfCheckIssueLines(run);
    const steered = steeredIntentLines(run);
    const text = [`用户的要求：${(run.publicPrompt || run.prompt).slice(0, 1500)}`, steered, reply ? `你之前对用户说的计划：${reply.slice(0, 600)}` : "", `任务与结果：\n${lines.join("\n\n")}`, selfCheck ? `完成后的看图自检发现：\n${selfCheck}\n请在评价里如实提到这些问题。` : "", images.length ? `共附上 ${images.length} 张结果图片，顺序与上面的编号一致。` : ""].filter(Boolean).join("\n\n");
    return { text, images };
}

/** 结果图地址：优先站内持久地址（/api/…），其次 https、http（本地 / 测试桩，取回后内联）、data:。 */
export function reflectionImageUrls(result: unknown) {
    return taskResultItems(result).flatMap((item) => {
        const preferred = preferredMediaUrl(item);
        return preferred ? [preferred] : [];
    });
}

/**
 * 规划中途的插话（已被规划读到的）：最初的要求可能已被改掉（例如「改成竖版」「不要猫了」），
 * 复盘必须按插话修正后的最终意图评价，而不是按最初那句话。
 */
export function steeredIntentLines(run: Pick<AgentRun, "steers">) {
    const applied = (run.steers || []).filter((steer) => steer.appliedAt && steer.text.trim()).slice(-5);
    if (!applied.length) return "";
    return [`用户在规划过程中追加或修改了要求（按时间顺序，后面的覆盖前面的，也覆盖上面最初的要求）：`, ...applied.map((steer, index) => `${index + 1}. ${steer.text.trim().slice(0, 300)}`), "评价时以这些修改后的最终意图为准，不要按被改掉的旧要求评价。"].join("\n");
}

function selfCheckIssueLines(run: AgentRun) {
    return run.tasks
        .flatMap((task, index) => (task.selfCheck?.status === "failed" ? task.selfCheck.issues.slice(0, 2).map((issue) => `- 第 ${index + 1} 项「${task.title}」：${issue}`) : []))
        .slice(0, 6)
        .join("\n");
}

const TYPE_LABELS: Record<string, string> = { text: "文本", image: "图片", video: "视频", audio: "音频" };

function promptExcerpt(prompt: string | undefined) {
    const text = (prompt || "").split("\n\n")[0].trim();
    return text.length > 200 ? `${text.slice(0, 200)}…` : text || "（无）";
}

/** 取结果图并缩到长边 ≤1024px（JPEG），减少上游输入体积；任何异常返回空串（该图不附）。 */
export async function loadReflectionImage(url: string, origin: string, cookie: string) {
    const { normalizeReviewImage } = await import("./creative-review-service");
    const normalized = await normalizeReviewImage(url, origin, cookie);
    if (!normalized.startsWith("data:image/")) return normalized;
    return downscaleImageDataUrl(normalized, AGENT_REFLECTION_IMAGE_MAX_EDGE);
}

export async function downscaleImageDataUrl(dataUrl: string, maxEdge: number) {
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

export function parseAgentReflection(argumentsText: string): { message: string; suggestions: string[] } | undefined {
    let value: unknown;
    try {
        value = JSON.parse(argumentsText);
    } catch {
        return undefined;
    }
    const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const message = typeof record.message === "string" ? record.message.trim() : "";
    if (!message) return undefined;
    const suggestions = (Array.isArray(record.suggestions) ? record.suggestions : [])
        .map((item) => (typeof item === "string" ? item.replace(/\s+/gu, " ").trim() : ""))
        .filter((item) => item.length >= 2)
        .map((item) => (Array.from(item).length > 40 ? `${Array.from(item).slice(0, 40).join("")}…` : item))
        .filter((item, position, list) => list.indexOf(item) === position)
        .slice(0, 3);
    return { message: message.slice(0, 2000), suggestions };
}

/**
 * 从流式到达的 JSON 文本里，把某个字符串字段的值边到达边解码吐出（处理跨块的转义与 \uXXXX）。
 * 只取第一个出现在顶层附近的同名键；其它字段忽略。
 */
export function createJsonStringFieldStreamer(field: string, emit: (delta: string) => void) {
    const key = `"${field}"`;
    let buffer = "";
    let state: "seek" | "colon" | "open" | "value" | "done" = "seek";
    let position = 0;
    return {
        push(chunk: string) {
            if (!chunk || state === "done") return;
            buffer += chunk;
            let out = "";
            while (position < buffer.length) {
                if (state === "seek") {
                    const found = buffer.indexOf(key, position);
                    if (found < 0) {
                        position = Math.max(position, buffer.length - key.length);
                        break;
                    }
                    position = found + key.length;
                    state = "colon";
                    continue;
                }
                const char = buffer[position];
                if (state === "colon") {
                    if (char === ":") state = "open";
                    else if (!/\s/u.test(char)) state = "seek";
                    position += 1;
                    continue;
                }
                if (state === "open") {
                    if (char === '"') state = "value";
                    else if (!/\s/u.test(char)) state = "seek";
                    position += 1;
                    continue;
                }
                if (char === '"') {
                    state = "done";
                    position += 1;
                    break;
                }
                if (char !== "\\") {
                    out += char;
                    position += 1;
                    continue;
                }
                const next = buffer[position + 1];
                if (next === undefined) break;
                if (next === "u") {
                    const hex = buffer.slice(position + 2, position + 6);
                    if (hex.length < 4) break;
                    const code = Number.parseInt(hex, 16);
                    if (Number.isFinite(code)) out += String.fromCharCode(code);
                    position += 6;
                    continue;
                }
                out += ESCAPES[next] ?? next;
                position += 2;
            }
            if (out) emit(out);
        },
    };
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "", b: "", f: "", '"': '"', "\\": "\\", "/": "/" };
