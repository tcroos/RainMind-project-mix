import { signupSchema, signupSiteKey } from "./signup-guard";
import { AuthInputError } from "@/lib/auth/store-foundation";
import { defaultRegistrationPolicy, parseRegistrationPolicy, registrationDecision, type RegistrationPolicy } from "@/lib/registration-policy";
import { isPostgresDatabaseEnabled, postgresQuery, withPostgresTransaction, type QueryExecutor } from "@/lib/server/database";

export type PolicyVersion = { revision: number; policy: RegistrationPolicy };
const initial: PolicyVersion = { revision: 0, policy: defaultRegistrationPolicy };

export async function getRegistrationPolicy(db: QueryExecutor = { query: postgresQuery }): Promise<PolicyVersion> {
    if (!isPostgresDatabaseEnabled()) return initial;
    const check = await db.query("SELECT to_regclass('public.vozeb_pro_registration_policy') IS NOT NULL AS ready");
    if (!check.rows[0]?.ready) return initial;
    const records = await db.query<{ revision: number; policy: unknown }>(
        "SELECT revision,policy FROM public.vozeb_pro_registration_policy ORDER BY revision DESC LIMIT 5"
    );
    for (const record of records.rows) {
        try {
            return { revision: records.rows[0].revision, policy: parseRegistrationPolicy(record.policy) };
        } catch {
            console.error("Invalid registration policy revision", record.revision);
        }
    }
    if (records.rows.length) throw new AuthInputError("注册验证暂时不可用，请稍后再试", 503);
    return initial;
}

export async function saveRegistrationPolicy(policy: RegistrationPolicy, revision: number, operator: string) {
    if (!isPostgresDatabaseEnabled()) throw new AuthInputError("邮箱策略需要 PostgreSQL", 400);
    return withPostgresTransaction(async db => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('rainmind.registration-policy'))");
        await db.query("CREATE TABLE IF NOT EXISTS public.vozeb_pro_registration_policy (revision integer PRIMARY KEY, policy jsonb NOT NULL, changed_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())");
        const latest = await getRegistrationPolicy(db);
        if (revision !== latest.revision) throw new AuthInputError("规则已被更新，请刷新后重试", 409);
        if (!policy.guard && latest.policy.guard) policy = { ...policy, guard: latest.policy.guard };
        if (policy.guard && policy.guard.mode !== "off") {
            signupSiteKey();
            for (const sql of signupSchema.split(";")) if (sql.trim()) await db.query(sql);
        }
        if (policy.mode === "enforce" || policy.guard?.mode === "enforce") {
            const settings = await db.query("SELECT email_registration_enabled FROM app_settings LIMIT 1");
            if (!settings.rows[0]?.email_registration_enabled) throw new AuthInputError("请先启用邮箱注册并保存系统设置");
        }
        const next = revision + 1;
        await db.query("INSERT INTO public.vozeb_pro_registration_policy(revision,policy,changed_by) VALUES ($1,$2::jsonb,$3)", [next, JSON.stringify(policy), operator]);
        return { revision: next, policy };
    });
}

export async function checkSignupEmail(db: QueryExecutor, email: string, stage: "code" | "signup") {
    const { policy, revision } = await getRegistrationPolicy(db);
    const result = registrationDecision(policy, email);
    if (result === "allow") return policy.guard;
    console.info("Registration email policy", { revision, stage, result });
    if (result === "reject") {
        throw new AuthInputError("暂不支持该邮箱注册。请使用以下邮箱或联系管理员申请开通：" + policy.allowed.slice(0, 16).join("、"), 403);
    }
    return policy.guard;
}
