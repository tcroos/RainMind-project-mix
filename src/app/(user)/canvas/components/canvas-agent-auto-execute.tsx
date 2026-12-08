"use client";

import { useState } from "react";
import { Popover, Switch } from "antd";
import { Zap } from "lucide-react";

import type { CreativeRunRiskPolicy } from "@/lib/creative-runtime-contract";
import { cn } from "@/lib/utils";
import { CANVAS_AGENT_AUTO_POINTS_PRESETS, canvasAgentRiskPolicy, canvasAgentRiskPolicyLabel, updateCanvasAgentRiskPolicy } from "./canvas-agent-risk-policy";

const BRAND = "#e2671f";

/**
 * 输入框工具行里的「自动执行」开关（每个对话各自保存）：打开后计价生成合计不超过阈值时直接开始，不再弹报价确认；
 * 删除 / 覆盖你自己的节点始终要确认。
 */
export function CanvasAgentAutoExecute({ policy, onChange, disabled = false }: { policy?: CreativeRunRiskPolicy; onChange: (policy: CreativeRunRiskPolicy) => void; disabled?: boolean }) {
    const [open, setOpen] = useState(false);
    const value = canvasAgentRiskPolicy(policy);
    const [custom, setCustom] = useState("");
    const commitCustom = () => {
        const points = Number(custom);
        if (custom.trim() && Number.isFinite(points)) onChange(updateCanvasAgentRiskPolicy(value, { maxAutoPoints: points }));
        setCustom("");
    };
    const content = (
        <div className="w-[260px] text-[12.5px] leading-5" data-agent-auto-execute-panel>
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="font-medium">自动执行</div>
                    <div className="text-[11.5px] text-[#6b7480]">本对话里，报价不超过阈值的生成直接开始</div>
                </div>
                <Switch size="small" checked={value.autoExecuteCostly} onChange={(checked) => onChange(updateCanvasAgentRiskPolicy(value, { autoExecuteCostly: checked }))} aria-label="自动执行计价生成" data-agent-auto-execute-switch />
            </div>
            <div className={cn("mt-3", !value.autoExecuteCostly && "opacity-50")}>
                <div className="mb-1.5 text-[11.5px] text-[#6b7480]">单次合计不超过</div>
                <div className="flex flex-wrap items-center gap-1.5">
                    {CANVAS_AGENT_AUTO_POINTS_PRESETS.map((points) => (
                        <button
                            key={points}
                            type="button"
                            disabled={!value.autoExecuteCostly}
                            data-agent-auto-points={points}
                            className="rounded-md border px-2 py-0.5 text-[12px] tabular-nums transition disabled:cursor-not-allowed"
                            style={value.maxAutoPoints === points ? { borderColor: BRAND, color: BRAND, background: "rgba(226,103,31,.08)" } : { borderColor: "#dce3e8" }}
                            onClick={() => onChange(updateCanvasAgentRiskPolicy(value, { maxAutoPoints: points }))}
                        >
                            {points} 点
                        </button>
                    ))}
                    <input
                        inputMode="numeric"
                        disabled={!value.autoExecuteCostly}
                        value={custom}
                        placeholder={CANVAS_AGENT_AUTO_POINTS_PRESETS.includes(value.maxAutoPoints as (typeof CANVAS_AGENT_AUTO_POINTS_PRESETS)[number]) ? "自定义" : String(value.maxAutoPoints)}
                        onChange={(event) => setCustom(event.target.value.replace(/[^\d]/gu, "").slice(0, 4))}
                        onBlur={commitCustom}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") commitCustom();
                        }}
                        className="h-6 w-16 rounded-md border border-[#dce3e8] bg-transparent px-1.5 text-[12px] tabular-nums outline-none focus:border-[#e2671f]"
                        aria-label="自定义阈值（点）"
                    />
                </div>
            </div>
            <p className="mt-3 border-t border-[#eef1f3] pt-2 text-[11.5px] text-[#6b7480]">删除节点、覆盖你自己的节点内容始终会先请你确认。</p>
        </div>
    );
    return (
        <Popover content={content} trigger="click" placement="topLeft" open={open && !disabled} onOpenChange={(next) => setOpen(next)} arrow={false}>
            <button
                type="button"
                title={value.autoExecuteCostly ? `自动执行：报价不超过 ${value.maxAutoPoints} 点直接开始` : "自动执行（已关闭）"}
                disabled={disabled}
                data-agent-auto-execute={value.autoExecuteCostly ? "on" : "off"}
                aria-pressed={value.autoExecuteCostly}
                aria-label={value.autoExecuteCostly ? `自动执行已开启，阈值 ${value.maxAutoPoints} 点` : "自动执行已关闭"}
                className={cn(
                    "inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-lg border px-1.5 text-[12px] tabular-nums transition disabled:opacity-50",
                    value.autoExecuteCostly ? "border-[#f3c3a3] bg-[#fff4ec] text-[#c2551a] dark:border-[#6b3a1d] dark:bg-[#3a2416] dark:text-[#f0a46e]" : "border-[#dce3e8] bg-[#f7f9fa] text-[#54616d] hover:bg-[#f1f4f6] dark:border-[#3b444d] dark:bg-[#242a30] dark:text-[#b5bec7]",
                )}
            >
                <Zap className="size-4 shrink-0" fill={value.autoExecuteCostly ? "currentColor" : "none"} aria-hidden="true" />
                {value.autoExecuteCostly ? <span>{canvasAgentRiskPolicyLabel(value)}</span> : null}
            </button>
        </Popover>
    );
}
