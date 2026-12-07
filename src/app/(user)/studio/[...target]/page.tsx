import { notFound } from "next/navigation";
import { studioOrigin } from "@/lib/studio-origin";
import { studioRoute } from "@/lib/studio-route";

export default async function StudioPage({ params }: { params: Promise<{ target: string[] }> }) {
    if (!studioOrigin() || !studioRoute(`/${(await params).target.join("/")}`)) notFound();
    return null;
}
