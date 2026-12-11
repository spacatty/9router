// Migration 002 + per-key client aggregation + NEW flag (usageHistory client columns).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-client-id-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  delete global._recentRing;
  vi.resetModules();
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const H = 3600 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

async function insertRow(db, { ts, apiKey, ip, hash, ua = "claude-cli/2.1.3", info = {} }) {
  db.run(
    `INSERT INTO usageHistory(timestamp, provider, model, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, clientIp, clientHash, clientUa, clientInfo)
     VALUES(?, 'openai', 'gpt-4', ?, '/v1/chat/completions', 10, 5, 0.01, 'ok', '{}', '{}', ?, ?, ?, ?)`,
    [ts, apiKey, ip, hash, ua, JSON.stringify(info)]
  );
}

describe("migration 002 (usage client identity)", () => {
  it("adds client columns to a pre-002 database and keeps existing rows", async () => {
    // Build a v1-shaped DB: usageHistory without client columns, schemaVersion=1.
    const { getAdapter } = await import("@/lib/db/driver.js");
    let db = await getAdapter();
    db.exec(`DROP TABLE usageHistory`);
    db.exec(`CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, provider TEXT, model TEXT, connectionId TEXT, apiKey TEXT, endpoint TEXT, promptTokens INTEGER DEFAULT 0, completionTokens INTEGER DEFAULT 0, cost REAL DEFAULT 0, status TEXT, tokens TEXT, meta TEXT)`);
    db.run(`INSERT INTO usageHistory(timestamp, provider, model, apiKey, promptTokens, completionTokens, tokens, meta) VALUES(?, 'openai', 'gpt-4', 'sk-old', 1, 2, '{}', '{}')`, [iso(H)]);
    db.run(`UPDATE _meta SET value = '1' WHERE key = 'schemaVersion'`);
    db.close?.();

    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    db = await getAdapter2();

    const cols = db.all(`PRAGMA table_info(usageHistory)`).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["clientIp", "clientFwd", "clientHash", "clientUa", "clientInfo"]));
    const idx = db.all(`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='usageHistory'`).map((r) => r.name);
    expect(idx).toEqual(expect.arrayContaining(["idx_uh_apikey_ts", "idx_uh_client_hash", "idx_uh_client_ip"]));
    expect(db.get(`SELECT apiKey FROM usageHistory`).apiKey).toBe("sk-old");
    expect(parseInt(db.get(`SELECT value FROM _meta WHERE key='schemaVersion'`).value, 10)).toBeGreaterThanOrEqual(2);
  });

  it("is idempotent when re-run on an already-migrated DB", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const m002 = (await import("@/lib/db/migrations/002-usage-client-identity.js")).default;
    const db = await getAdapter();
    expect(() => m002.up(db)).not.toThrow();
    expect(() => m002.up(db)).not.toThrow();
  });
});

describe("saveRequestUsage persists client identity", () => {
  it("stores allow-listed identity fields only", async () => {
    const db = await import("@/lib/db/index.js");
    await db.initDb();
    await db.saveRequestUsage({
      provider: "openai", model: "gpt-4", apiKey: "sk-test-aaaaaaaaaaaa-1111",
      tokens: { prompt_tokens: 3, completion_tokens: 4 }, endpoint: "/v1/chat/completions",
      client: { ip: "203.0.113.9", ipSource: "x-forwarded-for", fwdChain: { xff: "203.0.113.9" }, userAgent: "ua/1", clientHash: "0123456789abcdef", info: { app: "cli" } },
    });
    const { getAdapter } = await import("@/lib/db/driver.js");
    const row = (await getAdapter()).get(`SELECT clientIp, clientFwd, clientHash, clientUa, clientInfo FROM usageHistory`);
    expect(row.clientIp).toBe("203.0.113.9");
    expect(row.clientHash).toBe("0123456789abcdef");
    expect(JSON.parse(row.clientFwd)).toEqual({ xff: "203.0.113.9" });
    expect(JSON.parse(row.clientInfo)).toEqual({ app: "cli", ipSource: "x-forwarded-for" });
  });
});

describe("per-key aggregation + NEW flag", () => {
  async function setup() {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    // Key created 30 days ago; capture running for 10 days.
    db.run(`INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES('k1', 'sk-key-one-aaaaaaaa-1111', 'laptop', 'm', 1, ?)`, [iso(30 * 24 * H)]);
    db.run(`INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES('k2', 'sk-key-two-bbbbbbbb-2222', 'fresh', 'm', 1, ?)`, [iso(2 * H)]);
    await insertRow(db, { ts: iso(10 * 24 * H), apiKey: "sk-key-one-aaaaaaaa-1111", ip: "198.51.100.1", hash: "aaaaaaaaaaaaaaaa", info: { app: "cli", sdk: { os: "MacOS" } } });
    await insertRow(db, { ts: iso(1 * H), apiKey: "sk-key-one-aaaaaaaa-1111", ip: "198.51.100.1", hash: "aaaaaaaaaaaaaaaa", info: { app: "cli" } });
    await insertRow(db, { ts: iso(2 * H), apiKey: "sk-key-one-aaaaaaaa-1111", ip: "203.0.113.66", hash: "bbbbbbbbbbbbbbbb", ua: "python-requests/2.31", info: {} });
    await insertRow(db, { ts: iso(1 * H), apiKey: "sk-key-two-bbbbbbbb-2222", ip: "192.0.2.5", hash: "cccccccccccccccc" });
    await insertRow(db, { ts: iso(1 * H), apiKey: null, ip: "127.0.0.1", hash: "dddddddddddddddd" });
    return db;
  }

  it("summarizes per key without returning full key values", async () => {
    await setup();
    const repo = await import("@/lib/db/repos/clientUsageRepo.js");
    const summary = await repo.getApiKeyUsageSummary("all");
    const k1 = summary.keys.find((k) => k.keyRef === "id:k1");
    expect(k1).toMatchObject({ keyName: "laptop", requests: 3, distinctIps: 2, distinctClients: 2, newClients: 1, newIps: 1, newFlagsEnabled: true });
    expect(k1.totalTokens).toBe(45);
    const k2 = summary.keys.find((k) => k.keyRef === "id:k2");
    expect(k2.newFlagsEnabled).toBe(false); // key younger than the NEW window
    expect(summary.keys.find((k) => k.keyRef === "none").requests).toBe(1);
    const dump = JSON.stringify(summary);
    expect(dump).not.toContain("sk-key-one-aaaaaaaa-1111");
    expect(dump).not.toContain("sk-key-two-bbbbbbbb-2222");
  });

  it("lists clients for a key with the NEW flag on the unknown client only", async () => {
    await setup();
    const repo = await import("@/lib/db/repos/clientUsageRepo.js");
    const res = await repo.getApiKeyClients("id:k1", "all");
    const known = res.clients.find((c) => c.clientHash === "aaaaaaaaaaaaaaaa");
    const intruder = res.clients.find((c) => c.clientHash === "bbbbbbbbbbbbbbbb");
    expect(known.isNew).toBe(false);
    expect(known.requests).toBe(2);
    expect(intruder.isNew).toBe(true);
    expect(intruder.ip).toBe("203.0.113.66");
    expect(res.ips.find((i) => i.ip === "203.0.113.66").isNew).toBe(true);
    expect(res.ips.find((i) => i.ip === "198.51.100.1").isNew).toBe(false);
    expect(await repo.getApiKeyClients("id:does-not-exist")).toBeNull();
  });

  it("filters and paginates requests by key / ip / client hash", async () => {
    await setup();
    const repo = await import("@/lib/db/repos/clientUsageRepo.js");
    const byKey = await repo.getUsageRequests({ keyRef: "id:k1", pageSize: 2 });
    expect(byKey.pagination.totalItems).toBe(3);
    expect(byKey.requests).toHaveLength(2);
    const page2 = await repo.getUsageRequests({ keyRef: "id:k1", pageSize: 2, page: 2 });
    expect(page2.requests).toHaveLength(1);
    const byIp = await repo.getUsageRequests({ ip: "203.0.113.66" });
    expect(byIp.requests).toHaveLength(1);
    expect(byIp.requests[0].isNewClient).toBe(true);
    expect(byIp.requests[0].apiKeyMasked).toBe("sk-key-o***1111");
    const byHash = await repo.getUsageRequests({ clientHash: "aaaaaaaaaaaaaaaa" });
    expect(byHash.requests.every((r) => r.isNewClient === false)).toBe(true);
    const masked = await repo.getUsageRequests({ keyRef: "masked:sk-key-o***1111" });
    expect(masked.pagination.totalItems).toBe(3);
    expect(JSON.stringify(byKey)).not.toContain("sk-key-one-aaaaaaaa-1111");
  });

  it("does not flag anything before capture has a baseline", async () => {
    const repo = await import("@/lib/db/repos/clientUsageRepo.js");
    const ctx = repo.newFlagContext({ keyCreatedAt: iso(30 * 24 * H), captureStart: Date.now() - H });
    expect(ctx.enabled).toBe(false);
    const ok = repo.newFlagContext({ keyCreatedAt: iso(30 * 24 * H), captureStart: Date.now() - 5 * 24 * H });
    expect(ok.enabled).toBe(true);
    expect(repo.isNewSince(iso(H), ok)).toBe(true);
    expect(repo.isNewSince(iso(3 * 24 * H), ok)).toBe(false);
  });
});
