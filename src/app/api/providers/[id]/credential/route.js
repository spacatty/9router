import { NextResponse } from "next/server";
import { getProviderConnectionById } from "@/models";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/providers/[id]/credential — reveal one connection's stored secret.
// Every other providers route strips credentials (toProviderConnectionResponse); this is the
// single deliberate exception, so it re-checks the dashboard password on every call (same
// re-auth the DB export uses) and shares the login limiter so it cannot be used to guess it.
// POST + JSON body keeps it out of URLs, logs and cross-site form posts.
export async function POST(request, { params }) {
  try {
    if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
      return NextResponse.json({ error: "Expected application/json" }, { status: 415, headers: NO_STORE });
    }

    const ip = getClientIp(request);
    const lock = checkLock(ip);
    if (lock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${lock.retryAfter}s.` },
        { status: 429, headers: { ...NO_STORE, "Retry-After": String(lock.retryAfter) } }
      );
    }

    const body = await request.json().catch(() => ({}));
    if (!(await verifyDashboardPassword(body?.password))) {
      recordFail(ip);
      return NextResponse.json({ error: "Invalid password" }, { status: 401, headers: NO_STORE });
    }
    recordSuccess(ip);

    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404, headers: NO_STORE });
    }

    const credentials = {};
    for (const field of ["apiKey", "accessToken", "refreshToken"]) {
      if (typeof connection[field] === "string" && connection[field]) credentials[field] = connection[field];
    }

    console.log(`[Providers] credential revealed for connection ${connection.id} (${connection.provider}) from ${ip}`);

    return NextResponse.json({
      id: connection.id,
      provider: connection.provider,
      authType: connection.authType,
      name: connection.name || null,
      expiresAt: connection.expiresAt || null,
      credentials,
    }, { headers: NO_STORE });
  } catch (error) {
    console.log("Error revealing credential:", error?.message);
    return NextResponse.json({ error: "Failed to read credential" }, { status: 500, headers: NO_STORE });
  }
}
