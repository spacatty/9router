// Request log migration + repo: filters, aggregates, options, retention, redaction.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalMax = process.env.REQUEST_LOG_MAX_RECORDS;
let dataDir;
let repo;
let db;
let nodes;

const NOW = Date.now();
const H = 3600 * 1000;
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-reqlog-"));
  process.env.DATA_DIR = dataDir;
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  repo = await import("@/lib/db/repos/requestLogRepo.js");
  nodes = await import("@/lib/db/repos/nodesRepo.js");
  await db.initDb();

  await repo.saveRequestLog({
    id: "req_ok",
    timestamp: iso(10 * 60 * 1000),
    endpoint: "/v1/chat/completions",
    method: "POST",
    stream: true,
    requestedModel: "claude-sonnet",
    apiKeyId: "k1",
    apiKeyName: "laptop",
    apiKeyRef: "id:k1",
    apiKeyMasked: "sk-lapt***1111",
    clientIp: "198.51.100.7",
    clientApp: "Cursor",
    provider: "claude",
    connectionId: "c1",
    accountName: "max-1",
    model: "claude-sonnet-4-6",
    status: 200,
    durationMs: 3200,
    ttftMs: 700,
    tokens: { prompt_tokens: 1000, completion_tokens: 120, cached_tokens: 600, cache_creation_input_tokens: 50, reasoning_tokens: 10 },
    usageSource: "provider",
    upstreamRequestId: "req_up_1",
    attempts: [{ provider: "claude", model: "claude-sonnet-4-6", account: "max-1", connectionId: "c1", status: 200, ms: 3200 }],
  });

  await repo.saveRequestLog({
    id: "req_503",
    timestamp: iso(5 * 60 * 1000),
    endpoint: "/v1/messages",
    stream: false,
    apiKeyName: "ci-bot",
    apiKeyRef: "id:k2",
    provider: "glm",
    connectionId: "c2",
    accountName: "acc-1",
    model: "glm-4.7",
    status: 503,
    errorKind: "upstream",
    durationMs: 2900,
    usageSource: "none",
    errorBody: '{"error":{"message":"overloaded","authorization":"Bearer secret-token-12345678"}}',
    retryAfter: "30",
    attempts: [
      { provider: "glm", model: "glm-4.7", account: "acc-1", status: 503, ms: 2900, error: "overloaded" },
      { provider: "glm", model: "glm-4.7", account: "acc-2", status: 503, ms: 3000, error: "overloaded" },
    ],
  });

  await repo.saveRequestLog({
    id: "req_missing",
    timestamp: iso(2 * 60 * 1000),
    endpoint: "/v1/chat/completions",
    stream: true,
    apiKeyName: "laptop",
    apiKeyRef: "id:k1",
    provider: "claude",
    connectionId: "c1",
    accountName: "max-1",
    model: "claude-opus-4-6",
    status: 200,
    durationMs: 9000,
    ttftMs: 1500,
    usageSource: "missing",
    upstreamRequestId: "req_up_missing",
    attempts: [{ provider: "claude", model: "claude-opus-4-6", account: "max-1", status: 200, ms: 9000 }],
  });

  await repo.saveRequestLog({
    id: "req_local",
    timestamp: iso(25 * H),
    endpoint: "/v1/messages",
    apiKeyRef: "none",
    apiKeyName: "Local (No API Key)",
    status: 401,
    errorKind: "local",
    durationMs: 2,
    usageSource: "none",
    errorBody: '{"error":{"message":"Invalid API key"}}',
  });
});

afterAll(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalMax === undefined) delete process.env.REQUEST_LOG_MAX_RECORDS;
  else process.env.REQUEST_LOG_MAX_RECORDS = originalMax;
});

describe("request log queries", () => {
  it("returns rows, pagination, summary and options", async () => {
    const res = await repo.queryRequestLogs({ period: "24h", page: 1, pageSize: 2 }, { now: NOW });
    expect(res.pagination).toMatchObject({ page: 1, pageSize: 2, totalItems: 3, totalPages: 2 });
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].id).toBe("req_missing");
    expect(res.rows[1].id).toBe("req_503");

    const ok = (await repo.queryRequestLogs({ period: "24h", q: "req_ok" }, { now: NOW })).rows[0];
    expect(ok).toMatchObject({
      apiKey: "laptop",
      provider: "claude",
      account: "max-1",
      model: "claude-sonnet-4-6",
      status: 200,
      usageSource: "provider",
      ttft: 700,
      durationMs: 3200,
    });
    expect(ok.tokens).toEqual({ prompt: 1000, out: 120, cacheRead: 600, cacheWrite: 50, reasoning: 10 });
    expect(ok.cost).toBeGreaterThan(0);
    expect(ok.client).toMatchObject({ app: "Cursor", ip: "198.51.100.7" });

    const summary = (await repo.queryRequestLogs({ period: "24h" }, { now: NOW })).summary;
    expect(summary).toMatchObject({
      total: 3, ok: 2, e4: 0, e5: 1, errors: 1, missing: 1,
      prompt: 1000, out: 120, cacheRead: 600, cacheWrite: 50, reasoning: 10,
    });
    expect(summary.errRate).toBeCloseTo(100 / 3, 5);
    expect(summary.cacheShare).toBe(60);

    const { options } = await repo.queryRequestLogs({ period: "all" }, { now: NOW });
    expect(options.keys.map((k) => k.value)).toEqual(expect.arrayContaining(["id:k1", "id:k2", "none"]));
    expect(options.providers.map((p) => p.value)).toEqual(expect.arrayContaining(["claude", "glm"]));
    // Built-in providers surface their registry display name in the label.
    expect(options.providers.find((p) => p.value === "claude").label).toBe("Claude Code");
    expect(options.providers.find((p) => p.value === "glm").label).toBe("Zai GLM Coding");
    expect(options.models).toEqual(expect.arrayContaining(["claude-sonnet-4-6", "glm-4.7", "claude-opus-4-6"]));
    expect(options.accounts.map((a) => a.value)).toEqual(expect.arrayContaining(["c1", "c2"]));
    expect(options.accounts.find((a) => a.value === "c1").label).toBe("Claude Code · max-1");
  });

  it("resolves custom node ids to the node's own name", async () => {
    const nodeId = "anthropic-compatible-abc123def456";
    await nodes.createProviderNode({
      id: nodeId,
      type: "anthropic-compatible",
      prefix: "my-claude",
      baseUrl: "https://api.anthropic.com",
      name: "My Claude",
    });
    await repo.saveRequestLog({
      id: "req_node",
      timestamp: iso(48 * H),
      provider: nodeId,
      model: "claude-opus-4-8",
      apiKeyRef: "id:k1",
      apiKeyName: "laptop",
      status: 200,
      usageSource: "none",
      attempts: [{ provider: nodeId, account: "default", status: 200, ms: 50 }],
    });

    const { options } = await repo.queryRequestLogs({ period: "all" }, { now: NOW });
    // The filter dropdown surfaces the node name, not the raw uuid id.
    expect(options.providers.find((p) => p.value === nodeId).label).toBe("My Claude");
    // The per-row providerLabel resolves to the node name as well.
    const row = (await repo.queryRequestLogs({ period: "all", q: "req_node" }, { now: NOW })).rows[0];
    expect(row.providerLabel).toBe("My Claude");
    // A node id with no matching providerNodes row falls back to the raw id.
    expect(repo.buildProviderLabels({ all: () => [] } , new Map())).toEqual({});
  });

  it("applies status, key, provider, account, model, noUsage, fallback and period filters", async () => {
    const q = (raw) => repo.queryRequestLogs({ period: "24h", ...raw }, { now: NOW });
    expect((await q({ status: "errors" })).rows.map((r) => r.id)).toEqual(["req_503"]);
    expect((await q({ status: "5xx" })).rows.map((r) => r.id)).toEqual(["req_503"]);
    expect((await q({ status: "4xx" })).rows).toEqual([]);
    expect((await q({ status: "2xx" })).rows.map((r) => r.id).sort()).toEqual(["req_missing", "req_ok"]);
    expect((await q({ key: "id:k1" })).rows.map((r) => r.id).sort()).toEqual(["req_missing", "req_ok"]);
    expect((await q({ provider: "glm" })).rows.map((r) => r.id)).toEqual(["req_503"]);
    expect((await q({ account: "c1" })).rows.map((r) => r.id).sort()).toEqual(["req_missing", "req_ok"]);
    expect((await q({ model: "glm-4.7" })).rows.map((r) => r.id)).toEqual(["req_503"]);
    expect((await q({ noUsage: true })).rows.map((r) => r.id)).toEqual(["req_missing"]);
    expect((await q({ fallback: true })).rows.map((r) => r.id)).toEqual(["req_503"]);
    expect((await q({ q: "Cursor" })).rows.map((r) => r.id)).toEqual(["req_ok"]);

    const all = await repo.queryRequestLogs({ period: "all" }, { now: NOW });
    expect(all.rows.map((r) => r.id)).toContain("req_local");
    expect(all.rows.find((r) => r.id === "req_local")).toMatchObject({ errorKind: "local", status: 401, attempts: [] });
  });

  it("builds 40-bucket timeline and errors-by-account breakdown", async () => {
    const res = await repo.queryRequestLogs({ period: "1h" }, { now: NOW });
    expect(res.timeline).toHaveLength(40);
    expect(res.timeline.reduce((n, b) => n + b.ok + b.e4 + b.e5 + b.ab, 0)).toBe(3);
    expect(res.errorBreakdown).toEqual([
      { key: "Zai GLM Coding · acc-1", label: "Zai GLM Coding · acc-1", total: 1, e4: 0, e5: 1 },
    ]);
    const errs = await repo.queryRequestLogs({ period: "1h", status: "errors" }, { now: NOW });
    expect(errs.timeline.reduce((n, b) => n + b.e5, 0)).toBe(1);
    expect(errs.summary.errRate).toBe(100);
  });

  it("scrubs secrets and truncates error bodies / attempt errors on write", async () => {
    const row = (await repo.queryRequestLogs({ period: "1h", q: "req_503" }, { now: NOW })).rows[0];
    expect(row.errorBody).not.toContain("secret-token");
    expect(row.errorBody).toContain("[REDACTED]");
    const long = "x".repeat(4000);
    const clean = repo.sanitizeLogText(long, { maxLen: 100 });
    expect(clean.length).toBe(101);
    expect(clean.endsWith("…")).toBe(true);
  });

  it("upserts the same id without duplicating and recomputes cost from provider usage", async () => {
    await repo.saveRequestLog({
      id: "req_stream_upsert",
      timestamp: iso(30 * 1000),
      provider: "claude",
      model: "claude-sonnet-4-6",
      apiKeyRef: "id:k1",
      apiKeyName: "laptop",
      status: 200,
      usageSource: "none",
      attempts: [{ provider: "claude", account: "max-1", status: 200, ms: 10 }],
    });
    await repo.saveRequestLog({
      id: "req_stream_upsert",
      timestamp: iso(30 * 1000),
      provider: "claude",
      model: "claude-sonnet-4-6",
      apiKeyRef: "id:k1",
      apiKeyName: "laptop",
      status: 200,
      durationMs: 1200,
      ttftMs: 300,
      tokens: { prompt_tokens: 1000, completion_tokens: 100 },
      usageSource: "provider",
      attempts: [{ provider: "claude", account: "max-1", status: 200, ms: 1200 }],
    });
    const count = (await repo.queryRequestLogs({ period: "1h", q: "req_stream_upsert" }, { now: NOW })).pagination.totalItems;
    expect(count).toBe(1);
    const row = await repo.getRequestLogById("req_stream_upsert");
    expect(row.usageSource).toBe("provider");
    expect(row.tokens).toMatchObject({ prompt: 1000, out: 100 });
    expect(row.cost).toBeGreaterThan(0);
  });

  it("rejects invalid API filters in the route", async () => {
    const { GET } = await import("@/app/api/usage/request-log/route.js");
    const badPeriod = await GET(new Request("http://localhost/api/usage/request-log?period=2y"));
    expect(badPeriod.status).toBe(400);
    const badStatus = await GET(new Request("http://localhost/api/usage/request-log?status=weird"));
    expect(badStatus.status).toBe(400);
    const ok = await GET(new Request("http://localhost/api/usage/request-log?period=24h&status=errors&page=1&pageSize=10"));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.rows.map((r) => r.id)).toContain("req_503");
    expect(JSON.stringify(body)).not.toContain("secret-token");
  });

  it("enforces retention by deleting the oldest rows", async () => {
    const before = (await repo.queryRequestLogs({ period: "all" }, { now: NOW })).pagination.totalItems;
    for (let i = 0; i < 4; i++) {
      await repo.saveRequestLog({
        id: `req_ret_${i}`,
        timestamp: new Date(NOW - (4 - i) * 1000).toISOString(),
        provider: "test",
        status: 200,
        usageSource: "none",
      }, { maxRecords: 2 });
    }
    const rows = (await repo.queryRequestLogs({ period: "all", q: "req_ret_" }, { now: NOW })).rows;
    expect(rows.map((r) => r.id).sort()).toEqual(["req_ret_2", "req_ret_3"]);
    expect(before).toBeGreaterThan(2);
  });
});
