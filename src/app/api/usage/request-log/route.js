import { NextResponse } from "next/server";
import { queryRequestLogs } from "@/lib/usageDb";

export const dynamic = "force-dynamic";

const PERIODS = new Set(["1h", "24h", "7d", "30d", "all"]);
const STATUSES = new Set(["all", "errors", "5xx", "4xx", "2xx"]);

function positiveInt(value, fallback, max) {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return max ? Math.min(parsed, max) : parsed;
}

/**
 * GET /api/usage/request-log
 * Filters: period, status, key, provider, account, model, noUsage, fallback, q, page, pageSize
 * Returns rows + pagination + summary + timeline + errorBreakdown + filter options.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "24h";
    const status = searchParams.get("status") || "all";
    if (!PERIODS.has(period)) return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    if (!STATUSES.has(status)) return NextResponse.json({ error: "Invalid status filter" }, { status: 400 });

    const page = positiveInt(searchParams.get("page"), 1);
    const pageSize = positiveInt(searchParams.get("pageSize"), 20, 200);
    const data = await queryRequestLogs({
      period,
      status,
      key: searchParams.get("key") || "",
      provider: searchParams.get("provider") || "",
      account: searchParams.get("account") || "",
      model: searchParams.get("model") || "",
      noUsage: searchParams.get("noUsage") === "1",
      fallback: searchParams.get("fallback") === "1",
      q: searchParams.get("q") || "",
      page,
      pageSize,
    });
    return NextResponse.json(data);
  } catch (error) {
    console.error("[API ERROR] /api/usage/request-log failed:", error);
    return NextResponse.json({ error: "Failed to fetch request log" }, { status: 500 });
  }
}
