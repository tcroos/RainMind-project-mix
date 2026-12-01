/**
 * 「没有可用模型」的面向用户文案（前后端共用）。
 *
 * 以前服务端直接把运维信息（「后台尚未配置可用的默认文本模型」「该档位暂无模型，可在后台 → 逻辑模型挂载」）
 * 抛给普通用户。现在统一：用户只看到能理解的一句话；原始的运维信息只进服务端日志，
 * 管理员在前端额外看到一个去后台的链接。
 */
export type ModelKind = "text" | "image" | "video" | "audio";

const KIND_LABEL: Record<ModelKind, string> = { text: "文本", image: "图片", video: "视频", audio: "音频" };

export const MODEL_UNAVAILABLE_TITLE = "暂时没有可用的模型";
export const MODEL_UNAVAILABLE_HINT = "请稍后再试或联系管理员";
/** 管理员配置模型渠道 / 逻辑模型的入口 */
export const MODEL_ADMIN_HREF = "/admin";
export const MODEL_ADMIN_LINK_LABEL = "去后台配置模型";

export function modelUnavailableMessage(kind?: ModelKind) {
    return `暂时没有可用的${kind ? KIND_LABEL[kind] : ""}模型，${MODEL_UNAVAILABLE_HINT}`;
}

/** 新旧两种说法都认：历史会话里还存着旧的后台用语 */
const MODEL_UNAVAILABLE_PATTERN = /暂时没有可用的(?:文本|图片|视频|音频)?模型|后台(?:尚未配置|没有)可用的默认(?:文本|图片|视频|音频)?模型|该档位暂无模型|请联系管理员在后台配置(?:可用模型渠道|渠道和模型)|没有可用的文本模型渠道/;

export function isModelUnavailableMessage(text: unknown) {
    return typeof text === "string" && MODEL_UNAVAILABLE_PATTERN.test(text);
}

/** 把历史上的后台用语换成用户语言；不是这类消息则原样返回 */
export function userFacingModelMessage(text: string) {
    if (!isModelUnavailableMessage(text)) return text;
    const kind = (Object.keys(KIND_LABEL) as ModelKind[]).find((key) => text.includes(`${KIND_LABEL[key]}模型`));
    return modelUnavailableMessage(kind);
}

/**
 * 服务端：没有可用模型时抛这个错误。message 是给用户看的；adminDetail 保留原始运维信息并写入日志。
 */
export class ModelUnavailableError extends Error {
    readonly code = "MODEL_UNAVAILABLE";
    readonly adminDetail: string;

    constructor(kind: ModelKind | undefined, adminDetail: string) {
        super(modelUnavailableMessage(kind));
        this.name = "ModelUnavailableError";
        this.adminDetail = adminDetail;
        logModelUnavailable(adminDetail);
    }
}

export function logModelUnavailable(adminDetail: string) {
    console.warn(`[model-unavailable] ${adminDetail}`);
}
