/**
 * 画布里的错误文案：把上游/后端/浏览器给出的原始错误归类成用户能看懂、知道下一步怎么做的一句话。
 *
 * 原始信息不丢：`raw` 原样保留，界面上收进「详情 / 复制错误信息」里，方便反馈给管理员。
 * 节点里持久化的 `errorDetails` 仍是原始文本（由后端/生成流程写入），只在显示时映射。
 */

export type CanvasUserErrorCategory =
    | "network"
    | "insufficient_points"
    | "moderation"
    | "timeout"
    | "reference"
    | "rate_limit"
    | "model_unavailable"
    | "submission_unknown"
    | "upstream"
    | "invalid_input"
    | "unknown";

export type CanvasUserError = {
    category: CanvasUserErrorCategory;
    /** 给用户看的一句话（已经包含下一步建议） */
    message: string;
    /** 原始错误文本；与 message 相同或为空时没有必要展示详情 */
    raw: string;
    /** 原始信息和用户文案不同，值得放进「详情」 */
    hasDetails: boolean;
};

export const CANVAS_USER_ERROR_MESSAGES: Record<CanvasUserErrorCategory, string> = {
    network: "网络连接中断，请检查网络后重试",
    insufficient_points: "积分不足，充值后可以重新生成",
    moderation: "内容未通过安全审核，请调整提示词或参考图后重试",
    timeout: "生成超时，请稍后重试",
    reference: "参考图读取失败，请重新上传参考图后重试",
    rate_limit: "当前使用人数较多，请稍后重试",
    model_unavailable: "当前模型暂不可用，请换个模型或联系管理员",
    submission_unknown: "暂时无法确认这次是否已提交成功。为避免重复扣费，系统没有自动重试，可以点「检查状态」再次确认",
    upstream: "模型服务这次没有生成成功，可以重试；多次失败请换个模型",
    invalid_input: "生成参数不被当前模型支持，请调整尺寸、时长等设置或换个模型",
    unknown: "生成没有成功，请重试",
};

type Rule = { category: CanvasUserErrorCategory; pattern: RegExp };

/* 顺序有意义：越具体越靠前（例如「参考图读取超时」算参考图问题；「上游提交结果不确定」不能落进通用上游错误） */
const RULES: Rule[] = [
    { category: "submission_unknown", pattern: /上游提交结果不确定|提交结果(?:未知|不确定)|没有保存上游任务\s*ID|无法安全追回|未取得可查询的任务\s*ID/i },
    { category: "insufficient_points", pattern: /积分不足|余额不足|insufficient[_\s-]*(?:points|balance|credit|quota)|quota[_\s-]*exceeded/i },
    { category: "moderation", pattern: /审核未通过|未通过.{0,6}审核|内容(?:政策|安全)|违规|敏感(?:内容|词)|content[_\s-]*(?:policy|filter|moderation)|moderation|safety[_\s-]*system|\bnsfw\b|flagged/i },
    { category: "network", pattern: /failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected|net::err|网络已断开|网络连接(?:失败|中断|异常)|网络异常/i },
    { category: "reference", pattern: /参考(?:图|图片|素材|视频|音频)[^。；]{0,12}(?:读取|上传|下载|格式|丢失|无法|不正确|失败|过大)|读取参考素材失败|reference[_\s-]*(?:image)?[_\s-]*(?:fetch|read|download)/i },
    { category: "timeout", pattern: /超时|timed?\s*out|timeout|deadline exceeded|长时间未更新/i },
    { category: "rate_limit", pattern: /请求过于频繁|并发上限|限流|rate[_\s-]*limit|too many requests|\b429\b/i },
    { category: "model_unavailable", pattern: /模型暂不可用|渠道.{0,6}(?:不可用|无法连接|鉴权)|channel_config_invalid|鉴权失败|unauthori[sz]ed|forbidden|api\s*key|\b40[13]\b|model[_\s-]*not[_\s-]*found|not available|no available channel/i },
    { category: "invalid_input", pattern: /(?:尺寸|画幅|比例|时长|分辨率|计费)参数无效|不支持的(?:尺寸|比例|时长|分辨率)|unsupported[_\s-]*(?:size|resolution|duration|aspect)/i },
    { category: "upstream", pattern: /上游|upstream|provider|\(\s*[45]\d{2}\s*\)|\bstatus\s*[=:]?\s*[45]\d{2}\b|\bHTTP\s*[45]\d{2}\b|bad gateway|service unavailable|internal server error|mock .* failure|<!doctype|<html|nginx|生成渠道/i },
];

/** 看起来是给开发看的：英文/代码/接口字样、ID、状态码、内部术语 */
function looksTechnical(text: string) {
    if (/[{}<>]|https?:\/\/|\b[A-Za-z_]+(?:Error|Exception)\b|\b[a-z]+_[a-z_]+\b|\b[0-9a-f]{8}-[0-9a-f]{4}-|TaskID|任务\s*ID|租约|执行器|fence|status|HTTP|API/i.test(text)) return true;
    const latin = (text.match(/[A-Za-z]/g) || []).length;
    const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    return latin > cjk;
}

export function classifyCanvasError(raw: string | undefined | null): CanvasUserErrorCategory {
    const text = (raw || "").trim();
    if (!text) return "unknown";
    return RULES.find((rule) => rule.pattern.test(text))?.category || "unknown";
}

/**
 * 用户文案。已经是用户语言、而且比分类文案更具体的中文原文（例如「参考素材过大，生成未开始。请减少参考图数量或压缩后重试。」）直接展示；
 * 其余按分类给固定文案。
 */
export function describeCanvasError(raw: string | undefined | null, fallback = CANVAS_USER_ERROR_MESSAGES.unknown): CanvasUserError {
    const text = (raw || "").trim();
    const category = classifyCanvasError(text);
    let message: string;
    if (!text) message = fallback;
    else if (category === "submission_unknown" || category === "network" || category === "upstream" || category === "model_unavailable") message = CANVAS_USER_ERROR_MESSAGES[category];
    else if (!looksTechnical(text) && text.length <= 80) message = text;
    else message = category === "unknown" ? fallback : CANVAS_USER_ERROR_MESSAGES[category];
    return { category, message, raw: text, hasDetails: Boolean(text) && text !== message };
}

export const CANVAS_REVIEW_DEFAULT_MESSAGE = "正在核对这次生成的结果，系统不会重复提交或重复扣费。可以点「检查状态」查看最新进展";

/**
 * 「结果待确认」节点的说明。这里的原因不是失败，不能套用失败文案；
 * 带后端术语（上游、任务 ID…）或英文的原因收进详情，节点上给统一说明。
 */
export function describeCanvasReviewReason(raw: string | undefined | null): CanvasUserError {
    const text = (raw || "").trim();
    const category = classifyCanvasError(text);
    let message: string;
    if (category === "submission_unknown") message = CANVAS_USER_ERROR_MESSAGES.submission_unknown;
    else if (text && !looksTechnical(text) && !/上游|任务\s*ID|自动重试/i.test(text) && text.length <= 80) message = text;
    else message = CANVAS_REVIEW_DEFAULT_MESSAGE;
    return { category, message, raw: text, hasDetails: Boolean(text) && text !== message };
}

/** 复制到剪贴板的错误信息：用户文案 + 原始错误 + 任务 ID，方便反馈 */
export function canvasErrorReportText(error: CanvasUserError, taskId?: string) {
    return [`问题：${error.message}`, error.raw && error.raw !== error.message ? `原始信息：${error.raw}` : "", taskId ? `任务 ID：${taskId}` : "", `时间：${new Date().toLocaleString("zh-CN")}`].filter(Boolean).join("\n");
}

/**
 * 一批图片生成结束后的提示。只有一张时不说「全部」；同一批的提示用固定 key，重复触发只会替换、不会叠两条。
 */
export function canvasBatchFailureNotice(total: number, failed: number, succeeded: number, firstError?: string) {
    const reason = firstError ? describeCanvasError(firstError).message : "";
    if (!failed) return null;
    if (total <= 1) return reason ? `图片生成失败：${reason}` : "图片生成失败";
    if (succeeded > 0) return `${failed} 张图片生成失败，其余 ${succeeded} 张已完成`;
    return reason ? `${failed} 张图片都没有生成成功：${reason}` : `${failed} 张图片都没有生成成功`;
}
