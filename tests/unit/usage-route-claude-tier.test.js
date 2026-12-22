// GET /api/usage/:id persists the live Claude subscription tier and returns it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  connection: null,
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(async () => {}),
  getLastUsageFetchFailure: vi.fn(async () => null),
}));

vi.mock("open-sse/index.js", () => ({}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
}));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("@/lib/db/repos/usageFetchLogRepo.js", () => ({
  getLastUsageFetchFailure: mocks.getLastUsageFetchFailure,
  insertUsageFetchLog: vi.fn(),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
const { setUsageFetchLogSink, flushUsageLog } = await import("open-sse/services/usage/usageLog.js");
const { GET } = await import("../../src/app/api/usage/[connectionId]/route.js");

const TOKEN = "sk-ant-oat01-tierRouteTokenAAAAAAAAAAAA";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  mocks.connection = {
    id: "claude-1",
    provider: "claude",
    authType: "oauth",
    accessToken: TOKEN,
    providerSpecificData: {},
  };
  mocks.getProviderConnectionById.mockImplementation(async () => mocks.connection);
  mocks.updateProviderConnection.mockClear();
  proxyAwareFetch.mockReset();
  globalThis.__9rUsageFetchLogSinkInstalled = true;
  setUsageFetchLogSink({ record: () => {} });
});

afterEach(() => setUsageFetchLogSink(null));

describe("usage route Claude tier", () => {
  it("returns subscriptionTier and persists it on the connection", async () => {
    proxyAwareFetch.mockImplementation(async (url) => {
      if (String(url).includes("/api/oauth/usage")) return json({ five_hour: { utilization: 10 }, seven_day: { utilization: 20 } });
      if (String(url).includes("/api/oauth/profile")) {
        return json({
          account: { uuid: "acc", email: "u@example.com" },
          organization: { organization_type: "claude_max", rate_limit_tier: "default_claude_max_20x", plan_display_name: "Ultra" },
        });
      }
      throw new Error(`unexpected url ${url}`);
    });

    const res = await GET(new Request("http://localhost/api/usage/claude-1?force=1"), { params: Promise.resolve({ connectionId: "claude-1" }) });
    const body = await res.json();
    await flushUsageLog();

    expect(res.status).toBe(200);
    expect(body.subscriptionTier).toBe("default_claude_max_20x");
    expect(body.planDisplayName).toBe("Ultra");
    expect(body.quotas["session (5h)"].used).toBe(10);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", {
      providerSpecificData: { subscriptionTier: "default_claude_max_20x", subscriptionPlanName: "Ultra" },
    });
  });
});
