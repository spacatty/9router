import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const CACHE_TTL_MS = 5000;
const poolsCacheByDb = new WeakMap();

export function invalidateProxyPoolsCache(db) {
  if (db) poolsCacheByDb.delete(db);
}

function loadPoolsCached(db) {
  const now = Date.now();
  const cached = poolsCacheByDb.get(db);
  if (cached && cached.expiresAt > now) return cached;

  const list = db.all(`SELECT * FROM proxyPools`).map(rowToPool);
  list.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  const byId = new Map();
  for (const pool of list) byId.set(pool.id, pool);
  const state = { list, byId, expiresAt: now + CACHE_TTL_MS };
  poolsCacheByDb.set(db, state);
  return state;
}

function rowToPool(row) {
  if (!row) return null;
  const extra = parseJson(row.data, {});
  return {
    ...extra,
    id: row.id,
    isActive: row.isActive === 1 || row.isActive === true,
    testStatus: row.testStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function poolToRow(p) {
  const { id, isActive, testStatus, createdAt, updatedAt, ...rest } = p;
  return {
    id,
    isActive: isActive === false ? 0 : 1,
    testStatus: testStatus ?? null,
    data: stringifyJson(rest),
    createdAt,
    updatedAt,
  };
}

function upsert(db, p) {
  const r = poolToRow(p);
  db.run(
    `INSERT INTO proxyPools(id, isActive, testStatus, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       isActive=excluded.isActive, testStatus=excluded.testStatus,
       data=excluded.data, updatedAt=excluded.updatedAt`,
    [r.id, r.isActive, r.testStatus, r.data, r.createdAt, r.updatedAt]
  );
}

export async function getProxyPools(filter = {}) {
  const db = await getAdapter();
  const { list } = loadPoolsCached(db);
  const filtered = list.filter((p) => {
    if (filter.isActive !== undefined && p.isActive !== Boolean(filter.isActive)) return false;
    if (filter.testStatus && p.testStatus !== filter.testStatus) return false;
    return true;
  });
  return filtered.map((p) => structuredClone(p));
}

export async function getProxyPoolById(id) {
  const db = await getAdapter();
  const pool = loadPoolsCached(db).byId.get(id);
  return pool ? structuredClone(pool) : null;
}

export async function createProxyPool(data) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const pool = {
    id: data.id || uuidv4(),
    name: data.name,
    proxyUrl: data.proxyUrl,
    noProxy: data.noProxy || "",
    type: data.type || "http",
    isActive: data.isActive !== undefined ? data.isActive : true,
    strictProxy: data.strictProxy === true,
    testStatus: data.testStatus || "unknown",
    lastTestedAt: data.lastTestedAt || null,
    lastError: data.lastError || null,
    createdAt: now,
    updatedAt: now,
  };
  upsert(db, pool);
  invalidateProxyPoolsCache(db);
  return pool;
}

export async function updateProxyPool(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM proxyPools WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToPool(row), ...data, updatedAt: new Date().toISOString() };
    upsert(db, merged);
    result = merged;
  });
  invalidateProxyPoolsCache(db);
  return result;
}

export async function deleteProxyPool(id) {
  const db = await getAdapter();
  let removed = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM proxyPools WHERE id = ?`, [id]);
    if (!row) return;
    removed = rowToPool(row);
    db.run(`DELETE FROM proxyPools WHERE id = ?`, [id]);
  });
  invalidateProxyPoolsCache(db);
  return removed;
}
