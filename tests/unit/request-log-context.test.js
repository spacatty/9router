// Request-log context: local errors, upstream attempts/fallbacks, missing usage,
// scrubbing and the upsert/finalize sequence used by streaming requests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let dataDir;
let ctxMod;
let repo;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-reqctx-"));
  process.env.DATA_DIR = dataDir;
  delete global._dbAdapter;
  vi.resetModules();
  ctxMod = await import("@/lib/requestLog.js");
  repo = await import("@/lib/db/repos/requestLogRepo.js");
  await (await import("@/lib/db/index.js")).initDb();
});

afterAll(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("request log context", () => {
  it("logs a local error response with no upstream attempts", async () => {
    const ctx = ctxMod.createRequestLogContext({ request: new Request("http://localhost/v1/messages", { method: "POST" }) });
    ctx.setMeta({ requestedModel: "claude-sonnet-4-6", stream: true });
    ctx.setClient({ ip: "203.0.113.5", userAgent: "claude-cli/1.0", clientHash: "abc123", info: { app: "Claude Code" } });
    await ctx.setApiKey(null);
    const response = new Response(JSON.stringify({ error: { message: "Missing API key" } }), { status: 401, headers: { "content-type": "application/json" } });
    await ctxMod.finalizeRequestLog(ctx, response);

    const row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({
      status: 401,
      errorKind: "local",
      apiKey: "Local (No API Key)",
      apiKeyRef: "none",
      provider: null,
      attempts: [],
      usageSource: "none",
    });
    expect(row.client).toMatchObject({ app: "Claude Code", ip: "203.0.113.5" });
    expect(row.errorBody).toContain("Missing API key");
    expect(row.endpoint).toBe("/v1/messages");
  });

  it("aggregates fallback attempts, keeps final success metadata and scrubs attempt errors", async () => {
    const rawKey = "sk-test-very-secret-key-12345678";
    const ctx = ctxMod.createRequestLogContext({ request: new Request("http://localhost/v1/chat/completions", { method: "POST" }) });
    ctx.setMeta({ endpoint: "/v1/chat/completions", requestedModel: "glm-4.7", stream: true });
    await ctx.setApiKey(rawKey);

    const first = ctx.beginAttempt({ provider: "glm", model: "glm-4.7", connectionId: "acc-1", credentials: { connectionName: "acc-1" } });
    first.fail({ status: 503, ms: 1200, error: "overloaded", errorBody: `{"error":"upstream rejected ${rawKey}"}`, retryAfter: "30" });

    const second = ctx.beginAttempt({ provider: "glm", model: "glm-4.7", connectionId: "acc-2", credentials: { connectionName: "acc-2" } });
    second.markUpstream({ status: 200, upstreamRequestId: "up-123" });
    await ctxMod.finalizeRequestLog(ctx, new Response("data: [DONE]\n\n", { status: 200 }));
    second.complete({
      status: 200,
      ms: 2400,
      ttftMs: 400,
      usage: { prompt_tokens: 1000, completion_tokens: 200, cached_tokens: 800 },
      usageSource: "provider",
      upstreamRequestId: "up-123",
    });
    await ctx.flush();

    const row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({
      status: 200,
      provider: "glm",
      account: "acc-2",
      connectionId: "acc-2",
      model: "glm-4.7",
      usageSource: "provider",
      upstreamRequestId: "up-123",
      errorKind: null,
      errorBody: null,
    });
    expect(row.attempts).toHaveLength(2);
    expect(row.attempts[0]).toMatchObject({ account: "acc-1", status: 503, retryAfter: "30" });
    expect(row.attempts[0].error).toBe("overloaded");
    expect(row.attempts[1]).toMatchObject({ account: "acc-2", status: 200 });
    expect(row.tokens).toMatchObject({ prompt: 1000, out: 200, cacheRead: 800 });
    expect(row.cost).toBeGreaterThan(0);

    const dump = JSON.stringify(row);
    expect(dump).not.toContain(rawKey);
    expect(dump).not.toContain("very-secret");
  });

  it("flags a completed stream without a usage report as missing", async () => {
    const ctx = ctxMod.createRequestLogContext({ request: new Request("http://localhost/v1/messages", { method: "POST" }) });
    await ctx.setApiKey(null);
    const attempt = ctx.beginAttempt({ provider: "claude", model: "claude-opus-4-6", connectionId: "c1", credentials: { connectionName: "max-1" } });
    attempt.markUpstream({ status: 200, upstreamRequestId: "up-missing" });
    await ctxMod.finalizeRequestLog(ctx, new Response("stream", { status: 200 }));

    // Streaming completion arrives after the response was handed off.
    attempt.complete({ status: 200, ms: 5000, ttftMs: 900, usage: { prompt_tokens: 1000, completion_tokens: 100 }, usageSource: "missing" });
    await ctx.flush();

    const row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({ status: 200, usageSource: "missing", tokens: null, cost: 0, upstreamRequestId: "up-missing" });
    expect(row.ttft).toBe(900);
    expect(row.durationMs).toBe(5000);
  });

  it("marks a stream aborted by client disconnect as 499 and ignores later completion", async () => {
    const ctx = ctxMod.createRequestLogContext({ request: new Request("http://localhost/v1/messages", { method: "POST" }) });
    const attempt = ctx.beginAttempt({ provider: "claude", model: "claude-sonnet-4-6", connectionId: "c1" });
    await ctxMod.finalizeRequestLog(ctx, new Response("stream", { status: 200 }));
    attempt.fail({ status: 499, ms: 1000, error: "Client disconnected (cancelled)", errorKind: "aborted" });
    attempt.complete({ status: 200, usage: { prompt_tokens: 1, completion_tokens: 1 }, usageSource: "provider" });
    await ctx.flush();
    const row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({ status: 499, usageSource: "none", tokens: null });
    expect(row.attempts[0].errorKind).toBe("aborted");
  });

  it("records an unexpected thrown error as an internal 500", async () => {
    const ctx = ctxMod.createRequestLogContext({ request: new Request("http://localhost/v1/chat/completions", { method: "POST" }) });
    await ctxMod.finalizeRequestLog(ctx, null, { error: new Error("boom") });
    const row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({ status: 500, errorKind: "internal", usageSource: "none" });
    expect(row.errorBody).toContain("boom");
  });
});
