"use client";

import { Modal, Popover } from "antd";
import { ChevronRight, ImagePlus } from "lucide-react";
import { useState, type ReactNode } from "react";

import { skillPresentation } from "@/lib/skill-presentation";
import { cn } from "@/lib/utils";
import type { AgentSkillSummary } from "@/services/api/agent-skills";

const WORKSPACE_LABELS: Record<string, string> = { image: "图片", video: "视频", canvas: "画布", drama: "短剧" };

function SkillCover({ skill, className }: { skill: AgentSkillSummary; className?: string }) {
    const cover = skillPresentation(skill).cover;
    if (cover) return <img src={cover} alt="" className={cn("size-full object-cover", className)} />;
    return (
        <span
            className={cn(
                "grid size-full place-items-center bg-[radial-gradient(circle_at_30%_20%,rgba(246,177,129,0.55),transparent_60%),linear-gradient(135deg,#fff3e8,#f3ecff)] text-[40px] font-semibold text-[var(--brand-600)] dark:bg-[linear-gradient(135deg,#2b1f17,#1f1d2b)]",
                className,
            )}
        >
            {Array.from(skill.name)[0]}
        </span>
    );
}

function SkillTags({ skill }: { skill: AgentSkillSummary }) {
    const workspaces = skill.workspaces || [];
    if (!workspaces.length && !skill.requiresReference) return null;
    return (
        <span className="flex flex-wrap gap-1">
            {workspaces.map((workspace) => (
                <span key={workspace} className="rounded-md bg-[var(--surface-inset)] px-1.5 py-0.5 text-[11px] text-[var(--ink-2)]">
                    {WORKSPACE_LABELS[workspace] || workspace}
                </span>
            ))}
            {skill.requiresReference ? (
                <span className="inline-flex items-center gap-0.5 rounded-md bg-[var(--brand-soft)] px-1.5 py-0.5 text-[11px] text-[var(--brand-600)]">
                    <ImagePlus className="size-3" /> 需上传参考图
                </span>
            ) : null}
        </span>
    );
}

/** 首页快捷 Skill：悬浮出「图片 + 简介」，点「简介」再看完整详情弹窗。 */
export function SkillHoverPreview({ skill, onUse, children }: { skill: AgentSkillSummary; onUse?: () => void; children: ReactNode }) {
    const [detailOpen, setDetailOpen] = useState(false);
    const [hoverOpen, setHoverOpen] = useState(false);
    const presentation = skillPresentation(skill);
    const summary = presentation.tagline || skill.description;

    const preview = (
        <div data-testid="create-skill-preview" className="w-[232px] overflow-hidden rounded-xl bg-[var(--surface-panel)] text-left">
            <div className="relative aspect-[16/10] overflow-hidden">
                <SkillCover skill={skill} />
            </div>
            <div className="p-3">
                <p className="text-[13.5px] font-semibold text-[var(--ink-1)]">{skill.name}</p>
                <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-[var(--ink-3)]">{summary}</p>
                <div className="mt-2 flex justify-end">
                    <button
                        type="button"
                        onClick={() => {
                            setHoverOpen(false);
                            setDetailOpen(true);
                        }}
                        className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--brand-600)] transition-opacity hover:opacity-80"
                    >
                        简介 <ChevronRight className="size-3.5" />
                    </button>
                </div>
            </div>
        </div>
    );

    return (
        <>
            <Popover
                content={preview}
                open={hoverOpen}
                onOpenChange={setHoverOpen}
                trigger="hover"
                placement="bottom"
                arrow={false}
                mouseEnterDelay={0.12}
                rootClassName="create-skill-hover"
                styles={{ container: { padding: 0, overflow: "hidden", borderRadius: 14 } }}
            >
                {children}
            </Popover>
            <Modal
                open={detailOpen}
                onCancel={() => setDetailOpen(false)}
                footer={null}
                centered
                width="min(92vw, 720px)"
                destroyOnHidden
                title={null}
                styles={{ container: { padding: 0, overflow: "hidden", borderRadius: 20 }, body: { padding: 0, maxHeight: "82vh", overflow: "auto" } }}
            >
                <div data-testid="create-skill-detail">
                    <div className="relative aspect-[21/9] overflow-hidden">
                        <SkillCover skill={skill} />
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/55 to-transparent" />
                        <h2 className="absolute bottom-4 left-6 text-[24px] font-semibold text-white drop-shadow">{skill.name}</h2>
                    </div>
                    <div className="space-y-3 p-6">
                        {presentation.tagline ? <p className="text-[15px] font-medium text-[var(--ink-1)]">{presentation.tagline}</p> : null}
                        <p className="text-[13.5px] leading-6 text-[var(--ink-2)]">{skill.description}</p>
                        <SkillTags skill={skill} />
                        <div className="rounded-xl bg-[var(--surface-soft)] p-4">
                            <p className="text-[12px] font-medium text-[var(--ink-3)]">怎么写需求</p>
                            <p className="mt-1 text-[13.5px] leading-6 text-[var(--ink-1)]">{presentation.placeholder}</p>
                            {presentation.example ? (
                                <>
                                    <p className="mt-3 text-[12px] font-medium text-[var(--ink-3)]">示例</p>
                                    <p className="mt-1 text-[13.5px] leading-6 text-[var(--ink-2)]">{presentation.example}</p>
                                </>
                            ) : null}
                        </div>
                        {skill.keywords?.length ? (
                            <p className="text-[12px] leading-5 text-[var(--ink-3)]">在 Agent 里提到这些词也会自动用上它：{skill.keywords.slice(0, 8).join("、")}</p>
                        ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 border-t border-[var(--hairline)] px-6 py-4">
                        {skill.sourceUrl ? (
                            <a href={skill.sourceUrl} target="_blank" rel="noreferrer noopener" className="text-[12px] text-[var(--ink-3)] transition-colors hover:text-[var(--ink-1)]">
                                来源{skill.license ? ` · ${skill.license}` : ""}
                            </a>
                        ) : null}
                        <button
                            type="button"
                            onClick={() => {
                                setDetailOpen(false);
                                onUse?.();
                            }}
                            className="ml-auto inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--ink-1)] px-5 text-[14px] font-medium text-[var(--surface-canvas)] transition-opacity hover:opacity-85"
                        >
                            添加技能
                        </button>
                    </div>
                </div>
            </Modal>
        </>
    );
}
