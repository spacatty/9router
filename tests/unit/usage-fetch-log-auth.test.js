// The usage-fetch log routes sit under /api/usage, which the dashboard guard
// must keep behind dashboard auth (it is not on any public allow-list).
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  nextResponse: Symbol("next"),
  jsonResponse: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => mocks.nextResponse),
    json: mocks.jsonResponse,
    redirect: vi.fn((url) => ({ status: 307, url })),
  },
}));
vi.mock("@/lib/localDb", () => ({ getSettings: mocks.getSettings, validateApiKey: mocks.validateApiKey }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: mocks.getConsistentMachineId }));
vi.mock("@/lib/auth/dashboardSession", () => ({ verifyDashboardAuthToken: mocks.verifyDashboardAuthToken }));

const { proxy } = await import("../../src/dashboardGuard.js");

function request(pathname, { cookie, headers = {} } = {}) {
  return {
    nextUrl: { pathname, searchParams: new URL(`http://localhost${pathname}`).searchParams },
    headers: new Headers({ host: "localhost:20128", ...headers }),
    cookies: { get: vi.fn((name) => (name === "auth_token" && cookie ? { value: cookie } : undefined)) },
    url: `http://localhost${pathname}`,
  };
}

const PATHS = ["/api/usage/fetch-log", "/api/usage/conn-1/fetch-log"];

describe("usage fetch-log routes are dashboard-authenticated", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(true); // a valid LLM API key must NOT open these
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockImplementation(async (t) => t === "good-jwt");
  });

  for (const p of PATHS) {
    it(`rejects ${p} without a session, even with an API key`, async () => {
      const res = await proxy(request(p, { headers: { authorization: "Bearer sk-some-api-key" } }));
      expect(res.status).toBe(401);
    });

    it(`allows ${p} with a valid dashboard session`, async () => {
      const res = await proxy(request(p, { cookie: "good-jwt" }));
      expect(res).toBe(mocks.nextResponse);
    });

    it(`rejects ${p} with an invalid session cookie`, async () => {
      const res = await proxy(request(p, { cookie: "forged" }));
      expect(res.status).toBe(401);
    });
  }
});
