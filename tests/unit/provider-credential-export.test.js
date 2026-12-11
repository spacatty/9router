import { describe, it, expect, vi, beforeEach } from "vitest";

const conn = { id: "c1", provider: "claude", authType: "oauth", name: "Company Key 1", accessToken: "sk-ant-oat01-SECRET", refreshToken: "", providerSpecificData: { sessionToken: "nope" } };
const verify = vi.fn();
const limiter = { checkLock: vi.fn(() => ({ locked: false })), recordFail: vi.fn(), recordSuccess: vi.fn(), getClientIp: vi.fn(() => "1.2.3.4") };

vi.mock("@/models", () => ({ getProviderConnectionById: vi.fn(async (id) => (id === "c1" ? conn : null)) }));
vi.mock("@/lib/auth/dashboardSession", () => ({ verifyDashboardPassword: (...a) => verify(...a) }));
vi.mock("@/lib/auth/loginLimiter", () => limiter);

const { POST } = await import("@/app/api/providers/[id]/credential/route.js");

const call = (id, body, headers = { "content-type": "application/json" }) =>
  POST(new Request("http://x/api/providers/" + id + "/credential", { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

describe("POST /api/providers/[id]/credential", () => {
  beforeEach(() => {
    verify.mockReset();
    Object.values(limiter).forEach((f) => f.mockClear());
    limiter.checkLock.mockReturnValue({ locked: false });
  });

  it("rejects a wrong password without leaking the secret and counts the failure", async () => {
    verify.mockResolvedValue(false);
    const res = await call("c1", { password: "bad" });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("SECRET");
    expect(limiter.recordFail).toHaveBeenCalledWith("1.2.3.4");
  });

  it("rejects a missing password", async () => {
    verify.mockResolvedValue(false);
    expect((await call("c1", {})).status).toBe(401);
  });

  it("refuses non-JSON posts before checking anything", async () => {
    const res = await call("c1", { password: "ok" }, { "content-type": "text/plain" });
    expect(res.status).toBe(415);
    expect(verify).not.toHaveBeenCalled();
  });

  it("returns 429 while locked out, without verifying", async () => {
    limiter.checkLock.mockReturnValue({ locked: true, retryAfter: 30 });
    const res = await call("c1", { password: "ok" });
    expect(res.status).toBe(429);
    expect(verify).not.toHaveBeenCalled();
  });

  it("returns only present top-level secrets with no-store on the right password", async () => {
    verify.mockResolvedValue(true);
    const res = await call("c1", { password: "ok" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = await res.json();
    expect(data.credentials).toEqual({ accessToken: "sk-ant-oat01-SECRET" });
    expect(JSON.stringify(data)).not.toContain("nope");
  });

  it("404s for an unknown connection", async () => {
    verify.mockResolvedValue(true);
    expect((await call("zzz", { password: "ok" })).status).toBe(404);
  });
});
