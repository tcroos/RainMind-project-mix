import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import type { CanvasAgentSeedImage } from "@/lib/canvas-agent-seed";

type SeedImageDeps = {
    /** 首页草稿附件（还没上传，只有本地 blob 预览）对应的原文件；已上传素材返回 undefined。 */
    draftFile: (assetId: string) => File | undefined;
    upload: (conversationId: string, file: File) => Promise<CreativeAsset>;
};

function stableUrl(asset: Pick<CreativeAsset, "serverUrl" | "remoteUrl">) {
    const url = asset.serverUrl || asset.remoteUrl || "";
    return url && !url.startsWith("blob:") && !url.startsWith("data:") ? url : "";
}

function seedImage(asset: CreativeAsset, url: string): CanvasAgentSeedImage {
    return { url, title: asset.title, width: asset.width, height: asset.height, storageKey: asset.storageKey, mimeType: asset.mimeType };
}

/**
 * 首页「Agent 画布」带过去的参考图。首页刚上传的图只是草稿（本地 blob 预览，提交对话时才上传），
 * 以前直接按 blob 地址写进种子、被种子过滤掉，画布里一张图都没有（impl3 端到端发现）。
 * 这里先把草稿图上传到新画布自己的创作会话，拿到服务端稳定地址再写种子；单张失败只跳过这一张。
 */
export async function resolveCanvasSeedImages(assets: readonly CreativeAsset[], conversationId: string | undefined, deps: SeedImageDeps) {
    const images: CanvasAgentSeedImage[] = [];
    let failed = 0;
    for (const asset of assets) {
        if (asset.type !== "image") continue;
        const file = deps.draftFile(asset.id);
        if (!file) {
            const url = stableUrl(asset);
            if (url) images.push(seedImage(asset, url));
            continue;
        }
        if (!conversationId) {
            failed += 1;
            continue;
        }
        try {
            const uploaded = await deps.upload(conversationId, file);
            const url = stableUrl(uploaded);
            if (url) images.push(seedImage({ ...uploaded, title: asset.title || uploaded.title }, url));
            else failed += 1;
        } catch {
            failed += 1;
        }
    }
    return { images, failed };
}
