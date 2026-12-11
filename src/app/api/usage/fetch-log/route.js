import { getUsageFetchLogs } from "@/lib/db/repos/usageFetchLogRepo.js";

// Auth: /api/usage/* is not on the public allow-list in src/dashboardGuard.js,
// so the proxy requires a dashboard session (or the local CLI token, or
// requireLogin=false) before this handler runs. Entries are redacted on write;
// no credentials are stored or returned.

const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/**
 * GET /api/usage/fetch-log?connectionId=&provider=&page=&pageSize=&failuresOnly=1
 * Newest first. pageSize 1-200 (default 50).
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const connectionId = searchParams.get("connectionId") || null;
    const provider = searchParams.get("provider") || null;
    if (connectionId && !ID_RE.test(connectionId)) {
      return Response.json({ error: "Invalid connectionId" }, { status: 400 });
    }
    if (provider && !ID_RE.test(provider)) {
      return Response.json({ error: "Invalid provider" }, { status: 400 });
    }
    const page = parseInt(searchParams.get("page") || "1", 10);
    const pageSize = parseInt(searchParams.get("pageSize") || "50", 10);
    if (!Number.isFinite(page) || page < 1) return Response.json({ error: "page must be >= 1" }, { status: 400 });
    if (!Number.isFinite(pageSize) || pageSize < 1 || pageSize > 200) {
      return Response.json({ error: "pageSize must be between 1 and 200" }, { status: 400 });
    }
    const failuresOnly = searchParams.get("failuresOnly") === "1";

    const result = await getUsageFetchLogs({ connectionId, provider, page, pageSize, failuresOnly });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.warn(`[UsageFetchLog] list failed: ${error.message}`);
    return Response.json({ error: "Failed to load usage fetch log" }, { status: 500 });
  }
}
