import { handleInternalBilling } from "@/lib/server/internal-billing-route";

export const runtime = "nodejs";

export function GET(request: Request) {
    return handleInternalBilling(request, "balance");
}
