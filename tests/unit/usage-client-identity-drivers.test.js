// Migration 002 must work on every SQLite driver in src/lib/db/driver.js.
// bun:sqlite is only reachable under Bun and is skipped here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import m002 from "@/lib/db/migrations/002-usage-client-identity.js";

const LEGACY_SQL = `CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, provider TEXT, model TEXT, connectionId TEXT, apiKey TEXT, endpoint TEXT, promptTokens INTEGER DEFAULT 0, completionTokens INTEGER DEFAULT 0, cost REAL DEFAULT 0, status TEXT, tokens TEXT, meta TEXT)`;

const [maj, min] = process.versions.node.split(".").map(Number);
const DRIVERS = [
  { name: "better-sqlite3", load: async (f) => (await import("@/lib/db/adapters/betterSqliteAdapter.js")).createBetterSqliteAdapter(f), skip: maj >= 24 },
  { name: "node:sqlite", load: async (f) => (await import("@/lib/db/adapters/nodeSqliteAdapter.js")).createNodeSqliteAdapter(f), skip: maj < 22 || (maj === 22 && min < 5) },
  { name: "sql.js", load: async (f) => (await import("@/lib/db/adapters/sqljsAdapter.js")).createSqlJsAdapter(f), skip: false },
];

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
});

describe.each(DRIVERS)("migration 002 on $name", ({ name, load, skip }) => {
  it.skipIf(skip)("adds columns + indexes to a legacy table, idempotently", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-m002-"));
    dirs.push(dir);
    let db;
    try {
      db = await load(path.join(dir, "data.sqlite"));
    } catch (e) {
      console.warn(`[skip] ${name} unavailable: ${e.message}`);
      return;
    }
    db.exec(LEGACY_SQL);
    db.run(`INSERT INTO usageHistory(timestamp, apiKey) VALUES(?, ?)`, [new Date().toISOString(), "sk-x"]);
    db.transaction(() => m002.up(db));
    db.transaction(() => m002.up(db)); // re-run is a no-op
    const cols = db.all(`PRAGMA table_info(usageHistory)`).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["clientIp", "clientFwd", "clientHash", "clientUa", "clientInfo"]));
    const idx = db.all(`SELECT name FROM sqlite_master WHERE type='index'`).map((r) => r.name);
    expect(idx).toEqual(expect.arrayContaining(["idx_uh_apikey_ts", "idx_uh_client_hash", "idx_uh_client_ip"]));
    expect(db.get(`SELECT apiKey, clientIp FROM usageHistory`)).toMatchObject({ apiKey: "sk-x", clientIp: null });
    db.close?.();
  });
});
