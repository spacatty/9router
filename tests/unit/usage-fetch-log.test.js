import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import {
  usageFetch,
  runWithUsageLog,
  logUsageEvent,
  recordUsageOutcome,
  setUsageFetchLogSink,
  flushUsageLog,
  getLastUsageFailure,
  USAGE_LOG_BODY_MAX,
} from "../../open-sse/services/usage/usageLog.js";

const TOKEN = "sk-ant-oat01-SECRETSECRETSECRET1234";

let recorded;
beforeEach(() => {
  recorded = [];
  proxyAwareFetch.mockReset();
  setUsageFetchLogSink({ record: (e) => { recorded.push(e); } });
});
afterEach(() => setUsageFetchLogSink(null));

function ctx(fn) {
  return runWithUsageLog({ connectionId: "conn-1", provider: "claude", source: "test", secrets: [TOKEN] }, fn);
}

describe("usageFetch (instrumented fetch)", () => {
  it("records an OK call with method, redacted URL, status, duration and body", async () => {
    proxyAwareFetch.mockResolvedValue(new Response(JSON.stringify({ ok: true, echo: TOKEN }), { status: 200 }));
    const res = await ctx(() => usageFetch("oauth-usage", "https://api.test/usage?api_key=abcdefgh12345&x=1", {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN}` },
    }, null));
    // Caller still gets an unread body
    expect(await res.json()).toEqual({ ok: true, echo: TOKEN });
    await flushUsageLog();
    expect(recorded).toHaveLength(1);
    const e = recorded[0];
    expect(e).toMatchObject({ kind: "http", step: "oauth-usage", method: "GET", status: 200, connectionId: "conn-1", provider: "claude" });
    expect(e.url).toContain("x=1");
    expect(e.url).not.toContain("abcdefgh12345");
    expect(typeof e.durationMs).toBe("number");
    expect(e.responseBody).toContain("\"ok\":true");
    expect(e.responseBody).not.toContain(TOKEN);
    // Request headers are never part of the entry
    expect(JSON.stringify(e)).not.toContain(TOKEN);
    expect(e).not.toHaveProperty("headers");
  });

  it("records non-2xx with the body and reports it as the last failure", async () => {
    proxyAwareFetch.mockResolvedValue(new Response('{"error":{"type":"permission_error","message":"nope"}}', { status: 403 }));
    let last;
    await ctx(async () => {
      const r = await usageFetch("legacy-settings", "https://api.test/settings", { headers: {} });
      expect(r.status).toBe(403);
      last = getLastUsageFailure();
    });
    await flushUsageLog();
    expect(recorded[0]).toMatchObject({ status: 403, step: "legacy-settings", method: "GET" });
    expect(recorded[0].responseBody).toContain("permission_error");
    expect(last).toMatchObject({ step: "legacy-settings", status: 403 });
  });

  it("records a network error and re-throws it unchanged", async () => {
    const err = new TypeError("fetch failed");
    err.cause = { code: "ECONNRESET" };
    proxyAwareFetch.mockRejectedValue(err);
    await expect(ctx(() => usageFetch("oauth-usage", "https://api.test/usage", {}))).rejects.toBe(err);
    await flushUsageLog();
    expect(recorded[0].status).toBeNull();
    expect(recorded[0].error).toContain("fetch failed");
    expect(recorded[0].error).toContain("ECONNRESET");
  });

  it("truncates the stored body to the cap and flags it", async () => {
    const big = "x".repeat(USAGE_LOG_BODY_MAX * 3);
    proxyAwareFetch.mockResolvedValue(new Response(big, { status: 200 }));
    const res = await ctx(() => usageFetch("big", "https://api.test/big", {}));
    expect((await res.text()).length).toBe(big.length);
    await flushUsageLog();
    expect(recorded[0].responseBody.length).toBe(USAGE_LOG_BODY_MAX);
    expect(recorded[0].bodyTruncated).toBe(true);
  });

  it("is a passthrough outside a context and with no sink", async () => {
    setUsageFetchLogSink(null);
    proxyAwareFetch.mockResolvedValue(new Response("ok", { status: 200 }));
    const res = await usageFetch("x", "https://api.test/x", {}, null);
    expect(await res.text()).toBe("ok");
    expect(proxyAwareFetch).toHaveBeenCalledWith("https://api.test/x", {}, null);
    await flushUsageLog();
    expect(recorded).toHaveLength(0);
  });

  it("never breaks the fetch when the sink throws or rejects", async () => {
    setUsageFetchLogSink({ record: () => { throw new Error("db down"); } });
    proxyAwareFetch.mockResolvedValue(new Response("ok", { status: 200 }));
    const res = await ctx(() => usageFetch("x", "https://api.test/x", {}));
    expect(res.status).toBe(200);
    setUsageFetchLogSink({ record: () => Promise.reject(new Error("db down")) });
    await ctx(() => { logUsageEvent({ step: "cache", message: "hi" }); recordUsageOutcome({ message: "m" }); });
    await flushUsageLog();
  });

  it("records events and outcomes with secrets scrubbed", async () => {
    await ctx(() => {
      logUsageEvent({ step: "cache", message: `served from cache for ${TOKEN}` });
      recordUsageOutcome({ message: "Claude connected. Unable to fetch usage: x" });
      recordUsageOutcome({ quotas: {} });
    });
    await flushUsageLog();
    expect(recorded.map((e) => e.kind)).toEqual(["event", "outcome", "outcome"]);
    expect(recorded[0].message).not.toContain(TOKEN);
    expect(recorded[1].message).toContain("Unable to fetch usage");
    expect(recorded[2].message).toBe("ok");
  });
});
