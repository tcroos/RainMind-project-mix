"use client";

import { useEffect, useMemo, useState } from "react";

import type { CreativeAgentModelOption } from "@/components/agent/creative-agent-controls";
import type { AgentSkillWorkspace } from "@/lib/auth/store-types";
import { listAgentSkills, type AgentSkillSummary } from "@/services/api/agent-skills";
import { modelOptionLabel, selectableModelsByCapability, type AiConfig, useConfigStore } from "@/stores/use-config-store";
import { creativeModelProfileForLogicalModel } from "@/lib/creative-model-capabilities";

export function useCreativeAgentModels(capabilities: CreativeAgentModelOption["capability"][] = ["image", "video", "audio"]) {
    const config = useConfigStore((state) => state.config);
    const capabilityKey = capabilities.join(",");
    return useMemo(() => creativeAgentModelsFromConfig(config, capabilityKey.split(",") as CreativeAgentModelOption["capability"][]), [capabilityKey, config]);
}

export function creativeAgentModelsFromConfig(config: AiConfig, capabilities: CreativeAgentModelOption["capability"][] = ["image", "video", "audio"]) {
    // 基础：渠道已配的模型
    const base = Array.from(new Set(capabilities)).flatMap((capability) =>
        selectableModelsByCapability(config, capability).map((id) => ({ id, capability })),
    );
    // 兜底：后台 logicalModels 里已配置但渠道未配的模型也要展示，否则"官方原生"等档位会因没模型而消失
    const seen = new Set(base.map((item) => `${item.capability}:${item.id.toLowerCase()}`));
    // 只兜底后台已明确配置 tier 的模型（渠道没配的也要展示，否则档位 tab 消失）；
    // tier 未配置的模型不兜底——它不属于任何档位，不该出现在前端列表里。
    const extras = (config.logicalModels || []).filter((model) => {
        if (!model.capability || !capabilities.includes(model.capability as any)) return false;
        if (!model.tier) return false;
        return !seen.has(`${model.capability}:${model.id.toLowerCase()}`);
    }).map((model) => ({ id: model.id, capability: model.capability as any }));
    const merged = [...base, ...extras];
    return merged.map(({ id, capability }) => {
        const logicalModel = config.logicalModels.find((model) => model.id.toLowerCase() === id.toLowerCase());
        const capabilityProfile = creativeModelProfileForLogicalModel(logicalModel);
        return { id, name: modelOptionLabel(config, id), capability, ...(logicalModel?.tier ? { tier: logicalModel.tier } : {}), ...(capabilityProfile ? { capabilityProfile } : {}) };
    });
}

/**
 * Agent 规划（对话）模型候选：只有文本能力，所以不走 CreativeMediaCapability 类型。
 * 选择器只需要 id / name。
 */
export type CreativePlannerModelOption = { id: string; name: string; capability: "text" };

export function creativePlannerModelsFromConfig(config: AiConfig): CreativePlannerModelOption[] {
    return selectableModelsByCapability(config, "text").map((id) => ({ id, name: modelOptionLabel(config, id), capability: "text" as const }));
}

export function useCreativePlannerModels() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => creativePlannerModelsFromConfig(config), [config]);
}

export function useCreativeAgentOptions(workspace: AgentSkillWorkspace, capabilities: CreativeAgentModelOption["capability"][] = ["image", "video", "audio"]) {
    const [skills, setSkills] = useState<AgentSkillSummary[]>([]);
    const [skillsLoading, setSkillsLoading] = useState(true);
    const models = useCreativeAgentModels(capabilities);

    useEffect(() => {
        let active = true;
        setSkillsLoading(true);
        void listAgentSkills(workspace)
            .then((items) => {
                if (active) setSkills(items);
            })
            .catch(() => {
                if (active) setSkills([]);
            })
            .finally(() => {
                if (active) setSkillsLoading(false);
            });
        return () => {
            active = false;
        };
    }, [workspace]);

    return { skills, skillsLoading, models };
}
