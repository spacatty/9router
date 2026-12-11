import { NextResponse } from "next/server";
import { getUsageRequests } from "@/lib/db/repos/clientUsageRepo.js";
import { readPeriod, readKeyRef, readIp, readClientHash, readInt } from "../_clientUsageParams.js";

export const dynamic = "force-dynamic";

/**
 * GET /api/usage/requests?keyRef=&ip=&clientHash=&period=&page=1&pageSize=50
 * Recent routed requests (usage rows) with API key (masked), client IP and fingerprint.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const keyRef = readKeyRef(searchParams);
    const ip = readIp(searchParams);
    const clientHash = readClientHash(searchParams);
    if (!keyRef.ok) return NextResponse.json({ error: "Invalid keyRef" }, { status: 400 });
    if (!ip.ok) return NextResponse.json({ error: "Invalid ip" }, { status: 400 });
    if (!clientHash.ok) return NextResponse.json({ error: "Invalid clientHash" }, { status: 400 });
    const period = readPeriod(searchParams, "all");
    if (!period) return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    const page = readInt(searchParams, "page", 1, 1, 100000);
    const pageSize = readInt(searchParams, "pageSize", 50, 1, 200);
    if (page == null || pageSize == null) return NextResponse.json({ error: "Invalid page/pageSize" }, { status: 400 });

    return NextResponse.json(await getUsageRequests({ keyRef: keyRef.value, ip: ip.value, clientHash: clientHash.value, period, page, pageSize }));
  } catch (error) {
    console.error("[API] Failed to get usage requests:", error?.message || error);
    return NextResponse.json({ error: "Failed to fetch usage requests" }, { status: 500 });
  }
}
