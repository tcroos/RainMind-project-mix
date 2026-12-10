export const DEFAULT_SITE_TITLE = "RainMind";

const FEATURE_CARD_BASE = "https://rainmind-reference-2106784439.tos-cn-beijing.volces.com/operator/";

export const DEFAULT_FEATURE_CARD_URLS = {
    drama: `${FEATURE_CARD_BASE}card-drama.webp`,
    image: `${FEATURE_CARD_BASE}card-image.webp`,
    video: `${FEATURE_CARD_BASE}card-video.webp`,
    library: `${FEATURE_CARD_BASE}card-library.webp`,
};

export function resolveSiteTitle(value: unknown) {
    return typeof value === "string" && value.trim() ? value.trim() : DEFAULT_SITE_TITLE;
}
