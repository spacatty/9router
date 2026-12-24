import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { saveRequestDetail, saveRequestUsage } = await import("@/lib/usageDb.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { translateNonStreamingResponse, handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { extractUsageFromResponse, formatDoneLine, saveUsageStats } = await import("../../open-sse/handlers/chatCore/requestDetail.js");
const { openAICompletionToClaudeMessage } = await import("../../open-sse/translator/concerns/claudeMessage.js");
const { calculateCostFromTokens } = await import("../../open-sse/providers/pricing.js");
const {
  canonicalizeUsage,
  extractUsage,
  mergeUsage,
  estimateInputTokens,
  estimateUsage,
  isClaudePromptCacheInclusive,
} = await import("../../open-sse/utils/usageTracking.js");
const {
  createSSEStream,
  createPassthroughStreamWithLogger,
  createSSETransformStreamWithLogger,
} = await import("../../open-sse/utils/stream.js");
const { openaiToClaudeResponse } = await import("../../open-sse/translator/response/openai-to-claude.js");

function responsesSSE(output, usage) {
  const evt = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  return (
    evt("response.created", { response: { id: "resp_fix", created_at: 1700000000 } }) +
    output.map((item, output_index) => evt("response.output_item.done", { item, output_index })).join("") +
    evt("response.completed", { response: { usage } })
  );
}

describe("1. sseToJsonHandler Responses SSE canonical usage regression", () => {
  beforeEach(() => vi.clearAllMocks());

  it("preserves prompt_tokens and completion_tokens for OpenAI, Claude, Gemini clients and requestDetail", async () => {
    const raw = responsesSSE(
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
      { input_tokens: 5344, output_tokens: 120, total_tokens: 5464 }
    );

    const res = await handleForcedSSEToJson({
      providerResponse: new Response(raw, { headers: { "content-type": "text/event-stream" } }),
      provider: "codex",
      model: "gpt-5",
      sourceFormat: FORMATS.OPENAI,
      targetFormat: FORMATS.OPENAI_RESPONSES,
      body: { model: "gpt-5", stream: false, messages: [] },
      stream: false,
      requestBodyBytes: 20000,
      requestStartTime: Date.now(),
      connectionId: "conn-1",
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      trackDone: vi.fn(),
      appendLog: vi.fn(),
    });

    expect(res.success).toBe(true);
    const body = await res.response.json();
    expect(body.usage).toEqual({
      prompt_tokens: 5344,
      completion_tokens: 120,
      total_tokens: 5464,
    });

    // Request detail must also record real completion_tokens (not 0)
    expect(saveRequestDetail).toHaveBeenCalledTimes(1);
    expect(saveRequestDetail.mock.calls[0][0].tokens).toEqual({
      prompt_tokens: 5344,
      completion_tokens: 120,
    });
  });
});

describe("2. nonStreamingHandler & claudeMessage usage translation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("Gemini -> OpenAI uses toOpenAIUsage (thoughtsTokenCount goes into completion_tokens, not prompt_tokens)", () => {
    const out = translateNonStreamingResponse(
      {
        candidates: [{ content: { role: "model", parts: [{ text: "42" }] }, finishReason: "STOP" }],
        usageMetadata: {
          promptTokenCount: 1000,
          candidatesTokenCount: 40,
          thoughtsTokenCount: 60,
          cachedContentTokenCount: 300,
          totalTokenCount: 1100,
        },
        modelVersion: "gemini-2.5-pro",
      },
      FORMATS.GEMINI,
      FORMATS.OPENAI
    );

    expect(out.usage).toEqual({
      prompt_tokens: 1000,
      completion_tokens: 100,
      total_tokens: 1100,
      prompt_tokens_details: { cached_tokens: 300 },
      completion_tokens_details: { reasoning_tokens: 60 },
    });
  });

  it("Claude -> OpenAI uses toOpenAIUsage (preserves cache read & creation details)", () => {
    const out = translateNonStreamingResponse(
      {
        id: "msg_1",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "hi" }],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 100,
          output_tokens: 25,
          cache_read_input_tokens: 500,
          cache_creation_input_tokens: 50,
        },
      },
      FORMATS.CLAUDE,
      FORMATS.OPENAI
    );

    expect(out.usage).toEqual({
      prompt_tokens: 650,
      completion_tokens: 25,
      total_tokens: 675,
      prompt_tokens_details: { cached_tokens: 500, cache_creation_tokens: 50 },
    });
  });

  it("OpenAI -> Claude non-streaming subtracts cached + cache_creation from prompt_tokens and surfaces cache fields", () => {
    const msg = openAICompletionToClaudeMessage({
      id: "chatcmpl-123",
      model: "gpt-4o",
      choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 50,
        prompt_tokens_details: { cached_tokens: 600, cache_creation_tokens: 100 },
      },
    });

    expect(msg.usage).toEqual({
      input_tokens: 300,
      output_tokens: 50,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 100,
    });
  });

  it("OpenAI -> Claude handles top-level canonical cached_tokens / cache_creation_input_tokens too", () => {
    const msg = openAICompletionToClaudeMessage({
      id: "chatcmpl-456",
      model: "claude-sonnet-4-6",
      choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 11200,
        completion_tokens: 80,
        cached_tokens: 11000,
        cache_creation_input_tokens: 50,
      },
    });

    expect(msg.usage).toEqual({
      input_tokens: 150,
      output_tokens: 80,
      cache_read_input_tokens: 11000,
      cache_creation_input_tokens: 50,
    });
  });

  it("nonStreamingHandler only buffers estimated usage, never real provider usage", async () => {
    const mkRes = (usage) =>
      handleNonStreamingResponse({
        providerResponse: new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
            usage,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
        provider: "openai",
        model: "gpt-4o",
        sourceFormat: FORMATS.OPENAI,
        targetFormat: FORMATS.OPENAI,
        body: { stream: false },
        stream: false,
        requestBodyBytes: 400,
        requestStartTime: Date.now(),
        connectionId: "c1",
        apiKey: "k",
        clientRawRequest: null,
        onRequestSuccess: () => {},
        reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
        trackDone: () => {},
        appendLog: () => {},
      });

    const real = await (await mkRes({ prompt_tokens: 42, completion_tokens: 10, total_tokens: 52 })).response.json();
    expect(real.usage).toEqual({ prompt_tokens: 42, completion_tokens: 10, total_tokens: 52 });

    const est = await (await mkRes({ prompt_tokens: 42, completion_tokens: 10, total_tokens: 52, estimated: true })).response.json();
    expect(est.usage.prompt_tokens).toBe(2042);
    expect(est.usage.total_tokens).toBe(2052);
  });
});

describe("3. pricing, Gemini thoughts canonicalization, requestBodyBytes & mergeUsage", () => {
  it("Gemini extractUsage and extractUsageFromResponse + canonicalizeUsage produce reasoning-inclusive completion_tokens", () => {
    const meta = {
      promptTokenCount: 1000,
      candidatesTokenCount: 40,
      thoughtsTokenCount: 60,
      cachedContentTokenCount: 200,
      totalTokenCount: 1100,
    };

    const fromStream = canonicalizeUsage(extractUsage({ usageMetadata: meta }));
    expect(fromStream).toEqual({
      prompt_tokens: 1000,
      completion_tokens: 100,
      total_tokens: 1100,
      cached_tokens: 200,
      cache_creation_input_tokens: 0,
      reasoning_tokens: 60,
    });

    const rawNonStream = extractUsageFromResponse({ response: { usageMetadata: meta } });
    // Enumerable shape preserved for #3260 compatibility
    expect(rawNonStream).toEqual({
      prompt_tokens: 1000,
      completion_tokens: 40,
      cached_tokens: 200,
      reasoning_tokens: 60,
    });

    const fromNonStream = canonicalizeUsage(rawNonStream);
    expect(fromNonStream).toEqual(fromStream);
    // Idempotent on second pass
    expect(canonicalizeUsage(fromNonStream)).toEqual(fromStream);

    // Cost bills 40 non-reasoning at output rate + 60 reasoning at reasoning rate (no double-charge!)
    const pricing = { input: 1, output: 10, cached: 0.25, reasoning: 10 };
    const cost = calculateCostFromTokens(fromNonStream, pricing);
    const expected = (800 * 1 + 200 * 0.25 + 40 * 10 + 60 * 10) / 1_000_000;
    expect(cost).toBeCloseTo(expected, 12);
  });

  it("requestBodyBytes avoids JSON.stringify(requestBody) in estimateInputTokens, estimateUsage, and isClaudePromptCacheInclusive", () => {
    // Object whose JSON.stringify would throw if called!
    const throwingBody = {};
    Object.defineProperty(throwingBody, "boom", {
      enumerable: true,
      get() {
        throw new Error("should not stringify requestBody when requestBodyBytes is provided");
      },
    });

    expect(estimateInputTokens(throwingBody, 4000)).toBe(1000);
    const est = estimateUsage(throwingBody, 40, FORMATS.OPENAI, 4000);
    expect(est.prompt_tokens).toBe(3000); // 1000 + 2000 buffer
    expect(est.completion_tokens).toBe(10);
    expect(est.estimated).toBe(true);

    // 400,000 bytes -> ~100,000 tokens -> detects cache-inclusive Claude proxy without stringify
    expect(
      isClaudePromptCacheInclusive(86377, 83682, 0, {
        model: "custom-proxy",
        requestBody: throwingBody,
        requestBodyBytes: 400000,
      })
    ).toBe(true);

    // formatDoneLine and saveUsageStats forward requestBodyBytes cleanly
    const line = formatDoneLine({
      usage: { prompt_tokens: 86377, completion_tokens: 122, cache_read_input_tokens: 83682, cache_creation_input_tokens: 0 },
      latency: { total: 500 },
      model: "custom-proxy",
      requestBody: throwingBody,
      requestBodyBytes: 400000,
    });
    expect(line).toContain("IN 86377 (CACHE ↻83682)");

    saveRequestUsage.mockClear();
    saveUsageStats({
      provider: "anthropic",
      model: "custom-proxy",
      tokens: { prompt_tokens: 86377, completion_tokens: 122, cache_read_input_tokens: 83682, cache_creation_input_tokens: 0 },
      requestBody: throwingBody,
      requestBodyBytes: 400000,
      silent: true,
    });
    expect(saveRequestUsage).toHaveBeenCalledTimes(1);
    expect(saveRequestUsage.mock.calls[0][0].tokens.prompt_tokens).toBe(86377);
  });

  it("mergeUsage lets real provider usage replace an earlier estimated usage", () => {
    const estimated = { prompt_tokens: 2050, completion_tokens: 5, total_tokens: 2055, estimated: true };
    const real = { prompt_tokens: 120, completion_tokens: 18, cached_tokens: 80 };
    const merged = mergeUsage(estimated, real);
    expect(merged).toEqual(real);
    expect(merged.estimated).toBeUndefined();

    // Reverse: real usage is never overwritten by an estimate
    expect(mergeUsage(real, estimated)).toEqual(real);
  });
});

describe("4. stream.js usage accuracy, batching, captureContent, and openai-to-claude trailing usage", () => {
  async function collectStream(transformStream, rawChunks) {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const input = new ReadableStream({
      start(controller) {
        for (const c of rawChunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    const reader = input.pipeThrough(transformStream).getReader();
    const enqueuedChunks = [];
    let full = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const str = decoder.decode(value, { stream: true });
      enqueuedChunks.push(str);
      full += str;
    }
    full += decoder.decode();
    return { full, enqueuedChunks };
  }

  it("passthrough mode does NOT inject estimated usage on finish_reason and captures trailing real usage without +2000 buffer", async () => {
    let completed = null;
    const stream = createPassthroughStreamWithLogger(
      "openai",
      null,
      "gpt-4o",
      "conn-1",
      { messages: [{ role: "user", content: "hi" }] },
      (contentObj, usage, _ttft, meta) => {
        completed = { contentObj, usage, meta };
      },
      null,
      null,
      null,
      100
    );

    const sse = [
      `data: ${JSON.stringify({ id: "chatcmpl-12345678", choices: [{ index: 0, delta: { content: "Hello" } }] })}\n\n` +
        `data: ${JSON.stringify({ id: "chatcmpl-12345678", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
        `data: ${JSON.stringify({ id: "chatcmpl-12345678", choices: [], usage: { prompt_tokens: 150, completion_tokens: 12, total_tokens: 162, prompt_tokens_details: { cached_tokens: 100 } } })}\n\n` +
        `data: [DONE]\n\n`,
    ];

    const { full, enqueuedChunks } = await collectStream(stream, sse);

    // Output from a single upstream chunk was batched into ONE enqueue!
    expect(enqueuedChunks).toHaveLength(1);

    // Finish chunk was NOT injected with fake +2000 usage
    const dataFrames = full
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)));
    expect(dataFrames[1].choices[0].finish_reason).toBe("stop");
    expect(dataFrames[1].usage).toBeUndefined();
    expect(dataFrames[2].usage.prompt_tokens).toBe(150);

    // onStreamComplete got exact real usage, not estimated
    expect(completed.usage.prompt_tokens).toBe(150);
    expect(completed.usage.completion_tokens).toBe(12);
    expect(completed.usage.cached_tokens).toBe(100);
    expect(completed.usage.estimated).toBeUndefined();
    expect(completed.meta.reported).toBe(true);
    expect(completed.meta.usageSource).toBe("provider");
  });

  it("passthrough mode does NOT add +2000 buffer when real usage arrives on the finish_reason chunk", async () => {
    let completed = null;
    const stream = createPassthroughStreamWithLogger(
      "openai",
      null,
      "gpt-4o",
      "conn-1",
      null,
      (_c, usage) => {
        completed = usage;
      }
    );

    const sse = [
      `data: ${JSON.stringify({ id: "chatcmpl-12345678", choices: [{ index: 0, delta: { content: "Ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 } })}\n\ndata: [DONE]\n\n`,
    ];
    const { full } = await collectStream(stream, sse);
    const frame = JSON.parse(full.split("\n").find((l) => l.startsWith("data: {")).slice(6));
    expect(frame.usage).toEqual({ prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 });
    expect(completed.prompt_tokens).toBe(50);
  });

  it("translate mode (OpenAI -> Claude) captures trailing usage-only chunk without poisoning state.usage", async () => {
    let completed = null;
    const stream = createSSETransformStreamWithLogger(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "openai",
      null,
      null,
      "gpt-4o",
      "conn-1",
      { messages: [{ role: "user", content: "hello" }] },
      (contentObj, usage, _ttft, meta) => {
        completed = { contentObj, usage, meta };
      },
      null,
      null,
      null,
      null,
      400
    );

    const sse = [
      `data: ${JSON.stringify({ id: "chatcmpl-12345678", model: "gpt-4o", choices: [{ index: 0, delta: { content: "Hi" } }] })}\n\n` +
        `data: ${JSON.stringify({ id: "chatcmpl-12345678", model: "gpt-4o", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
        `data: ${JSON.stringify({ id: "chatcmpl-12345678", model: "gpt-4o", choices: [], usage: { prompt_tokens: 300, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } } })}\n\n` +
        `data: [DONE]\n\n`,
    ];

    const { enqueuedChunks } = await collectStream(stream, sse);
    // Batched into 1 enqueue for the entire incoming chunk
    expect(enqueuedChunks).toHaveLength(1);

    expect(completed.meta.reported).toBe(true);
    expect(completed.meta.usageSource).toBe("provider");
    expect(completed.usage).toEqual({
      input_tokens: 200,
      output_tokens: 20,
      cache_read_input_tokens: 100,
    });
  });

  it("openaiToClaudeResponse captures usage on trailing choices:[] chunk directly", () => {
    const state = { toolCalls: new Map(), nextBlockIndex: 0 };
    const out = openaiToClaudeResponse(
      {
        choices: [],
        usage: {
          prompt_tokens: 500,
          completion_tokens: 40,
          prompt_tokens_details: { cached_tokens: 350, cache_creation_tokens: 50 },
        },
      },
      state
    );
    expect(out).toBeNull();
    expect(state.usage).toEqual({
      input_tokens: 100,
      output_tokens: 40,
      cache_read_input_tokens: 350,
      cache_creation_input_tokens: 50,
    });
  });

  it("captureContent=false skips string accumulation while still tracking totalContentLength for fallback estimation", async () => {
    let completed = null;
    const stream = createSSEStream({
      mode: "passthrough",
      provider: "openai",
      requestBodyBytes: 800,
      captureContent: false,
      onStreamComplete: (contentObj, usage, _ttft, meta) => {
        completed = { contentObj, usage, meta };
      },
    });

    const sse = [
      `data: ${JSON.stringify({ id: "chatcmpl-12345678", choices: [{ index: 0, delta: { content: "12345678", reasoning_content: "abcdefgh" } }] })}\n\n` +
        `data: ${JSON.stringify({ id: "chatcmpl-12345678", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
        `data: [DONE]\n\n`,
    ];

    await collectStream(stream, sse);
    expect(completed.contentObj).toEqual({ content: "", thinking: "" });
    expect(completed.meta.estimated).toBe(true);
    // 800 bytes / 4 = 200 + 2000 buffer = 2200; 16 chars / 4 = 4 output tokens
    expect(completed.usage.prompt_tokens).toBe(2200);
    expect(completed.usage.completion_tokens).toBe(4);
  });
});
