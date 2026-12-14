import { bannerKey, bannerType } from "@/lib/server/banner-key";
import { getObjectStorageRuntimeConfig } from "@/lib/server/object-storage-config";
import { getObjectBytes, isMissingObjectError } from "@/lib/server/object-storage-client";

export async function GET(_request: Request, context: { params: Promise<{ name: string }> }) {
    const { name: requested } = await context.params;
    const suffix = requested.match(/\.(800|1600)\.webp$/)?.[0] || "";
    const name = requested.slice(0, requested.length - suffix.length);
    const type = bannerType(name);
    if (!type) return new Response(null, { status: 404 });
    try {
        const storage = await getObjectStorageRuntimeConfig();
        const bytes = await getObjectBytes(storage, bannerKey(storage.prefix, name) + suffix, AbortSignal.timeout(10000));
        return new Response(new Uint8Array(bytes), { headers: {
            "Content-Type": suffix ? "image/webp" : type, "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public, max-age=86400, s-maxage=604800, immutable",
        } });
    } catch (error) {
        return new Response(null, { status: isMissingObjectError(error) ? 404 : 503, headers: { "Cache-Control": "no-store" } });
    }
}
