import { describe, it, expect } from "vitest";
import { getKeyHealth, countKeyStates, formatDuration, KEY_STATE } from "@/shared/utils/keyHealth";

const NOW = Date.parse("2026-12-14T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const ahead = (min) => new Date(NOW + min * 60000).toISOString();
const state = (conn) => getKeyHealth(conn, NOW).state;

describe("getKeyHealth", () => {
  it("is unverified when stamped active but never checked or used", () => {
    expect(state({ authType: "oauth", testStatus: "active" })).toBe(KEY_STATE.UNVERIFIED);
  });

  it("is valid after a check or a successful request", () => {
    expect(state({ testStatus: "active", lastTested: ago(4) })).toBe(KEY_STATE.VALID);
    const health = getKeyHealth({ testStatus: "active", lastSuccessAt: ago(4) }, NOW);
    expect(health.state).toBe(KEY_STATE.VALID);
    expect(health.reason).toContain("4 min");
  });

  it("is revoked on 401 or an auth-shaped error, with the reason", () => {
    const health = getKeyHealth({ testStatus: "unavailable", errorCode: 401, lastError: "OAuth token has been revoked", lastErrorAt: ago(90) }, NOW);
    expect(health.state).toBe(KEY_STATE.REVOKED);
    expect(health.reason).toContain("HTTP 401");
    expect(health.reason).toContain("revoked");
    // 403 can be a region/IP block rather than a dead key: never auto-classified as revoked.
    expect(state({ testStatus: "error", errorCode: 403, lastError: "Request not allowed" })).toBe(KEY_STATE.FAILING);
    expect(state({ testStatus: "error", lastError: "Token invalid or revoked" })).toBe(KEY_STATE.REVOKED);
  });

  it("stays revoked after the retry cooldown has passed", () => {
    expect(state({ testStatus: "unavailable", errorCode: 401, lastError: "x", modelLock___all: ago(5) })).toBe(KEY_STATE.REVOKED);
  });

  it("is expired only when the token cannot be renewed", () => {
    const base = { authType: "oauth", testStatus: "active", expiresAt: ago(60), lastTested: ago(120) };
    expect(state({ ...base, hasRefreshToken: false })).toBe(KEY_STATE.EXPIRED);
    expect(state({ ...base, hasRefreshToken: true })).toBe(KEY_STATE.VALID);
    expect(state({ testStatus: "expired" })).toBe(KEY_STATE.EXPIRED);
  });

  it("is limited while a 429 cooldown is running and recovers afterwards", () => {
    const limited = getKeyHealth({ testStatus: "unavailable", errorCode: 429, lastError: "rate limit", modelLock___all: ahead(134), lastSuccessAt: ago(10) }, NOW);
    expect(limited.state).toBe(KEY_STATE.LIMITED);
    expect(limited.reason).toContain("2h 14m");
    expect(state({ testStatus: "unavailable", errorCode: 429, modelLock___all: ago(1), lastSuccessAt: ago(10) })).toBe(KEY_STATE.VALID);
  });

  it("is failing for other errors", () => {
    expect(state({ testStatus: "unavailable", errorCode: 503, lastError: "overloaded", modelLock_x: ahead(5) })).toBe(KEY_STATE.FAILING);
    expect(state({ testStatus: "error", errorCode: 500, lastError: "boom" })).toBe(KEY_STATE.FAILING);
  });

  it("reports disabled before anything else", () => {
    expect(state({ isActive: false, testStatus: "error", errorCode: 401 })).toBe(KEY_STATE.DISABLED);
  });

  it("clips very long provider messages", () => {
    const health = getKeyHealth({ testStatus: "error", errorCode: 500, lastError: "x".repeat(500) }, NOW);
    expect(health.reason.length).toBeLessThan(220);
  });
});

describe("helpers", () => {
  it("counts states", () => {
    const counts = countKeyStates([{ state: KEY_STATE.VALID }, { state: KEY_STATE.VALID }, { state: KEY_STATE.REVOKED }]);
    expect(counts.valid).toBe(2);
    expect(counts.revoked).toBe(1);
    expect(counts.limited).toBe(0);
  });

  it("formats durations", () => {
    expect(formatDuration(20000)).toBe("under a minute");
    expect(formatDuration(5 * 60000)).toBe("5 min");
    expect(formatDuration(120 * 60000)).toBe("2h");
    expect(formatDuration(72 * 3600000)).toBe("3d");
  });
});
