"use client";

import { ArrowUpRight, Check, ImageIcon, Sparkles, Video } from "lucide-react";

import { cn } from "@/lib/utils";
import styles from "./creative-image-presets.module.css";

const IMAGE_PRESETS = [
    {
        key: "neon-portrait",
        prompt: "霓虹桃红长发的成年女性回眸，明黄到亮橙的渐变背景。竖幅三分之二侧身特写，黑色露背礼服和缎面长手套，三角金耳饰与红唇。发丝向左扬起，用硬朗墨线、赛璐珞阴影和分层高光表现发束及黑色缎面的反射，日系漫画封面感，高饱和撞色，无文字。",
    },
    {
        key: "rose-editorial",
        prompt: "红玫瑰花丛中的复古金发时装人像，柔粉色影棚背景。成熟女性侧身跪坐回看镜头，金色大波浪、红唇、红色玫瑰花瓣雕塑感礼服，搭配红色网袜和漆皮高跟鞋。用巨大的深红玫瑰做前景框架，中央人像清晰，正面柔光、细腻皮肤与天鹅绒花瓣质感，竖幅时装杂志摄影，无文字。",
    },
    {
        key: "coastal-summer",
        prompt: "海风吹起红发带，一位背着鲜花帆布包的少女侧望海湾。深蓝水手领、奶白上衣、深色长裙，深棕色辫子随风摆动，手握一枝白雏菊。山坡下依次展开绿野、红瓦村庄和弯曲海岸，青蓝天空里有奶黄色积云。复古动画手绘线条，柔和纸张颗粒，蓝绿与暖黄的夏日配色，竖构图，无文字。",
    },
    {
        key: "garden-sculpture",
        prompt: "浓密绿叶里站着一个粉蓝条纹的方块头雕塑，双臂交叉，头轻轻倾向一侧。阳光从左上穿过叶片，在雕塑与前景叶子上落下柠黄光斑，深青绿树林压低背景。用刮刀厚涂表现粗粝油彩、清晰的堆叠笔触和粉蓝条纹起伏，竖幅半身构图，超现实花园肖像，无文字。",
    },
] as const;

/** 新对话的空状态：给几个具体到能直接出片的例子，避免整屏只剩一个输入框。 */
const SUGGESTIONS = [
    "生成一张 3:4 的产品主图，白底、柔光，突出质感",
    "做一条 15 秒短视频：城市夜景，慢推镜，配轻快电子乐",
    "写一份 6 个镜头的短剧分镜，都市情感题材",
    "把这句文案改成小红书口播风格：今天也要好好生活",
] as const;

/**
 * 三张斜叠封面：左「人像 / 短剧」、中「产品图」、右「夜景视频」，
 * 正好对应产品能产出的三类东西。图放在 public 里，不走接口，
 * 不依赖作品广场有没有内容，首屏就不会空着。
 */
const COVERS = [
    { key: "portrait", src: "/empty-cover-1.jpg", alt: "人像短剧示例" },
    { key: "product", src: "/empty-cover-2.jpg", alt: "产品图示例" },
    { key: "motion", src: "/empty-cover-3.jpg", alt: "夜景视频示例" },
] as const;

const PLACEMENTS = [
    "left-0 top-6 h-[118px] w-[88px] -rotate-[14deg]",
    "left-1/2 top-0 h-[140px] w-[104px] -translate-x-1/2",
    "right-0 top-7 h-[112px] w-[84px] rotate-[14deg]",
] as const;

export function CreativeEmptyChat({
    siteTitle,
    generationMode,
    draft,
    onPick,
}: {
    siteTitle: string;
    generationMode?: "image" | "video";
    draft: string;
    onPick: (prompt: string) => void;
}) {
    if (generationMode) {
        const ModeIcon = generationMode === "video" ? Video : ImageIcon;
        return (
            <div className="mx-auto flex min-h-full w-full max-w-[920px] flex-col items-center justify-center gap-4 px-5 pb-9 pt-14 sm:gap-6 sm:px-8 sm:pt-10" data-testid="creative-empty-chat">
                <h2 className="flex items-center justify-center gap-2.5 text-center text-[clamp(1.45rem,3.55vw,2.7rem)] font-semibold leading-tight tracking-[-0.04em]">
                    <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-[var(--brand-soft)] text-[var(--brand-600)] sm:size-10"><ModeIcon className="size-4 sm:size-5" aria-hidden /></span>
                    <span>用 <span className="font-[Courgette,serif] text-[var(--brand-600)]">{siteTitle}</span> 生成{generationMode === "video" ? "视频" : "图片"}</span>
                </h2>
                <div className={styles.deck} aria-label="创作提示词预设">
                    {IMAGE_PRESETS.map(({ key, prompt }) => {
                        const excerpt = [...prompt].slice(0, 34).join("");
                        const selected = draft === prompt;
                        return (
                            <button
                                key={key}
                                type="button"
                                className={styles.card}
                                data-selected={selected || undefined}
                                aria-label={`${selected ? "已填入" : "填入提示词"}：${excerpt}`}
                                title={`${excerpt}…`}
                                onClick={() => onPick(prompt)}
                            >
                                <img src={`/create-presets/${key}.webp`} className={styles.image} alt="" decoding="async" />
                                <span className={styles.caption}>
                                    <span className={styles.excerpt}>{excerpt}…</span>
                                    {selected ? <Check className="size-4 shrink-0" aria-hidden /> : <ArrowUpRight className="size-4 shrink-0" aria-hidden />}
                                </span>
                            </button>
                        );
                    })}
                </div>
                <p className="text-center text-xs leading-5 text-[var(--ink-3)]" role="status">
                    {IMAGE_PRESETS.some(({ prompt }) => prompt === draft) ? "提示词已填入，可继续编辑" : "点击卡片填入提示词"}
                </p>
            </div>
        );
    }

    return (
        <div className="mx-auto flex w-full max-w-[760px] flex-col items-center px-4 pb-8 pt-10 sm:pt-[8vh]" data-testid="creative-empty-chat">
            <div className="relative h-[148px] w-[270px] shrink-0" aria-hidden="true">
                {COVERS.map((cover, index) => (
                    <figure
                        key={cover.key}
                        className={cn(
                            "absolute overflow-hidden rounded-lg border border-black/5 bg-[var(--surface-inset)] shadow-[0_12px_26px_-14px_rgba(20,20,24,0.45)] dark:border-white/10",
                            PLACEMENTS[index],
                        )}
                    >
                        <img src={cover.src} alt={cover.alt} className="size-full object-cover" loading="lazy" decoding="async" />
                    </figure>
                ))}
            </div>

            <h2 className="mt-7 text-center text-[22px] font-semibold leading-snug tracking-[-0.01em] text-[var(--ink-1)] sm:text-[26px]">
                和 {siteTitle} 一起，把想法变成作品
            </h2>
            <p className="mt-2 text-center text-[13px] text-[var(--ink-3)]">从一个想法开始，也可以直接点下面的例子</p>

            <div className="mt-6 flex w-full flex-col items-stretch gap-2 sm:items-center">
                {SUGGESTIONS.map((item) => (
                    <button
                        key={item}
                        type="button"
                        onClick={() => onPick(item)}
                        className="group inline-flex items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface-panel)] px-4 py-2.5 text-left text-[13px] leading-5 text-[var(--ink-2)] shadow-[0_1px_2px_rgba(17,17,19,0.04)] transition hover:border-[var(--brand-500)]/50 hover:bg-[var(--surface-soft)] hover:text-[var(--ink-1)] sm:w-auto sm:justify-center"
                    >
                        <Sparkles className="size-3.5 shrink-0 text-[var(--brand-600)]" />
                        <span>{item}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}
