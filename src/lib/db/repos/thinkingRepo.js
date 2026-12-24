import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../../dataDir.js";
import { getAdapterSync } from "../driver.js";
import { THINKING_LIMITS } from "../../../../open-sse/config/runtimeConfig.js";

const {
  ttlMs: TTL_MS, cleanupMs: CLEANUP_MS, maxRows: MAX_ROWS, maxBytes: MAX_BYTES,
  maxSqlJsBytes: MAX_SQLJS_BYTES, entryBytes: MAX_ITEM_BYTES,
} = THINKING_LIMITS;
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_FILE = path.join(DATA_DIR, "auth", "thinking-cache.key");
const MAX_CACHE_ENTRIES = 512;
const NEGATIVE_TTL_MS = 5000;
const thinkingCacheByDb = new WeakMap();
const wrappedDbs = new WeakSet();
let internalWriteDepth = 0;
let secret;
let warned = false;

function getDbCache(db) {
  let cache = thinkingCacheByDb.get(db);
  if (!cache) {
    cache = new Map();
    thinkingCacheByDb.set(db, cache);
  }
  if (!wrappedDbs.has(db)) {
    wrappedDbs.add(db);
    if (typeof db.run === "function") {
      const origRun = db.run;
      try {
        db.run = function (sql, params) {
          const res = origRun.call(this, sql, params);
          if (!internalWriteDepth && typeof sql === "string" && /thinkingCache/i.test(sql)) {
            cache.clear();
          }
          return res;
        };
      } catch { /* non-writable adapter mock */ }
    }
    if (typeof db.exec === "function") {
      const origExec = db.exec;
      try {
        db.exec = function (sql) {
          const res = origExec.call(this, sql);
          if (!internalWriteDepth && typeof sql === "string" && /thinkingCache/i.test(sql)) {
            cache.clear();
          }
          return res;
        };
      } catch { /* non-writable adapter mock */ }
    }
  }
  return cache;
}

function setLru(cache, key, entry) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, entry);
}

// Only the installation key stays in memory; never put it in SQLite or exported settings.
function keyMaterial() {
  if (secret) return secret;
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(KEY_FILE)) {
    try {
      fs.writeFileSync(KEY_FILE, randomBytes(KEY_BYTES), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const key = fs.readFileSync(KEY_FILE);
  if (key.length !== KEY_BYTES) throw new Error("Invalid local cache key");
  secret = key;
  return key;
}

function cacheKey(kind, id) {
  return createHash("sha256").update(JSON.stringify([kind, id])).digest("hex");
}

function warnUnavailable() {
  if (warned) return;
  warned = true;
  console.warn("[THINKING] Local replay storage unavailable; skipping cached thinking");
}

export function readThinking(kind, id) {
  if (!id) return null;
  try {
    const db = getAdapterSync();
    const cache = getDbCache(db);
    const key = cacheKey(kind, id);
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.value === null ? null : structuredClone(cached.value);
    }
    if (cached) cache.delete(key);

    const row = db.get(
      "SELECT payload, expiresAt FROM thinkingCache WHERE key = ? AND expiresAt > ? AND sizeBytes <= ?",
      [key, now, MAX_ITEM_BYTES]
    );
    if (!row) {
      setLru(cache, key, { value: null, expiresAt: now + NEGATIVE_TTL_MS });
      return null;
    }
    const data = Buffer.from(row.payload, "base64");
    const decipher = createDecipheriv(ALGORITHM, keyMaterial(), data.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(`${key}:${row.expiresAt}`));
    decipher.setAuthTag(data.subarray(-TAG_BYTES));
    const plaintext = Buffer.concat([decipher.update(data.subarray(IV_BYTES, -TAG_BYTES)), decipher.final()]);
    const parsed = JSON.parse(plaintext.toString("utf8"));
    setLru(cache, key, { value: parsed, expiresAt: row.expiresAt });
    return structuredClone(parsed);
  } catch {
    warnUnavailable();
    return null;
  }
}

function prune(db, now) {
  let deleted = false;
  const expiredRes = db.run("DELETE FROM thinkingCache WHERE expiresAt <= ?", [now]);
  if ((expiredRes?.changes ?? 0) > 0) deleted = true;
  const limit = db.driver === "sql.js" ? MAX_SQLJS_BYTES : MAX_BYTES;
  const usage = db.get("SELECT COUNT(*) AS n, SUM(sizeBytes) AS bytes FROM thinkingCache");
  if (usage.n <= MAX_ROWS && usage.bytes <= limit) return deleted;
  const trimRes = db.run(`DELETE FROM thinkingCache WHERE rowid IN (
    SELECT id FROM (
      SELECT rowid AS id, ROW_NUMBER() OVER recent AS position, SUM(sizeBytes) OVER recent AS bytes
      FROM thinkingCache WINDOW recent AS (ORDER BY expiresAt DESC, rowid DESC)
    ) WHERE position > ? OR bytes > ?
  )`, [MAX_ROWS, limit]);
  if ((trimRes?.changes ?? 0) > 0) deleted = true;
  return deleted;
}

// One transaction per completed turn. Null deletes a previously stored entry.
export function writeThinking(changes) {
  if (!changes.length) return false;
  try {
    const db = getAdapterSync();
    const cache = getDbCache(db);
    const now = Date.now();
    const expiresAt = now + TTL_MS;
    let pruned = false;
    internalWriteDepth++;
    try {
      db.transaction(() => {
        for (const { kind, id, value } of changes) {
          const key = cacheKey(kind, id);
          if (value === null) {
            db.run("DELETE FROM thinkingCache WHERE key = ?", [key]);
            continue;
          }
          const iv = randomBytes(IV_BYTES);
          const cipher = createCipheriv(ALGORITHM, keyMaterial(), iv);
          cipher.setAAD(Buffer.from(`${key}:${expiresAt}`));
          const payload = Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]).toString("base64");
          if (payload.length > MAX_ITEM_BYTES) throw new Error("Oversized thinking entry");
          db.run("INSERT OR REPLACE INTO thinkingCache(key, kind, expiresAt, sizeBytes, payload) VALUES(?, ?, ?, ?, ?)",
            [key, kind, expiresAt, payload.length, payload]);
        }
        pruned = prune(db, now);
      });
    } finally {
      internalWriteDepth--;
    }
    if (pruned) {
      cache.clear();
    } else {
      for (const { kind, id, value } of changes) {
        const key = cacheKey(kind, id);
        if (value === null) cache.delete(key);
        else setLru(cache, key, { value: structuredClone(value), expiresAt });
      }
    }
    return true;
  } catch {
    warnUnavailable();
    return false;
  }
}

// Do not open a DB or dirty an idle sql.js database just to check expiry.
setInterval(() => {
  try {
    const db = getAdapterSync();
    const now = Date.now();
    if (db.get("SELECT 1 FROM thinkingCache WHERE expiresAt <= ? LIMIT 1", [now])) {
      let pruned = false;
      internalWriteDepth++;
      try {
        pruned = prune(db, now);
      } finally {
        internalWriteDepth--;
      }
      if (pruned) thinkingCacheByDb.get(db)?.clear();
    }
  } catch {
    warnUnavailable();
  }
}, CLEANUP_MS).unref?.();
