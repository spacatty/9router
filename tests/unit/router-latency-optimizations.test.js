import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_KEEPALIVE_TIMEOUT_MS,
  resolveKeepAliveTimeouts,
  SKIP_PATTERNS,
} from "../../open-sse/config/runtimeConfig.js";
import {
  xxHash64,
  computeCch,
  signClaudeBody,
  takePreSerializedBody,
  applyClaudeRequestHeaders,
} from "../../open-sse/utils/claudeCloaking.js";
import { handleBypassRequest } from "../../open-sse/utils/bypassHandler.js";
import {
  createStreamController,
  pipeWithDisconnect,
} from "../../open-sse/utils/streamHandler.js";
import { handleComboChat } from "../../open-sse/services/combo.js";
import { refreshWithRetry } from "../../open-sse/services/tokenRefresh.js";

// Reference BigInt xxHash64 implementation to verify 100% bit-exactness of the 32-bit fast path.
const REF_MASK64 = (1n << 64n) - 1n;
const REF_P1 = 0x9E3779B185EBCA87n;
const REF_P2 = 0xC2B2AE3D27D4EB4Fn;
const REF_P3 = 0x165667B19E3779F9n;
const REF_P4 = 0x85EBCA77C2B2AE63n;
const REF_P5 = 0x27D4EB2F165667C5n;
const refRotl = (v, b) => ((v << b) | (v >> (64n - b))) & REF_MASK64;
const refRound = (acc, inp) => (refRotl((acc + inp * REF_P2) & REF_MASK64, 31n) * REF_P1) & REF_MASK64;
const refMerge = (acc, val) => ((acc ^ refRound(0n, val)) * REF_P1 + REF_P4) & REF_MASK64;

function referenceXxHash64(buffer, seed = 0n) {
  const length = buffer.length;
  let offset = 0;
  let hash;
  if (length >= 32) {
    let v1 = (seed + REF_P1 + REF_P2) & REF_MASK64;
    let v2 = (seed + REF_P2) & REF_MASK64;
    let v3 = seed & REF_MASK64;
    let v4 = (seed - REF_P1) & REF_MASK64;
    const limit = length - 32;
    while (offset <= limit) {
      v1 = refRound(v1, buffer.readBigUInt64LE(offset)); offset += 8;
      v2 = refRound(v2, buffer.readBigUInt64LE(offset)); offset += 8;
      v3 = refRound(v3, buffer.readBigUInt64LE(offset)); offset += 8;
      v4 = refRound(v4, buffer.readBigUInt64LE(offset)); offset += 8;
    }
    hash = (refRotl(v1, 1n) + refRotl(v2, 7n) + refRotl(v3, 12n) + refRotl(v4, 18n)) & REF_MASK64;
    hash = refMerge(hash, v1);
    hash = refMerge(hash, v2);
    hash = refMerge(hash, v3);
    hash = refMerge(hash, v4);
  } else {
    hash = (seed + REF_P5) & REF_MASK64;
  }
  hash = (hash + BigInt(length)) & REF_MASK64;
  while (offset + 8 <= length) {
    hash ^= refRound(0n, buffer.readBigUInt64LE(offset));
    hash = (refRotl(hash, 27n) * REF_P1 + REF_P4) & REF_MASK64;
    offset += 8;
  }
  if (offset + 4 <= length) {
    hash ^= (BigInt(buffer.readUInt32LE(offset)) * REF_P1) & REF_MASK64;
    hash = (refRotl(hash, 23n) * REF_P2 + REF_P3) & REF_MASK64;
    offset += 4;
  }
  while (offset < length) {
    hash ^= (BigInt(buffer[offset]) * REF_P5) & REF_MASK64;
    hash = (refRotl(hash, 11n) * REF_P1) & REF_MASK64;
    offset += 1;
  }
  hash ^= hash >> 33n;
  hash = (hash * REF_P2) & REF_MASK64;
  hash ^= hash >> 29n;
  hash = (hash * REF_P3) & REF_MASK64;
  hash ^= hash >> 32n;
  return hash & REF_MASK64;
}

function deterministicBuffer(len) {
  const buf = Buffer.allocUnsafe(len);
  let x = 0x12345678;
  for (let i = 0; i < len; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = (x >>> 24) & 0xFF;
  }
  return buf;
}

describe("1. Keep-Alive 30s default", () => {
  it("defaults DEFAULT_KEEPALIVE_TIMEOUT_MS to 30s", () => {
    expect(DEFAULT_KEEPALIVE_TIMEOUT_MS).toBe(30_000);
    expect(resolveKeepAliveTimeouts()).toEqual({
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 30_000,
    });
  });
});

describe("2. Claude OAuth hot path: fast xxHash64 + pre-serialized body + header dedup", () => {
  it("xxHash64 is 100% bit-exact against BigInt reference across edge sizes and seeds", () => {
    const sizes = [0, 1, 3, 4, 7, 8, 15, 31, 32, 33, 63, 64, 1024, 100 * 1024];
    const seeds = [0n, 0x4D659218E32A3268n, 0xFFFFFFFFFFFFFFFFn, 0x8000000000000001n];

    for (const size of sizes) {
      const buf = deterministicBuffer(size);
      for (const seed of seeds) {
        expect(xxHash64(buf, seed)).toBe(referenceXxHash64(buf, seed));
      }
    }
  });

  it("computeCch matches reference xxHash64 over transformed view", () => {
    const samples = [
      JSON.stringify({ model: "claude-opus-4-6", max_tokens: 4096, messages: [{ role: "user", content: "hello" }] }),
      JSON.stringify({ messages: [{ role: "user", content: "no model or max_tokens here" }] }),
      JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "a".repeat(2000) }], max_tokens: 16000 }),
    ];
    const seed = 0x4D659218E32A3268n;
    for (const sample of samples) {
      const view = sample
        .replace(/"model":"[^"]*"/g, '"model":""')
        .replace(/"max_tokens":\d+,|,?"max_tokens":\d+/g, "");
      const expected = (referenceXxHash64(Buffer.from(view, "utf8"), seed) & 0xFFFFFn).toString(16).padStart(5, "0");
      expect(computeCch(sample)).toBe(expected);
    }
  });

  it("signClaudeBody caches pre-serialized JSON byte-for-byte identical to JSON.stringify(result)", () => {
    const bodies = [
      {
        model: "claude-opus-4-6",
        max_tokens: 8192,
        system: [
          { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.337.abc; cc_entrypoint=cli; cch=00000;" },
          { type: "text", text: "You are Claude Code." },
        ],
        messages: [{ role: "user", content: "Hello with \"quotes\" and unicode \u2603 and \\slashes\\" }],
      },
      {
        model: "claude-sonnet-4-6",
        system: "x-anthropic-billing-header: cc_version=2.1.337.def; cc_entrypoint=cli;",
        messages: [{ role: "user", content: "Plain string system" }],
      },
    ];

    for (const body of bodies) {
      const signed = signClaudeBody(body);
      const cached = takePreSerializedBody(signed);
      expect(cached).toBe(JSON.stringify(signed));
      // One-shot take deletes the entry.
      expect(takePreSerializedBody(signed)).toBeNull();
    }
  });

  it("signClaudeBody skips pre-serialization cache when billing placeholder appears ambiguously in user content", () => {
    const dupBilling = "x-anthropic-billing-header: cc_version=2.1.337.abc; cc_entrypoint=cli; cch=00000;";
    const signed = signClaudeBody({
      model: "claude-opus-4-6",
      system: [{ type: "text", text: dupBilling }],
      messages: [{ role: "user", content: dupBilling }],
    });
    expect(takePreSerializedBody(signed)).toBeNull();
    expect(signed.messages[0].content).toBe(dupBilling);
    expect(signed.system[0].text).not.toBe(dupBilling);
  });

  it("applyClaudeRequestHeaders preserves native client detection for both beta and fingerprint headers", () => {
    const headers = {};
    const body = {
      system: [{ type: "text", text: "x-anthropic-billing-header: cc_version=2.1.337.abc; cc_entrypoint=cli; cch=12345;" }],
      metadata: { user_id: '{"session_id":"sess-1"}' },
    };
    const credentials = {
      accessToken: "sk-ant-oat-test",
      rawHeaders: {
        "user-agent": "claude-cli/2.1.337 (external, cli)",
        "x-app": "cli",
        "anthropic-beta": "claude-code-20250219,custom-future-beta-2026",
        "x-client-request-id": "req-42",
      },
    };
    applyClaudeRequestHeaders(headers, "claude", "claude-opus-5", body, credentials);
    expect(headers["Anthropic-Beta"]).toContain("custom-future-beta-2026");
    expect(headers["Anthropic-Beta"]).toContain("oauth-2025-04-20");
    expect(headers["x-client-request-id"]).toBe("req-42");
  });
});

describe("3. BaseExecutor pre-serialized body reuse, bodyBytes, and multi-account failover", () => {
  afterEach(() => {
    vi.doUnmock("../../open-sse/utils/proxyFetch.js");
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("uses pre-serialized body from signClaudeBody without double JSON.stringify and returns bodyBytes", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 200, ok: true, headers: { get: () => "application/json" } });
    vi.doMock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => fetchMock(...args) }));
    vi.resetModules();

    const { BaseExecutor } = await import("../../open-sse/executors/base.js");
    const { signClaudeBody: signMod } = await import("../../open-sse/utils/claudeCloaking.js");

    class SignedExecutor extends BaseExecutor {
      transformRequest(_m, b) { return signMod(b); }
    }

    const ex = new SignedExecutor("claude", { baseUrl: "https://api.anthropic.com/v1/messages" });
    const stringifySpy = vi.spyOn(JSON, "stringify");

    const input = {
      model: "claude-opus-4-6",
      max_tokens: 1024,
      system: [{ type: "text", text: "x-anthropic-billing-header: cc_version=2.1.337.abc; cc_entrypoint=cli; cch=00000;" }],
      messages: [{ role: "user", content: "hello world" }],
    };
    const res = await ex.execute({ model: "claude-opus-4-6", body: input, stream: true, credentials: { accessToken: "tok" } });

    const fullBodyCalls = stringifySpy.mock.calls.filter(([arg]) => arg && typeof arg === "object" && "messages" in arg);
    expect(fullBodyCalls).toHaveLength(1);
    stringifySpy.mockRestore();

    const sentBody = fetchMock.mock.calls[0][1].body;
    expect(sentBody).toBe(JSON.stringify(res.transformedBody));
    expect(res.bodyBytes).toBe(sentBody.length);
  });

  it("skips 503/504 sleeps and caps 502/network to 1 fast fresh-socket retry when availableAccountCount > 1", async () => {
    const fetchMock = vi.fn();
    vi.doMock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => fetchMock(...args) }));
    vi.resetModules();

    const { BaseExecutor } = await import("../../open-sse/executors/base.js");
    const ex = new BaseExecutor("openai", {
      baseUrl: "https://api.example.com/v1/chat/completions",
      retry: {
        502: { attempts: 3, delayMs: 3000 },
        503: { attempts: 3, delayMs: 2000 },
        504: { attempts: 2, delayMs: 3000 },
      },
    });

    // 503 with availableAccountCount: 2 -> immediate return (0 retries, 0ms sleep)
    fetchMock.mockResolvedValue({ status: 503, ok: false, headers: { get: () => "application/json" } });
    const t0 = Date.now();
    const res503 = await ex.execute({
      model: "m",
      body: { messages: [] },
      stream: false,
      credentials: { apiKey: "k", availableAccountCount: 2 },
    });
    expect(res503.response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - t0).toBeLessThan(500);

    // 504 with availableAccountCount: 3 -> immediate return
    fetchMock.mockReset().mockResolvedValue({ status: 504, ok: false, headers: { get: () => "application/json" } });
    const res504 = await ex.execute({
      model: "m",
      body: { messages: [] },
      stream: false,
      credentials: { apiKey: "k", availableAccountCount: 3 },
    });
    expect(res504.response.status).toBe(504);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 502 with availableAccountCount: 2 -> at most 1 fast fresh-socket retry (2 calls total, no 3s sleep)
    fetchMock.mockReset().mockResolvedValue({ status: 502, ok: false, headers: { get: () => "application/json" } });
    const t502 = Date.now();
    const res502 = await ex.execute({
      model: "m",
      body: { messages: [] },
      stream: false,
      credentials: { apiKey: "k", availableAccountCount: 2 },
    });
    expect(res502.response.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][2]).toEqual({ forceFreshSocket: true });
    expect(Date.now() - t502).toBeLessThan(500);

    // Single account (availableAccountCount: 1) preserves full configured retries
    const exFast = new BaseExecutor("openai", {
      baseUrl: "https://api.example.com/v1/chat/completions",
      retry: { 503: { attempts: 2, delayMs: 0 } },
    });
    fetchMock.mockReset().mockResolvedValue({ status: 503, ok: false, headers: { get: () => "application/json" } });
    await exFast.execute({
      model: "m",
      body: { messages: [] },
      stream: false,
      credentials: { apiKey: "k", availableAccountCount: 1 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3); // initial + 2 retries
  });
});

describe("4. pipeWithDisconnect eliminates per-chunk timer churn", () => {
  it("allocates a single stall timer across many chunks instead of re-arming every chunk", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const ctrl = createStreamController({ provider: "openai", model: "test" });

    const chunkCount = 120;
    let i = 0;
    const upstream = new ReadableStream({
      pull(controller) {
        if (i >= chunkCount) { controller.close(); return; }
        controller.enqueue(new TextEncoder().encode(`data: {"i":${i}}\n\n`));
        i++;
      },
    });

    const out = pipeWithDisconnect({ body: upstream }, new TransformStream(), ctrl, null, 5_000);
    const reader = out.getReader();
    let readChunks = 0;
    while (true) {
      const { done } = await reader.read();
      if (done) break;
      readChunks++;
    }

    expect(readChunks).toBe(chunkCount);
    // Only 1 initial stall timer was scheduled for the entire 120-chunk stream!
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    setTimeoutSpy.mockRestore();
  });

  it("still aborts accurately when upstream stalls mid-stream after emitting chunks", async () => {
    const ctrl = createStreamController({ provider: "openai", model: "test" });
    const upstream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
        setTimeout(() => {
          try { controller.enqueue(new TextEncoder().encode("data: 2\n\n")); } catch {}
        }, 20);
        ctrl.signal.addEventListener("abort", () => controller.error(new Error("aborted")), { once: true });
      },
    });

    let abortReason = null;
    const out = pipeWithDisconnect(
      { body: upstream },
      new TransformStream(),
      ctrl,
      (msg) => { abortReason = msg; return new TextEncoder().encode(`data: [ERR:${msg}]\n\n`); },
      60
    );

    const text = await new Response(out).text();
    expect(abortReason).toBe("stream stall timeout");
    expect(text).toContain("data: 1");
    expect(text).toContain("data: 2");
    expect(text).toContain("stream stall timeout");
  });
});

describe("5. bypassHandler scans per message/block without full-history concatenation", () => {
  const UA = "claude-cli/2.1.337 (external, cli)";

  it("matches SKIP_PATTERNS inside string and text-block user messages, ignoring assistant messages", () => {
    const pattern = SKIP_PATTERNS[0];

    // Assistant-only occurrence must NOT bypass
    const assistantOnly = handleBypassRequest({
      messages: [
        { role: "user", content: "normal question" },
        { role: "assistant", content: pattern },
      ],
    }, "claude-sonnet-4-6", UA);
    expect(assistantOnly).toBeNull();

    // User string occurrence bypasses
    const userString = handleBypassRequest({
      messages: [
        { role: "user", content: "first turn" },
        { role: "assistant", content: "reply" },
        { role: "user", content: `${pattern} hello` },
      ],
      stream: false,
    }, "claude-sonnet-4-6", UA);
    expect(userString?.success).toBe(true);

    // User array block occurrence bypasses
    const userBlocks = handleBypassRequest({
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", data: "AA==" } },
            { type: "text", text: `prefix ${pattern}` },
          ],
        },
      ],
      stream: false,
    }, "claude-sonnet-4-6", UA);
    expect(userBlocks?.success).toBe(true);
  });
});

describe("6. Combo latency optimizations", () => {
  const silentLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

  it("skips peekComboResponse on a single-model combo so reasoning tokens stream immediately", async () => {
    const enc = new TextEncoder();
    const reasoningFrame = `data: {"id":"x","choices":[{"index":0,"delta":{"reasoning_content":"step 1"},"finish_reason":null}]}\n\n`;
    let releaseContent;
    const contentGate = new Promise((r) => { releaseContent = r; });

    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(enc.encode(reasoningFrame));
        await contentGate;
        controller.enqueue(enc.encode(`data: {"id":"x","choices":[{"index":0,"delta":{"content":"final"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`));
        controller.close();
      },
    });

    const t0 = Date.now();
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "think" }] },
      models: ["openai/gpt-5"],
      handleSingleModel: async () => new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
      log: silentLog,
      comboName: "single-combo",
      comboStrategy: "fallback",
    });

    // Returned immediately without waiting on contentGate (which would otherwise block up to 45s)
    expect(Date.now() - t0).toBeLessThan(200);
    const reader = res.body.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("step 1");
    releaseContent();
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toContain("final");
    await reader.cancel();
  });

  it("respects pre-computed requiredCapabilities without scanning body", async () => {
    const seen = [];
    const res = await handleComboChat({
      // Text-only body, but caller explicitly passed requiredCapabilities = Set(["vision"])
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["deepseek/deepseek-chat", "anthropic/claude-sonnet-4.6"],
      requiredCapabilities: new Set(["vision"]),
      handleSingleModel: async (_b, m) => {
        seen.push(m);
        return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      log: silentLog,
      comboName: "precomputed-cap",
      comboStrategy: "fallback",
    });
    expect(res.ok).toBe(true);
    expect(seen).toEqual(["anthropic/claude-sonnet-4.6"]);
  });

  it("skips 503 transient cooldown sleep when rotating to a different provider", async () => {
    const t0 = Date.now();
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["openai/gpt-5", "anthropic/claude-sonnet-4.6"],
      handleSingleModel: async (_b, m) => {
        if (m.startsWith("openai/")) {
          return new Response(JSON.stringify({ error: { message: "overloaded" } }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "recovered" }, finish_reason: "stop" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      log: silentLog,
      comboName: "cross-provider-503",
      comboStrategy: "fallback",
    });
    expect(res.ok).toBe(true);
    // Previously slept 2000ms before rotating to anthropic!
    expect(Date.now() - t0).toBeLessThan(400);
  });
});

describe("7. Non-refreshable 401/403 fast-fail and refreshWithRetry unrecoverable stop", () => {
  afterEach(() => {
    vi.doUnmock("../../open-sse/executors/index.js");
    vi.doUnmock("../../open-sse/utils/requestLogger.js");
    vi.doUnmock("@/lib/usageDb.js");
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("refreshWithRetry stops immediately on unrecoverable error without sleeping", async () => {
    const fn = vi.fn().mockResolvedValue({ error: "invalid_grant" });
    const t0 = Date.now();
    const res = await refreshWithRetry(fn, 3, null);
    expect(res).toEqual({ error: "invalid_grant" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(Date.now() - t0).toBeLessThan(200);

    const throwingFn = vi.fn().mockRejectedValue({ error: "refresh_token_reused", message: "reused" });
    const t1 = Date.now();
    const res2 = await refreshWithRetry(throwingFn, 3, null);
    expect(res2).toBeNull();
    expect(throwingFn).toHaveBeenCalledTimes(1);
    expect(Date.now() - t1).toBeLessThan(200);
  });

  it("handleChatCore skips 3s refreshWithRetry sleep on 401 when connection has no refreshToken", async () => {
    const refreshMock = vi.fn().mockResolvedValue(null);
    const executeMock = vi.fn().mockResolvedValue({
      response: new Response(JSON.stringify({ error: { message: "invalid api key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
      url: "https://api.openai.com/v1/chat/completions",
      headers: {},
      transformedBody: {},
      bodyBytes: 42,
    });

    vi.doMock("../../open-sse/executors/index.js", () => ({
      getExecutor: () => ({ noAuth: false, execute: executeMock, refreshCredentials: refreshMock }),
    }));
    vi.doMock("../../open-sse/utils/requestLogger.js", () => ({
      createRequestLogger: async () => ({
        logClientRawRequest: vi.fn(),
        logRawRequest: vi.fn(),
        logTargetRequest: vi.fn(),
        logError: vi.fn(),
      }),
    }));
    vi.doMock("@/lib/usageDb.js", () => ({
      trackPendingRequest: vi.fn(() => ({ finish: vi.fn(), touch: vi.fn() })),
      appendRequestLog: vi.fn(async () => {}),
      saveRequestDetail: vi.fn(async () => {}),
    }));
    vi.resetModules();

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const t0 = Date.now();
    const result = await handleChatCore({
      body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hi" }] },
      modelInfo: { provider: "openai", model: "gpt-4o" },
      credentials: { apiKey: "sk-bad-key" }, // no refreshToken!
      sourceFormatOverride: "openai",
      skipBypassCheck: true,
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("handleChatCore respects skipBypassCheck=true for Warmup messages from claude-cli", async () => {
    const executeMock = vi.fn().mockResolvedValue({
      response: new Response(JSON.stringify({
        id: "chatcmpl-1",
        choices: [{ index: 0, message: { role: "assistant", content: "real upstream" }, finish_reason: "stop" }],
      }), { status: 200, headers: { "content-type": "application/json" } }),
      url: "https://api.openai.com/v1/chat/completions",
      headers: {},
      transformedBody: {},
      bodyBytes: 20,
    });

    vi.doMock("../../open-sse/executors/index.js", () => ({
      getExecutor: () => ({ noAuth: true, execute: executeMock }),
    }));
    vi.doMock("../../open-sse/utils/requestLogger.js", () => ({
      createRequestLogger: async () => ({
        logClientRawRequest: vi.fn(),
        logRawRequest: vi.fn(),
        logTargetRequest: vi.fn(),
        logProviderResponse: vi.fn(),
        logConvertedResponse: vi.fn(),
        logError: vi.fn(),
      }),
    }));
    vi.doMock("@/lib/usageDb.js", () => ({
      trackPendingRequest: vi.fn(() => ({ finish: vi.fn(), touch: vi.fn() })),
      appendRequestLog: vi.fn(async () => {}),
      saveRequestDetail: vi.fn(async () => {}),
      saveRequestUsage: vi.fn(async () => {}),
    }));
    vi.resetModules();

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const result = await handleChatCore({
      body: { model: "deepseek-chat", stream: false, messages: [{ role: "user", content: "Warmup" }] },
      modelInfo: { provider: "deepseek", model: "deepseek-chat" },
      credentials: { apiKey: "sk-key" },
      userAgent: "claude-cli/2.1.337 (external, cli)",
      sourceFormatOverride: "openai",
      skipBypassCheck: true,
    });

    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    const json = await result.response.json();
    expect(json.choices[0].message.content).toBe("real upstream");
  });
});
