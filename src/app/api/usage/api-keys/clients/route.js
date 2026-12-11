import { NextResponse } from "next/server";
import { getApiKeyClients } from "@/lib/db/repos/clientUsageRepo.js";
import { readPeriod, readKeyRef } from "../../_clientUsageParams.js";

export const dynamic = "force-dynamic";

/**
 * GET /api/usage/api-keys/clients?keyRef=<ref>&period=...
 * Clients (by client hash) and IPs seen for one key, with first/last seen and NEW flags.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const keyRef = readKeyRef(searchParams);
    if (!keyRef.ok || !keyRef.value) return NextResponse.json({ error: "Valid keyRef is required" }, { status: 400 });
    const period = readPeriod(searchParams, "all");
    if (!period) return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    const result = await getApiKeyClients(keyRef.value, period);
    if (!result) return NextResponse.json({ error: "Unknown key" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    console.error("[API] Failed to get API key clients:", error?.message || error);
    return NextResponse.json({ error: "Failed to fetch API key clients" }, { status: 500 });
  }
}
