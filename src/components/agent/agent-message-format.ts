const TECHNICAL_ERROR_PATTERN = /\{\s*"error"|request id|new_api_error|convert_request_failed|not available|backend-(?:anon|api)\/conversation failed|<!doctype\s+html|<html\b|\bnginx\b/i;
const ACTIONABLE_ERROR_PATTERN = /积分不足|余额不足|请先登录|登录(?:状态)?(?:已)?失效|没有权限|无权访问|请求过于频繁|内容(?:不符合|未通过).*审核|当前渠道无法读取站内参考素材|参考素材暂时无法提交/;
import { isModelUnavailableMessage, userFacingModelMessage } from "@/lib/model-availability";
import { relayRequestBodyError } from "@/lib/relay-request-error";

export function friendlyAgentError(value: unknown, fallback = "Agent 暂时无法完成这次任务，请切换模型或稍后重试。") {
    const relayError = relayRequestBodyError(value);
    if (relayError) return relayError;
    const message = value instanceof Error ? value.message : typeof value === "string" ? value : "";
    const agentSpecific = agentSpecificError(extractErrorMessage(message));
    if (agentSpecific) return agentSpecific;
    const actionable = actionableErrorMessage(message);
    if (actionable) return actionable;
    const classified = classifiedTechnicalError(message);
    if (classified) return classified;
    if (!message) return fallback;
    if (isModelUnavailableMessage(message)) return userFacingModelMessage(message);
    if (/任务依赖无法继续执行/.test(message)) return "部分创作任务未能完成，请调整需求后重试。";
    return message;
}

export function formatAgentMessageText(text: string) {
    if (isErrorPayload(text)) {
        const agentSpecific = agentSpecificError(extractErrorMessage(text));
        if (agentSpecific) return agentSpecific;
        const actionable = actionableErrorMessage(text);
        if (actionable) return actionable;
        const classified = classifiedTechnicalError(text);
        if (classified) return classified;
    }
    const legacyTextResult = text.match(/^已完成 1 个创作任务。\s*「[^」]+」已完成：\s*\*\*(.+?)\*\*/s);
    if (legacyTextResult?.[1]) return legacyTextResult[1].trim();
    if (/^正在执行任务 task-[^（]+（第 \d+ 次）…?$/.test(text.trim())) return "正在执行创作任务…";
    if (text.trim() === "任务依赖无法继续执行") return "部分创作任务未能完成，请调整需求后重试。";
    if (text.trim() === "创作计划与后台生成任务已全部完成。") return "创作任务已完成。";
    if (isModelUnavailableMessage(text) && text.length <= 80) return userFacingModelMessage(text.trim());
    const planningBoundary = ["\n\n我的选择：", "\n\n已安排 "].map((value) => text.indexOf(value)).filter((index) => index >= 0);
    const visibleText = planningBoundary.length ? text.slice(0, Math.min(...planningBoundary)) : text;
    return formatAgentArtifactText(visibleText)
        .split("\n")
        .filter((line) => !/^「[^」]+」已生成(?:并返回画布)?。$/.test(line.trim()))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export function formatAgentArtifactText(value: string) {
    if (!/:::writing\{[^}\r\n]*\}/.test(value)) return value.trim();
    return value
        .replace(/:::writing\{[^}\r\n]*\}([\s\S]*?):::/g, "$1")
        .replace(/:::writing\{[^}\r\n]*\}[ \t]*(?:\r?\n)?/g, "")
        .replace(/(?:\r?\n)?[ \t]*:::[ \t]*$/g, "")
        .trim();
}

export const AGENT_PLAN_INVALID_MESSAGE = "Agent 这次没能整理出可执行的创作计划，请重试或换个说法。";
export const AGENT_RUN_INTERRUPTED_MESSAGE = "这次运行中断了，请重试。";

/**
 * 先于「渠道/参数」通用规则判断的 Agent 自身错误。
 * 例如「模型返回的任务参数无效」是 Agent 计划校验失败，不是渠道拒绝了请求参数；
 * 「图片尺寸参数无效」「视频计费参数无效」是本地参数问题，原文就能看懂，不能改写成「渠道拒绝了请求参数，请管理员…」。
 */
function agentSpecificError(message: string) {
    const text = message.trim();
    if (!text) return "";
    if (/^模型返回的[^，。；\n]{0,12}(?:无效|不完整|格式不对)/.test(text)) return AGENT_PLAN_INVALID_MESSAGE;
    if (/任务租约已失效|旧执行器不能提交/.test(text)) return AGENT_RUN_INTERRUPTED_MESSAGE;
    if (/^(?:图片|视频|音频)?(?:尺寸|计费|画幅|比例|时长|分辨率)参数无效/.test(text) && text.length <= 40) return text;
    return "";
}

function isErrorPayload(value: string) {
    const text = value.trim();
    return text.startsWith("{") || /^(?:<!doctype\s+html|<html\b)/i.test(text);
}

function actionableErrorMessage(value: string) {
    const text = value.trim();
    if (!text.startsWith("{")) return normalizeActionableError(text);
    try {
        const payload = JSON.parse(text) as Record<string, unknown>;
        const error = payload.error;
        const response = payload.response && typeof payload.response === "object" ? (payload.response as Record<string, unknown>) : undefined;
        const responseError = response?.error;
        const candidates = [payload.msg, payload.message, error, objectMessage(error), response?.msg, responseError, objectMessage(responseError)];
        return candidates.map((candidate) => (typeof candidate === "string" ? normalizeActionableError(candidate.trim()) : "")).find(Boolean) || normalizeActionableError(text);
    } catch {
        return "";
    }
}

function classifiedTechnicalError(value: string) {
    const message = extractErrorMessage(value);
    if (!message) return "";
    const relayError = relayRequestBodyError(value);
    if (relayError) return relayError;
    if (/积分不足|余额不足/.test(message)) return "积分不足";
    if (/status\s*[=:]\s*(401|403)|unauthorized|forbidden|鉴权失败|api\s*key|密钥/i.test(message)) return "当前渠道鉴权失败，请管理员检查 API Key 和模型权限。";
    if (/status\s*[=:]\s*429|rate.?limit|限流|请求过于频繁/i.test(message)) return "请求过于频繁，请稍后重试。";
    if (/timeout|timed\s*out|超时|响应超时/i.test(message)) return "模型响应超时，请稍后重试。";
    if (/network|fetch failed|econn|enotfound|dns|证书|连接失败|无法连接|服务器网络/i.test(message)) return "模型服务连接失败，请稍后重试。";
    if (/status\s*[=:]\s*4\d{2}|invalid|unsupported|参数(?:错误|无效|不支持)|请求参数/i.test(message)) return "当前请求参数不被模型支持，请检查模型与生成参数。";
    if (/status\s*[=:]\s*5\d{2}|not available|convert_request_failed|backend-(?:anon|api)\/conversation failed|<!doctype\s+html|<html\b|\bnginx\b|request id|new_api_error/i.test(message)) {
        return "当前模型暂不可用，请切换模型或稍后重试。";
    }
    return TECHNICAL_ERROR_PATTERN.test(value) ? "当前模型暂不可用，请切换模型或稍后重试。" : "";
}

function extractErrorMessage(value: string) {
    const text = value.trim();
    if (!text) return "";
    if (!text.startsWith("{")) return text;
    try {
        const payload = JSON.parse(text) as Record<string, unknown>;
        const error = payload.error;
        const response = payload.response && typeof payload.response === "object" ? (payload.response as Record<string, unknown>) : undefined;
        const responseError = response?.error;
        return [payload.msg, payload.message, error, objectMessage(error), response?.msg, responseError, objectMessage(responseError)].map((candidate) => (typeof candidate === "string" ? candidate.trim() : "")).find(Boolean) || text;
    } catch {
        return text;
    }
}

function objectMessage(value: unknown) {
    return value && typeof value === "object" && typeof (value as { message?: unknown }).message === "string" ? String((value as { message: string }).message) : "";
}

function normalizeActionableError(message: string) {
    if (/积分不足|余额不足/.test(message)) return "积分不足";
    if (/must use application\/json|requires? application\/json|content[- ]type[^\n]*application\/json/i.test(message)) return "当前视频模型的接口配置有误，暂时无法生成，请换一个模型或联系管理员。";
    if (/\b(?:unauthorized|forbidden|permission denied)\b|未授权|权限不足|无权调用/i.test(message)) return "当前渠道拒绝了请求，请管理员检查 API Key 和模型权限。";
    if (/\b(?:invalid|unsupported) (?:request|parameter|field|argument)\b|参数(?:错误|无效|不支持)|不支持的参数/i.test(message)) return "当前渠道拒绝了请求参数，请管理员核对所选协议与模型能力。";
    return ACTIONABLE_ERROR_PATTERN.test(message) ? message : "";
}
