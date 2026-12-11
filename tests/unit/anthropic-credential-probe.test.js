import { describe, it, expect, vi, afterEach } from "vitest";
import { testConnectionCredentials } from "../../src/app/api/providers/[id]/test/testUtils.js";

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

function mockFetch(status, body = "") {
  const fn = vi.fn(async () => new Response(body, { status }));
  global.fetch = fn;
  return fn;
}

describe("testConnectionCredentials (unsaved credentials)", () => {
  it("claude oauth: probes api.anthropic.com/v1/models with Bearer + oauth beta", async () => {
    const fetchFn = mockFetch(200, "{}");
    const r = await testConnectionCredentials({ provider: "claude", authType: "oauth", accessToken: "sk-ant-oat01-x" });
    expect(r.valid).toBe(true);
    const [url, opts] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/models?limit=1");
    expect(opts.headers.Authorization).toBe("Bearer sk-ant-oat01-x");
    expect(opts.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
  });

  it("claude oauth: 401 is invalid with upstream reason and status", async () => {
    mockFetch(401, JSON.stringify({ error: { message: "Invalid bearer token" } }));
    const r = await testConnectionCredentials({ provider: "claude", authType: "oauth", accessToken: "sk-ant-oat01-x" });
    expect(r).toMatchObject({ valid: false, status: 401, error: "Invalid bearer token" });
  });

  it("claude oauth: 429 is invalid (user may force-import)", async () => {
    mockFetch(429, JSON.stringify({ error: { message: "rate limited" } }));
    const r = await testConnectionCredentials({ provider: "claude", authType: "oauth", accessToken: "sk-ant-oat01-x" });
    expect(r).toMatchObject({ valid: false, status: 429 });
  });

  it("anthropic apikey: uses the existing messages probe; only 401 is invalid", async () => {
    const fetchFn = mockFetch(400, "{}");
    const ok = await testConnectionCredentials({ provider: "anthropic", authType: "apikey", apiKey: "sk-ant-api03-x" });
    expect(ok).toMatchObject({ valid: true, status: 400 });
    const [url, opts] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(opts.headers["x-api-key"]).toBe("sk-ant-api03-x");

    mockFetch(401, "{}");
    const bad = await testConnectionCredentials({ provider: "anthropic", authType: "apikey", apiKey: "sk-ant-api03-x" });
    expect(bad).toMatchObject({ valid: false, status: 401, error: "Invalid API key" });
  });
});
