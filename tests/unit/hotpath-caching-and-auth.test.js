import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalEnableRequestLogs = process.env.ENABLE_REQUEST_LOGS;

let dataDir;
let db;
let driver;
let settingsRepo;
let apiKeysRepo;
let combosRepo;
let nodesRepo;
let proxyPoolsRepo;
let pricingRepo;
let thinkingRepo;
let requestDetailsRepo;
let dbIndex;
let usageDb;
let requestLogMod;
let requestLogRepo;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-hotpath-"));
  process.env.DATA_DIR = dataDir;
  delete process.env.ENABLE_REQUEST_LOGS;
  delete global._dbAdapter;
  vi.resetModules();

  driver = await import("@/lib/db/driver.js");
  db = await driver.getAdapter();
  settingsRepo = await import("@/lib/db/repos/settingsRepo.js");
  apiKeysRepo = await import("@/lib/db/repos/apiKeysRepo.js");
  combosRepo = await import("@/lib/db/repos/combosRepo.js");
  nodesRepo = await import("@/lib/db/repos/nodesRepo.js");
  proxyPoolsRepo = await import("@/lib/db/repos/proxyPoolsRepo.js");
  pricingRepo = await import("@/lib/db/repos/pricingRepo.js");
  thinkingRepo = await import("@/lib/db/repos/thinkingRepo.js");
  requestDetailsRepo = await import("@/lib/db/repos/requestDetailsRepo.js");
  dbIndex = await import("@/lib/db/index.js");
  usageDb = await import("@/lib/usageDb.js");
  requestLogMod = await import("@/lib/requestLog.js");
  requestLogRepo = await import("@/lib/db/repos/requestLogRepo.js");
});

afterAll(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalEnableRequestLogs === undefined) delete process.env.ENABLE_REQUEST_LOGS;
  else process.env.ENABLE_REQUEST_LOGS = originalEnableRequestLogs;
});

describe("hot-path DB repo caching, mutation safety, and write-through invalidation", () => {
  it("settingsRepo caches reads, isolates caller mutations, and invalidates on updateSettings", async () => {
    await settingsRepo.updateSettings({
      stickyRoundRobinLimit: 7,
      capacityAdapter: {
        vision: { enabled: true, roundRobin: false, models: ["openai/gpt-4o"] },
      },
    });

    const getSpy = vi.spyOn(db, "get");
    const s1 = await settingsRepo.getSettings();
    const s2 = await settingsRepo.getSettings();
    expect(s1.stickyRoundRobinLimit).toBe(7);
    expect(s2.stickyRoundRobinLimit).toBe(7);
    // Warm after updateSettings write-through — zero DB reads needed
    expect(getSpy).toHaveBeenCalledTimes(0);

    // Mutate returned nested structures and verify cache is unaffected
    s1.capacityAdapter.vision.models.push("mutated/model");
    s1.providerStrategies.claude = { fallbackStrategy: "mutated" };
    const s3 = await settingsRepo.getSettings();
    expect(s3.capacityAdapter.vision.models).toEqual(["openai/gpt-4o"]);
    expect(s3.providerStrategies.claude).toBeUndefined();

    // Update immediately reflects
    await settingsRepo.updateSettings({ stickyRoundRobinLimit: 9 });
    const s4 = await settingsRepo.getSettings();
    expect(s4.stickyRoundRobinLimit).toBe(9);
    getSpy.mockRestore();
  });

  it("apiKeysRepo caches lookups, enforces immediate revocation/deletion/update, and live expiry checks", async () => {
    const created = await apiKeysRepo.createApiKey("HotKey", "machine-1");

    const getSpy = vi.spyOn(db, "get");
    const r1 = await apiKeysRepo.getApiKeyByKey(created.key);
    expect(r1?.id).toBe(created.id);
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Second lookup & validateApiKey both hit cache (0 extra SQLite reads)
    const r2 = await apiKeysRepo.getApiKeyByKey(created.key);
    const valid1 = await apiKeysRepo.validateApiKey(created.key);
    expect(r2?.id).toBe(created.id);
    expect(valid1).toBe(true);
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Negative miss is also cached
    expect(await apiKeysRepo.getApiKeyByKey("sk-nonexistent-key")).toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(await apiKeysRepo.getApiKeyByKey("sk-nonexistent-key")).toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(2);

    // Caller mutation cannot corrupt cached key record
    r1.access.allow.push("tampered/model");
    const r3 = await apiKeysRepo.getApiKeyByKey(created.key);
    expect(r3.access.allow).toEqual([]);

    // Immediate revocation invalidation (SECURITY)
    await apiKeysRepo.updateApiKey(created.id, { isActive: false });
    expect(await apiKeysRepo.validateApiKey(created.key)).toBe(false);

    // Re-activate with soon-to-expire timestamp: cache must still check live Date.now()
    const soon = new Date(Date.now() + 40).toISOString();
    await apiKeysRepo.updateApiKey(created.id, { isActive: true, expiresAt: soon });
    expect(await apiKeysRepo.validateApiKey(created.key)).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    expect(await apiKeysRepo.validateApiKey(created.key)).toBe(false);

    // Immediate deletion invalidation (SECURITY)
    await apiKeysRepo.updateApiKey(created.id, { isActive: true, expiresAt: null });
    expect(await apiKeysRepo.validateApiKey(created.key)).toBe(true);
    await apiKeysRepo.deleteApiKey(created.id);
    expect(await apiKeysRepo.getApiKeyByKey(created.key)).toBeNull();
    expect(await apiKeysRepo.validateApiKey(created.key)).toBe(false);

    getSpy.mockRestore();
  });

  it("combosRepo caches getCombos and getComboByName, clones safely, and invalidates on write", async () => {
    const combo = await combosRepo.createCombo({ name: "FastCombo", models: ["openai/gpt-4o", "claude/claude-sonnet-4-6"] });

    const allSpy = vi.spyOn(db, "all");
    const getSpy = vi.spyOn(db, "get");

    const list1 = await combosRepo.getCombos();
    const byName1 = await combosRepo.getComboByName("FastCombo");
    expect(list1.some((c) => c.id === combo.id)).toBe(true);
    expect(byName1?.models).toEqual(["openai/gpt-4o", "claude/claude-sonnet-4-6"]);
    expect(allSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(0);

    // Mutate returned array — cache stays clean
    byName1.models.push("evil/model");
    const byName2 = await combosRepo.getComboByName("FastCombo");
    expect(byName2.models).toEqual(["openai/gpt-4o", "claude/claude-sonnet-4-6"]);
    expect(allSpy).toHaveBeenCalledTimes(1);

    // Update & delete invalidate immediately
    await combosRepo.updateCombo(combo.id, { models: ["gemini/gemini-2.5-flash"] });
    expect((await combosRepo.getComboByName("FastCombo"))?.models).toEqual(["gemini/gemini-2.5-flash"]);
    await combosRepo.deleteCombo(combo.id);
    expect(await combosRepo.getComboByName("FastCombo")).toBeNull();

    allSpy.mockRestore();
    getSpy.mockRestore();
  });

  it("nodesRepo and proxyPoolsRepo cache reads, filter in memory, and invalidate on write", async () => {
    const node = await nodesRepo.createProviderNode({
      type: "openai-compatible",
      name: "MyNode",
      prefix: "mn",
      apiType: "chat",
      baseUrl: "https://example.com/v1",
    });
    const pool = await proxyPoolsRepo.createProxyPool({
      name: "PoolA",
      proxyUrl: "http://127.0.0.1:8080",
      isActive: true,
      testStatus: "ok",
    });

    const allSpy = vi.spyOn(db, "all");
    const getSpy = vi.spyOn(db, "get");

    const nodesAll = await nodesRepo.getProviderNodes();
    const nodesTyped = await nodesRepo.getProviderNodes({ type: "openai-compatible" });
    const nodeById = await nodesRepo.getProviderNodeById(node.id);
    expect(nodesAll).toHaveLength(1);
    expect(nodesTyped).toHaveLength(1);
    expect(nodeById?.name).toBe("MyNode");

    const poolsActive = await proxyPoolsRepo.getProxyPools({ isActive: true });
    const poolById = await proxyPoolsRepo.getProxyPoolById(pool.id);
    expect(poolsActive).toHaveLength(1);
    expect(poolById?.proxyUrl).toBe("http://127.0.0.1:8080");

    // 1 SQL read for nodes + 1 SQL read for proxyPools
    expect(allSpy).toHaveBeenCalledTimes(2);
    expect(getSpy).toHaveBeenCalledTimes(0);

    await nodesRepo.updateProviderNode(node.id, { name: "MyNode2" });
    expect((await nodesRepo.getProviderNodeById(node.id))?.name).toBe("MyNode2");
    await nodesRepo.deleteProviderNode(node.id);
    expect(await nodesRepo.getProviderNodes()).toHaveLength(0);

    await proxyPoolsRepo.updateProxyPool(pool.id, { isActive: false });
    expect(await proxyPoolsRepo.getProxyPools({ isActive: true })).toHaveLength(0);
    await proxyPoolsRepo.deleteProxyPool(pool.id);
    expect(await proxyPoolsRepo.getProxyPoolById(pool.id)).toBeNull();

    allSpy.mockRestore();
    getSpy.mockRestore();
  });

  it("pricingRepo.getPricingForModel caches user pricing per db and invalidates on update/reset", async () => {
    await pricingRepo.updatePricing({
      openai: { "custom-hot-model": { input: 1.5, output: 3.0 } },
    });

    const allSpy = vi.spyOn(db, "all");
    const p1 = await pricingRepo.getPricingForModel("openai", "custom-hot-model");
    const p2 = await pricingRepo.getPricingForModel("openai", "custom-hot-model");
    expect(p1).toEqual({ input: 1.5, output: 3.0 });
    expect(p2).toEqual({ input: 1.5, output: 3.0 });
    // Already warmed by updatePricing's return value (0 extra reads)
    expect(allSpy).toHaveBeenCalledTimes(0);

    // Mutate returned object — cache stays intact
    p1.input = 999;
    expect((await pricingRepo.getPricingForModel("openai", "custom-hot-model")).input).toBe(1.5);

    await pricingRepo.resetPricing("openai", "custom-hot-model");
    const afterReset = await pricingRepo.getPricingForModel("openai", "custom-hot-model");
    expect(afterReset?.input).not.toBe(1.5);

    allSpy.mockRestore();
  });

  it("thinkingRepo caches decrypted hits & negative misses, clones safely, and handles deletes", () => {
    const getSpy = vi.spyOn(db, "get");

    // Negative miss cached
    expect(thinkingRepo.readThinking("claude-turn", "missing-id")).toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(thinkingRepo.readThinking("claude-turn", "missing-id")).toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Write updates cache immediately
    expect(thinkingRepo.writeThinking([
      { kind: "claude-turn", id: "turn-1", value: { blocks: [{ type: "thinking", signature: "sig-1" }] } },
    ])).toBe(true);

    getSpy.mockClear();
    const read1 = thinkingRepo.readThinking("claude-turn", "turn-1");
    expect(read1).toEqual({ blocks: [{ type: "thinking", signature: "sig-1" }] });
    expect(getSpy).toHaveBeenCalledTimes(0);

    // Mutating returned object does not corrupt cached entry
    read1.blocks.push({ type: "tampered" });
    const read2 = thinkingRepo.readThinking("claude-turn", "turn-1");
    expect(read2.blocks).toHaveLength(1);

    // Null write deletes cache entry immediately
    thinkingRepo.writeThinking([{ kind: "claude-turn", id: "turn-1", value: null }]);
    expect(thinkingRepo.readThinking("claude-turn", "turn-1")).toBeNull();

    // Direct SQL DELETE FROM thinkingCache invalidates cache immediately
    thinkingRepo.writeThinking([{ kind: "claude-turn", id: "turn-2", value: { blocks: ["ok"] } }]);
    expect(thinkingRepo.readThinking("claude-turn", "turn-2")).toEqual({ blocks: ["ok"] });
    db.run("DELETE FROM thinkingCache");
    expect(thinkingRepo.readThinking("claude-turn", "turn-2")).toBeNull();

    getSpy.mockRestore();
  });

  it("isObservabilityEnabledSync is exported everywhere and reflects env + warmed settings", async () => {
    expect(typeof requestDetailsRepo.isObservabilityEnabledSync).toBe("function");
    expect(dbIndex.isObservabilityEnabledSync).toBe(requestDetailsRepo.isObservabilityEnabledSync);
    expect(usageDb.isObservabilityEnabledSync).toBe(requestDetailsRepo.isObservabilityEnabledSync);

    // Cold cache defaults conservatively to true when env var is unset
    requestDetailsRepo.invalidateObservabilityConfigCache(db);
    expect(requestDetailsRepo.isObservabilityEnabledSync()).toBe(true);

    // Env override works synchronously
    process.env.ENABLE_REQUEST_LOGS = "false";
    expect(requestDetailsRepo.isObservabilityEnabledSync()).toBe(false);
    process.env.ENABLE_REQUEST_LOGS = "true";
    expect(requestDetailsRepo.isObservabilityEnabledSync()).toBe(true);
    delete process.env.ENABLE_REQUEST_LOGS;

    // Warmed from settings (enableObservability defaults to false)
    await settingsRepo.updateSettings({ enableObservability: false });
    await requestDetailsRepo.saveRequestDetail({ provider: "openai", model: "gpt-4o" });
    expect(requestDetailsRepo.isObservabilityEnabledSync()).toBe(false);
  });
});

describe("requestLog preloaded API key and finalized-attempt dedup", () => {
  it("setApiKey reuses preloaded record without hitting SQLite", async () => {
    const getSpy = vi.spyOn(db, "get");
    const ctx = requestLogMod.createRequestLogContext({
      request: new Request("http://localhost/v1/chat/completions", { method: "POST" }),
    });
    await ctx.setApiKey("sk-preloaded-key", { id: "key-42", name: "Preloaded Key" });
    expect(ctx.entry.apiKeyId).toBe("key-42");
    expect(ctx.entry.apiKeyName).toBe("Preloaded Key");
    expect(ctx.entry.apiKeyRef).toBe("id:key-42");
    expect(getSpy).toHaveBeenCalledTimes(0);
    getSpy.mockRestore();
  });

  it("finish() does not clobber durationMs or double-write when 2xx attempt is already finalized", async () => {
    const ctx = requestLogMod.createRequestLogContext({
      request: new Request("http://localhost/v1/chat/completions", { method: "POST" }),
    });
    const attempt = ctx.beginAttempt({
      provider: "deepseek",
      model: "deepseek-chat",
      connectionId: "conn-1",
      credentials: { connectionName: "acc-1" },
    });
    attempt.complete({
      status: 200,
      ms: 1234,
      ttftMs: 250,
      usage: { prompt_tokens: 100, completion_tokens: 50 },
      usageSource: "provider",
    });
    await ctx.flush();

    const runSpy = vi.spyOn(db, "run");
    await requestLogMod.finalizeRequestLog(ctx, new Response("{}", { status: 200 }));
    expect(runSpy).toHaveBeenCalledTimes(0);
    const row = await requestLogRepo.getRequestLogById(ctx.entry.id);
    expect(row.durationMs).toBe(1234);
    expect(row.status).toBe(200);
    runSpy.mockRestore();
  });
});

describe("per-provider selectionMutex and tokenRefresh static key optimization", () => {
  it("auth.js runs concurrent getProviderCredentials for different providers in parallel and reuses options.settings", async () => {
    vi.resetModules();

    let releaseClaude;
    const claudeEntered = new Promise((resolve) => {
      releaseClaude = null;
      void resolve;
    });
    let markClaudeEntered;
    const claudeStarted = new Promise((r) => { markClaudeEntered = r; });
    const claudeGate = new Promise((r) => { releaseClaude = r; });

    const getSettingsMock = vi.fn(async () => ({ fallbackStrategy: "fill-first", providerStrategies: {} }));
    const getConnsMock = vi.fn(async ({ provider }) => {
      if (provider === "claude") {
        markClaudeEntered();
        await claudeGate;
        return [{ id: "c-claude", provider: "claude", authType: "apikey", apiKey: "k-c", isActive: true }];
      }
      return [{ id: "c-codex", provider: "codex", authType: "apikey", apiKey: "k-x", isActive: true }];
    });

    vi.doMock("@/lib/localDb", () => ({
      getProviderConnections: getConnsMock,
      getProviderConnectionById: vi.fn(async () => null),
      validateApiKey: vi.fn(async () => true),
      updateProviderConnection: vi.fn(async () => null),
      getSettings: getSettingsMock,
      getProxyPools: vi.fn(async () => []),
    }));
    vi.doMock("@/lib/network/connectionProxy", () => ({
      resolveConnectionProxyConfig: vi.fn(async () => ({
        connectionProxyEnabled: false,
        connectionProxyUrl: "",
        connectionNoProxy: "",
        proxyPoolId: null,
        vercelRelayUrl: "",
        strictProxy: false,
      })),
      pickProxyPoolId: vi.fn(() => null),
    }));
    vi.doMock("@/sse/services/claudeQuotaRecovery.js", () => ({
      recoverClaudeRateLimitLocks: vi.fn(async () => false),
      isClaudeUsageAvailable: vi.fn(() => true),
    }));
    vi.doMock("@/sse/services/codexQuotaRecovery.js", () => ({
      recoverCodexRateLimitLocks: vi.fn(async () => false),
    }));

    const authMod = await import("@/sse/services/auth.js");
    const preloadedSettings = { fallbackStrategy: "fill-first", providerStrategies: {} };

    // Start claude selection (blocks on claudeGate)
    const claudePromise = authMod.getProviderCredentials("claude", null, "claude-sonnet-4-6", { settings: preloadedSettings });
    await claudeStarted;

    // While claude holds its mutex, codex must complete immediately without waiting for claude
    const codexCreds = await authMod.getProviderCredentials("codex", null, "gpt-5", { settings: preloadedSettings });
    expect(codexCreds?.connectionId).toBe("c-codex");

    // Now release claude
    releaseClaude();
    const claudeCreds = await claudePromise;
    expect(claudeCreds?.connectionId).toBe("c-claude");
    expect(getSettingsMock).not.toHaveBeenCalled();

    void claudeEntered;
    vi.doUnmock("@/lib/localDb");
    vi.doUnmock("@/lib/network/connectionProxy");
    vi.doUnmock("@/sse/services/claudeQuotaRecovery.js");
    vi.doUnmock("@/sse/services/codexQuotaRecovery.js");
  });

  it("tokenRefresh.checkAndRefreshToken skips getProviderConnectionById for static API key credentials", async () => {
    vi.resetModules();
    const getByIdMock = vi.fn(async () => null);
    vi.doMock("../../src/lib/localDb.js", () => ({
      getProviderConnectionById: getByIdMock,
      updateProviderConnection: vi.fn(async () => true),
    }));

    const tokenRefreshMod = await import("@/sse/services/tokenRefresh.js");

    // Static API key (no refreshToken): must NOT re-read DB
    await tokenRefreshMod.checkAndRefreshToken("openai", {
      connectionId: "conn-static",
      apiKey: "sk-static",
      authType: "apikey",
    });
    expect(getByIdMock).not.toHaveBeenCalled();

    // OAuth connection (has refreshToken): MUST still re-read DB to pick up rotated tokens
    await tokenRefreshMod.checkAndRefreshToken("openai", {
      connectionId: "conn-oauth",
      accessToken: "at-1",
      refreshToken: "rt-1",
      lastRefreshAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
    });
    expect(getByIdMock).toHaveBeenCalledTimes(1);
    expect(getByIdMock).toHaveBeenCalledWith("conn-oauth");

    vi.doUnmock("../../src/lib/localDb.js");
  });

  it("handleChat deduplicates API key & settings lookups and does not block 2xx SSE TTFT on finalizeRequestLog", async () => {
    vi.resetModules();

    let finishStarted;
    let releaseFinish;
    const finishEntered = new Promise((r) => { finishStarted = r; });
    const finishGate = new Promise((r) => { releaseFinish = r; });

    const getSettingsMock = vi.fn(async () => ({
      requireApiKey: true,
      comboStrategy: "fallback",
      capacityAdapter: {},
    }));
    const getApiKeyByKeyMock = vi.fn(async (key) => (
      key === "sk-single-lookup"
        ? { id: "k-1", key, name: "SingleKey", isActive: true, access: { restricted: false, allow: [] }, limit: null, expiresAt: null }
        : null
    ));
    const getProviderCredentialsMock = vi.fn(async () => ({
      connectionId: "conn-1",
      connectionName: "acc-1",
      apiKey: "upstream-key",
    }));
    const handleChatCoreMock = vi.fn(async () => ({
      success: true,
      response: new Response("data: [DONE]\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    }));

    vi.doMock("@/lib/localDb", () => ({
      getSettings: getSettingsMock,
      getModelAliases: async () => ({}),
      getComboByName: async () => null,
      getProviderNodes: async () => [],
      getCombos: async () => [],
      getProviderConnections: async () => [],
      getProviderConnectionById: async () => null,
      getCustomModels: async () => [],
    }));
    vi.doMock("@/lib/db/index.js", () => ({
      getCombos: async () => [],
    }));
    vi.doMock("@/lib/db/repos/apiKeysRepo.js", () => ({
      getApiKeyByKey: getApiKeyByKeyMock,
    }));
    vi.doMock("@/lib/requestLog.js", () => ({
      createRequestLogContext: () => ({
        setMeta: vi.fn(),
        setClient: vi.fn(),
        setApiKey: vi.fn(async () => {}),
      }),
      finalizeRequestLog: vi.fn(async () => {
        finishStarted();
        await finishGate;
      }),
    }));
    vi.doMock("@/sse/services/auth.js", () => ({
      getProviderCredentials: getProviderCredentialsMock,
      markAccountUnavailable: vi.fn(async () => ({ shouldFallback: false })),
      clearAccountError: vi.fn(),
      extractApiKey: (req) => {
        const a = req.headers.get("Authorization");
        return a?.startsWith("Bearer ") ? a.slice(7) : req.headers.get("x-api-key");
      },
      isValidApiKey: vi.fn(async () => true),
    }));
    vi.doMock("@/sse/services/tokenRefresh.js", () => ({
      checkAndRefreshToken: async (_p, c) => c,
      updateProviderCredentials: vi.fn(),
    }));
    vi.doMock("open-sse/handlers/chatCore.js", () => ({
      handleChatCore: handleChatCoreMock,
    }));

    const { handleChat } = await import("@/sse/handlers/chat.js");
    const req = new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: "Bearer sk-single-lookup",
      },
      body: JSON.stringify({
        model: "openai/gpt-4o",
        stream: true,
        messages: [{ role: "user", content: "hello" }],
      }),
    });

    // Must return the 2xx SSE Response BEFORE finishGate is released (non-blocking TTFT!)
    const response = await handleChat(req);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await finishEntered;
    releaseFinish();

    // Only 1 API key lookup and 1 settings lookup for the whole request
    expect(getApiKeyByKeyMock).toHaveBeenCalledTimes(1);
    expect(getSettingsMock).toHaveBeenCalledTimes(1);
    // Settings passed to getProviderCredentials and skipBypassCheck passed to handleChatCore
    expect(getProviderCredentialsMock).toHaveBeenCalledWith(
      "openai",
      expect.any(Set),
      "gpt-4o",
      expect.objectContaining({ settings: expect.objectContaining({ requireApiKey: true }) }),
    );
    expect(handleChatCoreMock).toHaveBeenCalledWith(
      expect.objectContaining({ skipBypassCheck: true }),
    );

    vi.doUnmock("@/lib/localDb");
    vi.doUnmock("@/lib/db/index.js");
    vi.doUnmock("@/lib/db/repos/apiKeysRepo.js");
    vi.doUnmock("@/lib/requestLog.js");
    vi.doUnmock("@/sse/services/auth.js");
    vi.doUnmock("@/sse/services/tokenRefresh.js");
    vi.doUnmock("open-sse/handlers/chatCore.js");
  });
});
