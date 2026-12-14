// Single source of truth for "what state is this provider credential in?".
// Pure: derives everything from the connection record the dashboard already receives.

export const KEY_STATE = {
  REVOKED: "revoked",
  EXPIRED: "expired",
  FAILING: "failing",
  LIMITED: "limited",
  UNVERIFIED: "unverified",
  VALID: "valid",
  DISABLED: "disabled",
};

// Display / sort order: worst first.
export const KEY_STATE_ORDER = [
  KEY_STATE.REVOKED, KEY_STATE.EXPIRED, KEY_STATE.FAILING, KEY_STATE.LIMITED,
  KEY_STATE.UNVERIFIED, KEY_STATE.VALID, KEY_STATE.DISABLED,
];

export const ATTENTION_STATES = new Set([KEY_STATE.REVOKED, KEY_STATE.EXPIRED, KEY_STATE.FAILING, KEY_STATE.LIMITED]);

// 401 only: a 403 is often a region/IP or permission block that says nothing about the key itself,
// and "revoked" feeds a bulk delete, so it must not be guessed.
const AUTH_STATUS_CODES = new Set([401]);
const RATE_LIMIT_CODE = 429;
const AUTH_ERROR_PATTERN = /revoked|unauthori[sz]ed|authentication|invalid[^.]{0,20}(token|key|credential)/i;
const PROBLEM_STATUSES = new Set(["error", "unavailable", "expired"]);
const MODEL_LOCK_PREFIX = "modelLock_";
const MAX_REASON_LENGTH = 160;

function toMs(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function latest(...values) {
  const times = values.map(toMs).filter((v) => v !== null);
  return times.length ? Math.max(...times) : null;
}

function activeLockUntil(connection, now) {
  const candidates = Object.entries(connection)
    .filter(([key]) => key.startsWith(MODEL_LOCK_PREFIX))
    .map(([, value]) => toMs(value));
  candidates.push(toMs(connection.rateLimitedUntil));
  const future = candidates.filter((ms) => ms !== null && ms > now);
  return future.length ? Math.min(...future) : null;
}

export function formatDuration(ms) {
  const totalMinutes = Math.max(0, Math.round(ms / 60000));
  if (totalMinutes < 1) return "under a minute";
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 48) return totalMinutes % 60 ? `${hours}h ${totalMinutes % 60}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function clip(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > MAX_REASON_LENGTH ? `${clean.slice(0, MAX_REASON_LENGTH)}…` : clean;
}

function failureReason(connection, now, fallback) {
  const code = Number(connection.errorCode) || null;
  const parts = [];
  if (code) parts.push(`HTTP ${code}`);
  const message = clip(connection.lastError);
  parts.push(message || fallback);
  const since = toMs(connection.lastErrorAt);
  if (since) parts.push(`since ${formatDuration(now - since)} ago`);
  return parts.join(" · ");
}

/**
 * @returns {{ state: string, reason: string, until: number|null }}
 */
export function getKeyHealth(connection, now = Date.now()) {
  if (!connection) return { state: KEY_STATE.UNVERIFIED, reason: "", until: null };
  if (connection.isActive === false) {
    return { state: KEY_STATE.DISABLED, reason: "Turned off — not used for routing", until: null };
  }

  const status = connection.testStatus;
  const code = Number(connection.errorCode) || null;
  const hasProblem = PROBLEM_STATUSES.has(status);
  const lockUntil = activeLockUntil(connection, now);

  const expiresAt = toMs(connection.expiresAt);
  const tokenExpired = connection.authType === "oauth" && expiresAt !== null && expiresAt <= now;
  if (status === "expired" || (tokenExpired && connection.hasRefreshToken === false)) {
    const when = expiresAt ? `Access token expired ${formatDuration(now - expiresAt)} ago` : "Access token expired";
    const renew = connection.hasRefreshToken === false ? " · no refresh token, cannot renew" : "";
    return { state: KEY_STATE.EXPIRED, reason: `${when}${renew}`, until: null };
  }

  if (hasProblem && (AUTH_STATUS_CODES.has(code) || AUTH_ERROR_PATTERN.test(connection.lastError || ""))) {
    return { state: KEY_STATE.REVOKED, reason: failureReason(connection, now, "Rejected by the provider"), until: null };
  }

  if (lockUntil) {
    const resets = `retry in ${formatDuration(lockUntil - now)}`;
    if (!code || code === RATE_LIMIT_CODE) {
      const message = clip(connection.lastError);
      return { state: KEY_STATE.LIMITED, reason: [code ? `HTTP ${code}` : null, message || "Rate limited", resets].filter(Boolean).join(" · "), until: lockUntil };
    }
    return { state: KEY_STATE.FAILING, reason: `${failureReason(connection, now, "Provider error")} · ${resets}`, until: lockUntil };
  }

  // "unavailable" whose cooldown has passed is retried by the router, so it is no longer a failure.
  if (status === "error") {
    return { state: KEY_STATE.FAILING, reason: failureReason(connection, now, "Last check failed"), until: null };
  }

  const verifiedAt = latest(connection.lastTested, connection.lastSuccessAt, connection.lastUsedAt);
  if (verifiedAt === null) {
    return { state: KEY_STATE.UNVERIFIED, reason: "Never checked and no successful request yet", until: null };
  }
  return { state: KEY_STATE.VALID, reason: `Working ${formatDuration(now - verifiedAt)} ago`, until: null };
}

export function countKeyStates(healthList) {
  const counts = Object.fromEntries(KEY_STATE_ORDER.map((state) => [state, 0]));
  for (const health of healthList) counts[health.state] += 1;
  return counts;
}
