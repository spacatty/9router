// usageFetchLog table: migration 003 on every SQLite driver available in this
// runtime, plus the repo's retention pruning and filters.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

import migration003, { USAGE_FETCH_LOG_TABLE } from "../../src/lib/db/migrations/003-usage-fetch-log.js";
import { MIGRATIONS } from "../../src/lib/db/migrations/index.js";

const tmpDirs = [];
function tmpFile(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `9router-ufl-${tag}-`));
  tmpDirs.push(dir);
  return path.join(dir, "data.sqlite");
}

afterAll(() => {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* Windows may hold the WAL briefly */ }
  }
});

async function driverFactories() {
  const out = [];
  out.push(["sql.js", async (f) => (await import("../../src/lib/db/adapters/sqljsAdapter.js")).createSqlJsAdapter(f)]);
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (!process.versions.bun && (maj > 22 || (maj === 22 && min >= 5))) {
    out.push(["node:sqlite", async (f) => (await import("../../src/lib/db/adapters/nodeSqliteAdapter.js")).createNodeSqliteAdapter(f)]);
  }
  if (!process.versions.bun && maj < 24) {
    try {
      await import("better-sqlite3");
      out.push(["better-sqlite3", async (f) => (await import("../../src/lib/db/adapters/betterSqliteAdapter.js")).createBetterSqliteAdapter(f)]);
    } catch { /* optional native dep not installed */ }
  }
  return out;
}

describe("migration 003 usage-fetch-log", () => {
  it("is registered as version 3 after 001/002", () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(versions).toContain(3);
    expect(MIGRATIONS.find((m) => m.version === 3).name).toBe("usage-fetch-log");
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
  });

  it("creates the table and indexes idempotently on every available driver", async () => {
    const drivers = await driverFactories();
    expect(drivers.length).toBeGreaterThan(0);
    for (const [name, make] of drivers) {
      const db = await make(tmpFile(name.replace(/[^a-z]/gi, "")));
      try {
        migration003.up(db);
        migration003.up(db); // re-run safe
        const cols = db.all(`PRAGMA table_info(${USAGE_FETCH_LOG_TABLE})`).map((c) => c.name);
        expect(cols, name).toEqual(expect.arrayContaining(["id", "timestamp", "connectionId", "provider", "kind", "step", "method", "url", "status", "durationMs", "error", "message", "responseBody", "bodyTruncated"]));
        const idx = db.all(`PRAGMA index_list(${USAGE_FETCH_LOG_TABLE})`).map((i) => i.name);
        expect(idx, name).toEqual(expect.arrayContaining(["idx_ufl_conn_id", "idx_ufl_provider_id", "idx_ufl_ts"]));
        db.run(`INSERT INTO ${USAGE_FETCH_LOG_TABLE}(timestamp, kind) VALUES(?, ?)`, [new Date().toISOString(), "event"]);
        expect(db.get(`SELECT COUNT(*) AS c FROM ${USAGE_FETCH_LOG_TABLE}`).c, name).toBe(1);
      } finally {
        try { db.close(); } catch {}
      }
    }
  });
});

describe("usageFetchLogRepo", () => {
  const originalDataDir = process.env.DATA_DIR;
  let repo;
  let dataDir;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-ufl-repo-"));
    tmpDirs.push(dataDir);
    process.env.DATA_DIR = dataDir;
    delete global._dbAdapter;
    vi.resetModules();
    repo = await import("@/lib/db/repos/usageFetchLogRepo.js");
  });

  afterAll(() => {
    try { global._dbAdapter?.instance?.close?.(); } catch {}
    delete global._dbAdapter;
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  it("boots a fresh DB with the table (migration chain) and stores redacted rows", async () => {
    await repo.insertUsageFetchLog({
      connectionId: "a",
      provider: "claude",
      kind: "http",
      step: "oauth-usage",
      method: "GET",
      url: "https://x.test/u?access_token=leakme12345678",
      status: 401,
      durationMs: 12,
      responseBody: '{"refresh_token":"rt-leak-value-123"}',
    });
    const { entries } = await repo.getUsageFetchLogs({ connectionId: "a" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ step: "oauth-usage", status: 401, durationMs: 12, bodyTruncated: false });
    expect(entries[0].url).not.toContain("leakme12345678");
    expect(entries[0].responseBody).not.toContain("rt-leak-value-123");
  });

  it("keeps only the newest N per connection without touching other connections", async () => {
    for (let i = 0; i < 12; i++) {
      await repo.insertUsageFetchLog({ connectionId: "b", provider: "kimi", kind: "event", step: `s${i}` }, { perConnection: 5 });
    }
    const { entries, pagination } = await repo.getUsageFetchLogs({ connectionId: "b", pageSize: 50 });
    expect(pagination.total).toBe(5);
    expect(entries.map((e) => e.step)).toEqual(["s11", "s10", "s9", "s8", "s7"]);
    expect((await repo.getUsageFetchLogs({ connectionId: "a" })).pagination.total).toBe(1);
  });

  it("drops entries older than the age cap", async () => {
    const now = Date.now();
    await repo.insertUsageFetchLog({ connectionId: "c", kind: "event", step: "old", timestamp: new Date(now - 30 * 86400000).toISOString() });
    await repo.insertUsageFetchLog({ connectionId: "c", kind: "event", step: "new" }, { forceAgePrune: true, maxAgeMs: 7 * 86400000, now });
    const { entries } = await repo.getUsageFetchLogs({ connectionId: "c" });
    expect(entries.map((e) => e.step)).toEqual(["new"]);
  });

  it("filters by provider and failures, paginates, finds the last failure, and clears", async () => {
    await repo.insertUsageFetchLog({ connectionId: "d", provider: "glm", kind: "http", step: "q", status: 200 });
    await repo.insertUsageFetchLog({ connectionId: "d", provider: "glm", kind: "http", step: "q", status: 503 });
    await repo.insertUsageFetchLog({ connectionId: "d", provider: "glm", kind: "http", step: "q", error: "ECONNRESET" });
    await repo.insertUsageFetchLog({ connectionId: "d", provider: "glm", kind: "outcome", message: "ok" });

    expect((await repo.getUsageFetchLogs({ provider: "glm" })).pagination.total).toBe(4);
    expect((await repo.getUsageFetchLogs({ connectionId: "d", failuresOnly: true })).pagination.total).toBe(2);
    const p2 = await repo.getUsageFetchLogs({ connectionId: "d", page: 2, pageSize: 3 });
    expect(p2.entries).toHaveLength(1);
    expect(p2.pagination.totalPages).toBe(2);

    const last = await repo.getLastUsageFetchFailure("d");
    expect(last.error).toBe("ECONNRESET");

    expect(await repo.clearUsageFetchLogs("d")).toBe(4);
    expect((await repo.getUsageFetchLogs({ connectionId: "d" })).pagination.total).toBe(0);
  });
});
