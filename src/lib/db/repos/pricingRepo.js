import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";

const pricingKv = makeKv("pricing");
const CACHE_TTL_MS = 5000;

const cacheByDb = new WeakMap();

function getCacheState(db) {
  let state = cacheByDb.get(db);
  if (!state) {
    state = {
      userPricing: null,
      userPricingExpiresAt: 0,
      mergedPricing: null,
      mergedPricingExpiresAt: 0,
    };
    cacheByDb.set(db, state);
  }
  return state;
}

export function invalidatePricingCache(db) {
  if (db) cacheByDb.delete(db);
}

function getUserPricingCached(db) {
  const now = Date.now();
  const state = getCacheState(db);
  if (state.userPricing && state.userPricingExpiresAt > now) {
    return state.userPricing;
  }
  const rows = db.all(`SELECT key, value FROM kv WHERE scope = 'pricing'`);
  const out = {};
  for (const r of rows) out[r.key] = parseJson(r.value);
  state.userPricing = out;
  state.userPricingExpiresAt = now + CACHE_TTL_MS;
  return out;
}

export async function getPricing() {
  const db = await getAdapter();
  const now = Date.now();
  const state = getCacheState(db);
  if (state.mergedPricing && state.mergedPricingExpiresAt > now) {
    return state.mergedPricing;
  }

  const userPricing = getUserPricingCached(db);
  const { PROVIDER_PRICING } = await import("open-sse/providers/pricing.js");
  const merged = {};

  for (const [provider, models] of Object.entries(PROVIDER_PRICING)) {
    merged[provider] = { ...models };
    if (userPricing[provider]) {
      for (const [model, pricing] of Object.entries(userPricing[provider])) {
        merged[provider][model] = merged[provider][model]
          ? { ...merged[provider][model], ...pricing }
          : pricing;
      }
    }
  }

  for (const [provider, models] of Object.entries(userPricing)) {
    if (!merged[provider]) {
      merged[provider] = { ...models };
    } else {
      for (const [model, pricing] of Object.entries(models)) {
        if (!merged[provider][model]) merged[provider][model] = pricing;
      }
    }
  }

  state.mergedPricing = merged;
  state.mergedPricingExpiresAt = now + CACHE_TTL_MS;
  return merged;
}

export async function getPricingForModel(provider, model) {
  if (!model) return null;
  const db = await getAdapter();
  const userPricing = getUserPricingCached(db);
  if (provider && userPricing[provider]?.[model]) return { ...userPricing[provider][model] };
  const { getPricingForModel: resolveConst, PROVIDER_PRICING, isFreeModel } = await import("open-sse/providers/pricing.js");
  // A hand-written gateway price and a free namespace stay authoritative; next
  // comes the list price synced daily from models.dev, so a price change upstream
  // needs no code change; the static tables remain the fallback.
  if (provider && PROVIDER_PRICING[provider]?.[model]) return PROVIDER_PRICING[provider][model];
  if (!isFreeModel(model)) {
    const { getCatalogPricing } = await import("open-sse/providers/catalogOverride.js");
    const synced = getCatalogPricing(provider, model);
    if (synced) return synced;
  }
  return resolveConst(provider, model);
}

// Atomic merge inside transaction (per-provider read-modify-write)
export async function updatePricing(pricingData) {
  const db = await getAdapter();
  db.transaction(() => {
    for (const [provider, models] of Object.entries(pricingData)) {
      const row = db.get(`SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
      const current = row ? (parseJson(row.value, {}) || {}) : {};
      const merged = { ...current };
      for (const [model, pricing] of Object.entries(models)) {
        merged[model] = pricing;
      }
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [provider, stringifyJson(merged)]
      );
    }
  });
  invalidatePricingCache(db);
  return structuredClone(getUserPricingCached(db));
}

export async function resetPricing(provider, model) {
  const db = await getAdapter();
  if (!provider) return structuredClone(getUserPricingCached(db));
  db.transaction(() => {
    if (!model) {
      db.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
      return;
    }
    const row = db.get(`SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
    const current = row ? (parseJson(row.value, {}) || {}) : {};
    delete current[model];
    if (Object.keys(current).length === 0) {
      db.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
    } else {
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [provider, stringifyJson(current)]
      );
    }
  });
  invalidatePricingCache(db);
  return structuredClone(getUserPricingCached(db));
}

export async function resetAllPricing() {
  const db = await getAdapter();
  await pricingKv.clear();
  invalidatePricingCache(db);
  return {};
}
