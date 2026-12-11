// GET /api/usage/:id for a Claude connection inserted with only an accessToken
// (no refreshToken, empty providerSpecificData): every step reaches the sink,
// the outcome is recorded, and the response carries lastFetchFailure.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  conn: null,
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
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

const TOKEN = "sk-ant-oat01-ownerInsertedTokenAAAAAAAAAAAA";
let recorded;

beforeEach(() => {
  recorded = [];
  proxyAwareFetch.mockReset();
  mocks.getProviderConnectionById.mockResolvedValue({
    id: "conn-x",
    provider: "claude",
    authType: "oauth",
    accessToken: TOKEN,
    providerSpecificData: {},
  });
  // Route installs the real sink; replace it after the call with ours.
  globalThis.__9rUsageFetchLogSinkInstalled = true;
  setUsageFetchLogSink({ record: (e) => { recorded.push(e); } });
});
afterEach(() => setUsageFetchLogSink(null));

describe("usage route with fetch log", () => {
  it("logs both Claude steps, notes the missing refresh token, and returns lastFetchFailure", async () => {
    proxyAwareFetch.mockImplementation(async (url) => {
      if (String(url).includes("/api/oauth/usage")) {
        return new Response(JSON.stringify({ error: { type: "authentication_error", message: "OAuth token has expired." } }), { status: 401 });
      }
      return new Response(JSON.stringify({ error: { type: "permission_error", message: "nope" } }), { status: 403 });
    });

    const res = await GET(new Request("http://localhost/api/usage/conn-x?force=1"), { params: Promise.resolve({ connectionId: "conn-x" }) });
    const body = await res.json();
    await flushUsageLog();

    expect(res.status).toBe(200);
    expect(body.message).toContain("HTTP 401");
    expect(body.lastFetchFailure).toMatchObject({ step: "legacy-settings", status: 403 });

    const http = recorded.filter((e) => e.kind === "http");
    expect(http.map((e) => [e.step, e.status])).toEqual([["oauth-usage", 401], ["legacy-settings", 403]]);
    expect(recorded.every((e) => e.connectionId === "conn-x" && e.source === "dashboard-refresh")).toBe(true);
    expect(recorded.some((e) => e.step === "token-refresh" && /no refresh token/.test(e.message))).toBe(true);
    const outcome = recorded.find((e) => e.kind === "outcome");
    expect(outcome.message).toBe(body.message);
    expect(JSON.stringify(recorded)).not.toContain(TOKEN);
  });
});
