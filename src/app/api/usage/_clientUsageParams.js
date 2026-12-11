// Shared query-param validation for the per-API-key usage routes.
// Auth: these live under /api/usage, which dashboardGuard.js (PROTECTED_API_PATHS +
// deny-by-default for /api/*) gates behind the dashboard session / CLI token.
export const VALID_PERIODS = new Set(["24h", "7d", "30d", "60d", "all"]);

const KEY_REF_RE = /^(none|id:[A-Za-z0-9-]{1,64}|masked:[^\s]{1,40})$/;
const CLIENT_HASH_RE = /^[0-9a-f]{8,32}$/;
const IP_RE = /^[0-9a-fA-F:.]{2,64}$/;

export function readPeriod(searchParams, fallback) {
  const p = searchParams.get("period") || fallback;
  return VALID_PERIODS.has(p) ? p : null;
}

export function readKeyRef(searchParams) {
  const v = searchParams.get("keyRef");
  if (!v) return { ok: true, value: null };
  return KEY_REF_RE.test(v) ? { ok: true, value: v } : { ok: false };
}

export function readClientHash(searchParams) {
  const v = searchParams.get("clientHash");
  if (!v) return { ok: true, value: null };
  return CLIENT_HASH_RE.test(v) ? { ok: true, value: v } : { ok: false };
}

export function readIp(searchParams) {
  const v = searchParams.get("ip");
  if (!v) return { ok: true, value: null };
  return IP_RE.test(v) ? { ok: true, value: v } : { ok: false };
}

export function readInt(searchParams, name, def, min, max) {
  const raw = searchParams.get(name);
  if (raw == null || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}
