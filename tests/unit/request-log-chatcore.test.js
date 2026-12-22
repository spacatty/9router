// Integration: real handleChatCore + streaming/non-streaming handlers + request
// log context + DB. Only the provider executor and request-file logger are faked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import "../translator/registerAll.js";

const { executeMock } = vi.hoisted(() => ({ executeMock: vi.fn() }));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({ noAuth: true, execute: executeMock }),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
    appendProviderChunk: vi.fn(),
    appendOpenAIChunk: vi.fn(),
    appendConvertedChunk: vi.fn(),
  }),
}));

const originalDataDir = process.env.DATA_DIR;
let dataDir;
let handleChatCore;
let createRequestLogContext;
let finalizeRequestLog;
let repo;

const noopLog = { debug() {}, info() {}, warn() {}, line() {}, errorLine() {} };

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-reqcore-"));
  process.env.DATA_DIR = dataDir;
  delete global._dbAdapter;
  vi.resetModules();
  ({ handleChatCore } = await import("../../open-sse/handlers/chatCore.js"));
  ({ createRequestLogContext, finalizeRequestLog } = await import("@/lib/requestLog.js"));
  repo = await import("@/lib/db/repos/requestLogRepo.js");
  await (await import("@/lib/db/index.js")).initDb();
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(() => {
  executeMock.mockReset();
});

async function runCore({ stream, bodyExtra = {}, credentials = { connectionName: "acc-1", apiKey: "sk-provider-secret-12345678" } } = {}) {
  const body = { model: "deepseek-chat", stream, messages: [{ role: "user", content: "hello" }], ...bodyExtra };
  const ctx = createRequestLogContext({ request: new Request("http://localhost/v1/chat/completions", { method: "POST" }) });
  ctx.setMeta({ endpoint: "/v1/chat/completions", requestedModel: body.model, stream });
  ctx.setClient({ ip: "203.0.113.9", userAgent: "test-client/1.0", clientHash: "hash123", info: { app: "TestApp" } });
  await ctx.setApiKey(null);
  const result = await handleChatCore({
    body,
    modelInfo: { provider: "deepseek", model: "deepseek-chat" },
    credentials,
    log: noopLog,
    connectionId: "conn-1",
    apiKey: null,
    clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: { accept: stream ? "text/event-stream" : "application/json" } },
    sourceFormatOverride: "openai",
    rtkEnabled: false,
    headroomEnabled: false,
    cavemanEnabled: false,
    ponytailEnabled: false,
    pxpipeEnabled: false,
    requestLog: ctx,
  });
  return { ctx, result };
}

describe("request log integration with chatCore", () => {
  it("records a non-streaming success with provider usage, cost and upstream request id", async () => {
    executeMock.mockResolvedValue({
      response: new Response(JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 600 } },
      }), { status: 200, headers: { "content-type": "application/json", "x-request-id": "up-ok-1" } }),
      url: "https://api.deepseek.com/chat/completions",
      headers: {},
      transformedBody: null,
    });

    const { ctx, result } = await runCore({ stream: false });
    expect(result.success).toBe(true);
    await finalizeRequestLog(ctx, result.response);
    const row = await repo.getRequestLogById(ctx.entry.id);

    expect(row).toMatchObject({
      status: 200,
      provider: "deepseek",
      account: "acc-1",
      connectionId: "conn-1",
      model: "deepseek-chat",
      usageSource: "provider",
      upstreamRequestId: "up-ok-1",
      errorKind: null,
      errorBody: null,
    });
    expect(row.tokens).toMatchObject({ prompt: 1000, out: 100, cacheRead: 600 });
    expect(row.cost).toBeGreaterThan(0);
    expect(row.attempts).toHaveLength(1);
    expect(row.attempts[0]).toMatchObject({ status: 200, provider: "deepseek", account: "acc-1" });
    expect(row.client).toMatchObject({ app: "TestApp", ip: "203.0.113.9" });
  });

  it("records an upstream 503 with scrubbed error body, retry-after and request id", async () => {
    executeMock.mockResolvedValue({
      response: new Response(JSON.stringify({
        error: { message: `overloaded; authorization=Bearer sk-provider-secret-12345678` },
      }), {
        status: 503,
        headers: { "content-type": "application/json", "x-request-id": "up-err-503", "retry-after": "30" },
      }),
      url: "https://api.deepseek.com/chat/completions",
      headers: {},
      transformedBody: null,
    });

    const { ctx, result } = await runCore({ stream: false });
    expect(result.success).toBe(false);
    expect(result.status).toBe(503);
    await finalizeRequestLog(ctx, result.response);
    const row = await repo.getRequestLogById(ctx.entry.id);

    expect(row).toMatchObject({
      status: 503,
      errorKind: "upstream",
      usageSource: "none",
      tokens: null,
      cost: 0,
      upstreamRequestId: "up-err-503",
      retryAfter: "30",
    });
    expect(row.errorBody).toContain("overloaded");
    expect(row.errorBody).not.toContain("sk-provider-secret");
    expect(row.attempts[0]).toMatchObject({ status: 503, provider: "deepseek", account: "acc-1" });
    expect(JSON.stringify(row)).not.toContain("sk-provider-secret");
  });

  it("records a transport failure from executor.execute as 502 transport", async () => {
    executeMock.mockRejectedValue(new Error("connect ECONNRESET"));
    const { ctx, result } = await runCore({ stream: false });
    expect(result.success).toBe(false);
    expect(result.status).toBe(502);
    await finalizeRequestLog(ctx, result.response);
    const row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({ status: 502, errorKind: "transport", usageSource: "none", tokens: null });
    expect(row.errorBody).toContain("ECONNRESET");
    expect(row.attempts[0]).toMatchObject({ status: 502, errorKind: "transport" });
  });

  it("records a streaming success with tokens and ttft once the stream completes", async () => {
    const sse = [
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hi"}}]}',
      "",
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":600}}}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    executeMock.mockResolvedValue({
      response: new Response(sse, { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "up-stream-1" } }),
      url: "https://api.deepseek.com/chat/completions",
      headers: {},
      transformedBody: null,
    });

    const { ctx, result } = await runCore({ stream: true });
    expect(result.success).toBe(true);
    await finalizeRequestLog(ctx, result.response);
    // Before the stream is consumed the row exists with status 200 but no usage yet.
    let row = await repo.getRequestLogById(ctx.entry.id);
    expect(row).toMatchObject({ status: 200, usageSource: "none", upstreamRequestId: "up-stream-1" });

    const text = await result.response.text();
    expect(text).toContain("[DONE]");
    await ctx.flush();
    row = await repo.getRequestLogById(ctx.entry.id);

    expect(row).toMatchObject({ status: 200, usageSource: "provider", upstreamRequestId: "up-stream-1" });
    expect(row.tokens).toMatchObject({ prompt: 1000, out: 20, cacheRead: 600 });
    expect(row.ttft).toBeGreaterThanOrEqual(0);
    expect(row.durationMs).toBeGreaterThanOrEqual(0);
    expect(row.cost).toBeGreaterThan(0);
  });

  it("flags a streaming success with no provider usage as missing instead of trusting estimates", async () => {
    const sse = [
      'data: {"id":"c2","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hello world"}}]}',
      "",
      'data: {"id":"c2","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    executeMock.mockResolvedValue({
      response: new Response(sse, { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "up-stream-missing" } }),
      url: "https://api.deepseek.com/chat/completions",
      headers: {},
      transformedBody: null,
    });

    const { ctx, result } = await runCore({ stream: true });
    await finalizeRequestLog(ctx, result.response);
    await result.response.text();
    await ctx.flush();
    const row = await repo.getRequestLogById(ctx.entry.id);

    expect(row).toMatchObject({
      status: 200,
      usageSource: "missing",
      tokens: null,
      cost: 0,
      upstreamRequestId: "up-stream-missing",
    });
  });
});
