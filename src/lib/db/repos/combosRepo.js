import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const CACHE_TTL_MS = 5000;
const combosCacheByDb = new WeakMap();

export function invalidateCombosCache(db) {
  if (db) combosCacheByDb.delete(db);
}

function cloneCombo(combo) {
  if (!combo) return null;
  return {
    ...combo,
    models: Array.isArray(combo.models) ? [...combo.models] : [],
  };
}

function loadCombosCached(db) {
  const now = Date.now();
  const cached = combosCacheByDb.get(db);
  if (cached && cached.expiresAt > now) return cached;

  const rows = db.all(`SELECT * FROM combos ORDER BY createdAt ASC`);
  const list = rows.map(rowToCombo);
  const byName = new Map();
  const byId = new Map();
  for (const combo of list) {
    if (!byName.has(combo.name)) byName.set(combo.name, combo);
    byId.set(combo.id, combo);
  }
  const state = { list, byName, byId, expiresAt: now + CACHE_TTL_MS };
  combosCacheByDb.set(db, state);
  return state;
}

function rowToCombo(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    models: parseJson(row.models, []),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getCombos() {
  const db = await getAdapter();
  return loadCombosCached(db).list.map(cloneCombo);
}

export async function getComboById(id) {
  const db = await getAdapter();
  return cloneCombo(loadCombosCached(db).byId.get(id) || null);
}

export async function getComboByName(name) {
  const db = await getAdapter();
  return cloneCombo(loadCombosCached(db).byName.get(name) || null);
}

export async function createCombo(data) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const combo = {
    id: uuidv4(),
    name: data.name,
    kind: data.kind || null,
    models: data.models || [],
    createdAt: now,
    updatedAt: now,
  };
  db.run(
    `INSERT INTO combos(id, name, kind, models, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
    [combo.id, combo.name, combo.kind, stringifyJson(combo.models), combo.createdAt, combo.updatedAt]
  );
  invalidateCombosCache(db);
  return combo;
}

export async function updateCombo(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM combos WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToCombo(row), ...data, updatedAt: new Date().toISOString() };
    db.run(
      `UPDATE combos SET name = ?, kind = ?, models = ?, updatedAt = ? WHERE id = ?`,
      [merged.name, merged.kind, stringifyJson(merged.models || []), merged.updatedAt, id]
    );
    result = merged;
  });
  invalidateCombosCache(db);
  return result;
}

export async function deleteCombo(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM combos WHERE id = ?`, [id]);
  invalidateCombosCache(db);
  return (res?.changes ?? 0) > 0;
}
