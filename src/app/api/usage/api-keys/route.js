import { NextResponse } from "next/server";
import { getApiKeyUsageSummary } from "@/lib/db/repos/clientUsageRepo.js";
import { readPeriod } from "../_clientUsageParams.js";

export const dynamic = "force-dynamic";

/**
 * GET /api/usage/api-keys?period=24h|7d|30d|60d|all
 * Per-API-key totals + distinct IPs/clients + NEW counts. Keys are identified by keyRef
 * and a masked value; the full key is never returned.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = readPeriod(searchParams, "7d");
    if (!period) return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    return NextResponse.json(await getApiKeyUsageSummary(period));
  } catch (error) {
    console.error("[API] Failed to get API key usage:", error?.message || error);
    return NextResponse.json({ error: "Failed to fetch API key usage" }, { status: 500 });
  }
}
