import { readJsonDataFile, writeJsonDataFile } from "@/lib/server/data-adapter";

import { ensurePostgresSchema, isPostgresDatabaseEnabled, postgresQuery } from "@/lib/server/database";

const CAROUSEL_CONFIG_FILE = "carousel-config.json";

/** 首页 Banner 轮播项：图片链接、跳转链接、左下角分类胶囊等 */
export type CarouselSlide = {
    key: string;
    tag: string;          // 左下角分类胶囊
    title: string;
    subtitle?: string;
    image: string;        // 图片链接
    href?: string;        // 跳转链接
    cta: string;
};

export type CarouselConfig = { slides: CarouselSlide[] };

/** 未配置时的默认轮播（与内置 SLIDES 一致） */
export const DEFAULT_CAROUSEL_SLIDES: CarouselSlide[] = [
    { key: "seedream-26", tag: "模型上新", title: "", image: "/carousel/seedream-2.6.webp", href: "/image", cta: "去生图" },
    { key: "creator-alliance", tag: "生态活动", title: "", image: "/carousel/creator-alliance.jpg", href: "/community", cta: "了解详情" },
    { key: "seedance-flash", tag: "极速生成", title: "", image: "/carousel/seedance-2.5-flash.jpg", href: "/video", cta: "去生视频" },
];

function normalizeSlide(input: unknown, index: number): CarouselSlide | null {
    const source = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const image = typeof source.image === "string" ? source.image.trim() : "";
    if (!image) return null; // 图片链接必填
    const href = typeof source.href === "string" ? source.href.trim() : "";
    const key = typeof source.key === "string" && source.key.trim() ? source.key.trim() : `slide-${index + 1}`;
    return {
        key,
        tag: typeof source.tag === "string" ? source.tag.trim() : "",
        title: typeof source.title === "string" ? source.title.trim() : "",
        subtitle: typeof source.subtitle === "string" ? source.subtitle.trim() : undefined,
        image,
        href: href || undefined,
        cta: typeof source.cta === "string" && source.cta.trim() ? source.cta.trim() : "了解详情",
    };
}

function normalizeConfig(input: unknown): CarouselConfig {
    const source = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const slides = Array.isArray(source.slides)
        ? source.slides.map(normalizeSlide).filter((s): s is CarouselSlide => Boolean(s))
        : [];
    return { slides };
}

/** 读取轮播配置：未配置时回退到默认三条 */
export async function getCarouselConfig(): Promise<CarouselConfig> {
    let stored: unknown;
    if (isPostgresDatabaseEnabled()) {
        await ensurePostgresSchema();
        const result = await postgresQuery<{ carousel_config: unknown }>("SELECT carousel_config FROM app_settings WHERE id = 'default'");
        stored = result.rows[0]?.carousel_config;
    } else {
        stored = await readJsonDataFile<unknown>(CAROUSEL_CONFIG_FILE, null);
    }
    if (!stored) return { slides: DEFAULT_CAROUSEL_SLIDES };
    const config = normalizeConfig(stored);
    return config.slides.length ? config : { slides: DEFAULT_CAROUSEL_SLIDES };
}

/** 保存轮播配置（空数组 = 恢复默认） */
export async function saveCarouselConfig(input: { slides: unknown[] }): Promise<CarouselConfig> {
    const config = normalizeConfig({ slides: Array.isArray(input.slides) ? input.slides : [] });
    if (isPostgresDatabaseEnabled()) {
        await ensurePostgresSchema();
        const result = await postgresQuery("UPDATE app_settings SET carousel_config = $1::jsonb WHERE id = 'default' RETURNING id", [JSON.stringify(config)]);
        if (!result.rows.length) throw new Error("缺少站点配置，轮播未保存");
    } else {
        await writeJsonDataFile(CAROUSEL_CONFIG_FILE, config);
    }
    return config;
}
