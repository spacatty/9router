import { getUsageFetchLogs, clearUsageFetchLogs } from "@/lib/db/repos/usageFetchLogRepo.js";

// Auth: /api/usage/* requires a dashboard session via src/dashboardGuard.js
// (deny-by-default for /api/*). See ../../fetch-log/route.js.

const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** GET /api/usage/:connectionId/fetch-log?page=&pageSize=&failuresOnly=1 */
export async function GET(request, { params }) {
  try {
    const { connectionId } = await params;
    if (!ID_RE.test(connectionId || "")) return Response.json({ error: "Invalid connectionId" }, { status: 400 });
    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get("page") || "1", 10);
    const pageSize = parseInt(searchParams.get("pageSize") || "50", 10);
    if (!Number.isFinite(page) || page < 1) return Response.json({ error: "page must be >= 1" }, { status: 400 });
    if (!Number.isFinite(pageSize) || pageSize < 1 || pageSize > 200) {
      return Response.json({ error: "pageSize must be between 1 and 200" }, { status: 400 });
    }
    const failuresOnly = searchParams.get("failuresOnly") === "1";
    const result = await getUsageFetchLogs({ connectionId, page, pageSize, failuresOnly });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.warn(`[UsageFetchLog] list failed: ${error.message}`);
    return Response.json({ error: "Failed to load usage fetch log" }, { status: 500 });
  }
}

/** DELETE /api/usage/:connectionId/fetch-log — clear this connection's log. */
export async function DELETE(_request, { params }) {
  try {
    const { connectionId } = await params;
    if (!ID_RE.test(connectionId || "")) return Response.json({ error: "Invalid connectionId" }, { status: 400 });
    const deleted = await clearUsageFetchLogs(connectionId);
    return Response.json({ ok: true, deleted });
  } catch (error) {
    console.warn(`[UsageFetchLog] clear failed: ${error.message}`);
    return Response.json({ error: "Failed to clear usage fetch log" }, { status: 500 });
  }
}
