// Claude usage fetcher: every upstream step is logged with its real status and
// body, and the user-facing message carries the status instead of a bare
// "Unable to fetch usage".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { runWithUsageLog, setUsageFetchLogSink, flushUsageLog, recordUsageOutcome } from "../../open-sse/services/usage/usageLog.js";
import { getClaudeUsage } from "../../open-sse/services/usage/claude.js";

const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let recorded;
let n = 0;
let token;
beforeEach(() => {
  recorded = [];
  proxyAwareFetch.mockReset();
  setUsageFetchLogSink({ record: (e) => { recorded.push(e); } });
  // Fresh token per test: the fetcher caches/cools down per token.
  token = `sk-ant-oat01-testtoken${++n}AAAAAAAAAAAAAAA`;
});
afterEach(() => setUsageFetchLogSink(null));

async function run(opts = {}) {
  const result = await runWithUsageLog({ connectionId: "c1", provider: "claude", secrets: [token] }, async () => {
    const r = await getClaudeUsage(token, null, opts);
    recordUsageOutcome(r);
    return r;
  });
  await flushUsageLog();
  return result;
}

function routeBy(map) {
  proxyAwareFetch.mockImplementation(async (url) => {
    for (const [frag, make] of Object.entries(map)) if (String(url).includes(frag)) return make();
    throw new Error(`unexpected url ${url}`);
  });
}

describe("Claude usage fetch log", () => {
  it("401 on OAuth then 401 on legacy: both steps logged, status in message", async () => {
    routeBy({
      "/api/oauth/usage": () => json({ type: "error", error: { type: "authentication_error", message: "OAuth token has expired." } }, 401),
      "/v1/settings": () => json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401),
    });
    const r = await run();
    const http = recorded.filter((e) => e.kind === "http");
    expect(http.map((e) => [e.step, e.status])).toEqual([["oauth-usage", 401], ["legacy-settings", 401]]);
    expect(http[0].responseBody).toContain("OAuth token has expired");
    expect(r.message).toContain("Unable to fetch usage");
    expect(r.message).toContain("HTTP 401");
    expect(r.message).toContain("OAuth token has expired");
    const outcome = recorded.find((e) => e.kind === "outcome");
    expect(outcome.message).toBe(r.message);
    expect(JSON.stringify(recorded)).not.toContain(token);
  });

  it("403 on OAuth, legacy settings OK with org, org usage 403: three steps", async () => {
    routeBy({
      "/api/oauth/usage": () => json({ error: { type: "permission_error", message: "scope user:profile required" } }, 403),
      "/v1/settings": () => json({ organization_id: "org-1", plan: "pro", organization_name: "Acme" }, 200),
      "/v1/organizations/org-1/usage": () => json({ error: { type: "permission_error", message: "admin only" } }, 403),
    });
    const r = await run();
    expect(recorded.filter((e) => e.kind === "http").map((e) => [e.step, e.status])).toEqual([
      ["oauth-usage", 403],
      ["legacy-settings", 200],
      ["org-usage", 403],
    ]);
    expect(r.message).toContain("org usage HTTP 403");
    expect(r.message).toContain("OAuth usage endpoint HTTP 403");
    expect(r.message).toContain("scope user:profile required");
  });

  it("429 on OAuth starts a cooldown; the next fetch logs the skip without calling OAuth", async () => {
    routeBy({
      "/api/oauth/usage": () => json({ error: { type: "rate_limit_error", message: "Rate limited" } }, 429),
      "/v1/settings": () => json({ error: { message: "forbidden" } }, 403),
    });
    const first = await run();
    expect(first.message).toContain("HTTP 429");
    expect(recorded.filter((e) => e.kind === "http").map((e) => [e.step, e.status])).toEqual([["oauth-usage", 429], ["legacy-settings", 403]]);

    recorded = [];
    proxyAwareFetch.mockClear();
    const second = await run({ force: true });
    const oauthCalls = proxyAwareFetch.mock.calls.filter(([u]) => String(u).includes("/api/oauth/usage"));
    expect(oauthCalls).toHaveLength(0);
    const skip = recorded.find((e) => e.kind === "event" && e.step === "oauth-usage");
    expect(skip).toBeTruthy();
    expect(skip.status).toBe(429);
    expect(skip.message).toMatch(/cooling down/);
    expect(second.message).toContain("429");
  });

  it("network error is logged with the error and surfaces in the message", async () => {
    proxyAwareFetch.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }));
    const r = await run();
    const http = recorded.filter((e) => e.kind === "http");
    expect(http[0].step).toBe("oauth-usage");
    expect(http[0].error).toContain("ENOTFOUND");
    expect(r.message).toContain("fetch failed");
  });

  it("success is logged and a cached re-read logs a cache event without a call", async () => {
    routeBy({ "/api/oauth/usage": () => json({ five_hour: { utilization: 10, resets_at: null } }, 200) });
    const r = await run();
    expect(r.quotas["session (5h)"].used).toBe(10);
    expect(recorded.find((e) => e.kind === "outcome").message).toBe("ok");

    recorded = [];
    proxyAwareFetch.mockClear();
    await run();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(recorded.find((e) => e.kind === "event" && e.step === "cache")).toBeTruthy();
  });

  it("a failed fetch is retried after the short failure cache, not stuck forever", async () => {
    routeBy({
      "/api/oauth/usage": () => json({ error: { message: "boom" } }, 500),
      "/v1/settings": () => json({ error: { message: "nope" } }, 500),
    });
    await run();
    proxyAwareFetch.mockClear();
    // Within the failure TTL: served from the negative cache, logged as such.
    recorded = [];
    await run();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(recorded.find((e) => e.step === "cache").message).toMatch(/cached failure/);
    // Forced refresh always fetches again.
    await run({ force: true });
    expect(proxyAwareFetch).toHaveBeenCalled();
  });

  it("missing token is logged with no request", async () => {
    const r = await runWithUsageLog({ connectionId: "c2", provider: "claude" }, () => getClaudeUsage(null));
    await flushUsageLog();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(r.message).toMatch(/no access token/);
    expect(recorded[0]).toMatchObject({ kind: "event", step: "precheck" });
  });
});
