export type RegistrationPolicy = {
    mode: "off" | "observe" | "enforce";
    allowed: string[];
    blocked: string[];
    guard?: SignupGuard;
};

export type SignupGuard = {
    mode: "off" | "observe" | "enforce";
    ipPerHour: number;
    devicePerDay: number;
    cooldownMinutes: number;
};

export const defaultSignupGuard: SignupGuard = {
    mode: "off", ipPerHour: 3, devicePerDay: 2, cooldownMinutes: 30,
};

export const defaultRegistrationPolicy: RegistrationPolicy = {
    mode: "off",
    allowed: ["qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "139.com", "189.cn", "88.com", "sina.com", "sohu.com", "gmail.com", "outlook.com", "hotmail.com", "live.com", "icloud.com", "yahoo.com"],
    blocked: ["euploading.com"],
};

export function cleanDomains(input: unknown): string[] {
    if (!Array.isArray(input) || input.length > 128) throw new Error("每个列表最多可填写 128 个域名");
    const values = new Set<string>();
    for (const item of input) {
        const domain = typeof item === "string" ? item.trim().toLowerCase() : "";
        if (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
            throw new Error("请输入完整的邮箱域名，例如 qq.com。不支持通配符、邮箱地址或网址");
        }
        values.add(domain);
    }
    return [...values];
}

export function parseRegistrationPolicy(raw: unknown): RegistrationPolicy {
    if (!raw || typeof raw !== "object") throw new Error("邮箱规则格式错误");
    const { mode, allowed, blocked, guard } = raw as RegistrationPolicy;
    if (mode !== "off" && mode !== "observe" && mode !== "enforce") throw new Error("请选择有效的注册模式");
    const policy: RegistrationPolicy = { mode, allowed: cleanDomains(allowed), blocked: cleanDomains(blocked) };
    if (!policy.allowed.length) throw new Error("请至少保留一个允许的邮箱域名");
    if (policy.allowed.some(d => policy.blocked.includes(d))) throw new Error("相同域名不能同时允许和禁止");
    if (guard !== undefined) {
        if (!guard || !["off","observe","enforce"].includes(guard.mode)) throw new Error("请选择有效的人机验证模式");
        const { ipPerHour, devicePerDay, cooldownMinutes } = guard;
        if (![ipPerHour, devicePerDay, cooldownMinutes].every(v => Number.isSafeInteger(v) && v > 0) ||
            ipPerHour > 100 || devicePerDay > 100 || cooldownMinutes > 1440) throw new Error("注册阈值须为 1 到 100，冷却时间须为 1 到 1440 分钟");
        policy.guard = { mode: guard.mode, ipPerHour, devicePerDay, cooldownMinutes };
    }
    return policy;
}

export function registrationDecision(policy: RegistrationPolicy, email: string) {
    if (policy.mode === "off") return "allow";
    const parts = email.trim().toLowerCase().split("@");
    const domain = parts[1];
    const permitted = parts.length === 2 && !!parts[0] && !/\s/.test(parts[0]) &&
        !!domain && !policy.blocked.includes(domain) && policy.allowed.includes(domain);
    return permitted ? "allow" : policy.mode === "observe" ? "observe" : "reject";
}
