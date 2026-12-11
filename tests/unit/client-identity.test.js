// Client fingerprint extraction (src/lib/clientIdentity.js).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildClientIdentity, computeClientHash, parseClaudeUserId } from "@/lib/clientIdentity.js";

const TOKEN = "peer-token-fixture";

function req(headers) {
  return { headers: new Headers(headers) };
}

const CLAUDE_HEADERS = {
  "user-agent": "claude-cli/2.1.3 (external, cli)",
  "x-app": "cli",
  "x-stainless-lang": "js",
  "x-stainless-os": "MacOS",
  "x-stainless-arch": "arm64",
  "x-stainless-runtime": "node",
  "x-stainless-runtime-version": "v22.1.0",
  "x-stainless-package-version": "0.60.0",
  "anthropic-beta": "claude-code-20250219,oauth-2025-04-20",
  "authorization": "Bearer sk-secret-gateway-key",
  "x-api-key": "sk-ant-secret",
  "cookie": "auth_token=abc",
};

const SESSION_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("buildClientIdentity", () => {
  const orig = process.env.NINEROUTER_PEER_TOKEN;
  beforeEach(() => { process.env.NINEROUTER_PEER_TOKEN = TOKEN; });
  afterEach(() => {
    if (orig === undefined) delete process.env.NINEROUTER_PEER_TOKEN;
    else process.env.NINEROUTER_PEER_TOKEN = orig;
  });

  it("extracts IP only when custom-server proved the stamp", () => {
    const trusted = buildClientIdentity(req({ "x-9r-peer-token": TOKEN, "x-9r-real-ip": "203.0.113.9", "x-9r-ip-source": "x-forwarded-for" }));
    expect(trusted.ip).toBe("203.0.113.9");
    expect(trusted.ipSource).toBe("x-forwarded-for");

    const forged = buildClientIdentity(req({ "x-9r-peer-token": "wrong", "x-9r-real-ip": "127.0.0.1" }));
    expect(forged.ip).toBeNull();
    expect(forged.ipSource).toBe("unverified");
  });

  it("captures client-reported app/sdk headers and Claude Code device/session", () => {
    const userId = JSON.stringify({ device_id: "d".repeat(64), account_uuid: "11111111-2222-3333-4444-555555555555", session_id: SESSION_UUID });
    const id = buildClientIdentity(req({ ...CLAUDE_HEADERS, "x-9r-peer-token": TOKEN, "x-9r-real-ip": "198.51.100.1" }), { metadata: { user_id: userId } });
    expect(id.userAgent).toBe("claude-cli/2.1.3 (external, cli)");
    expect(id.info.app).toBe("cli");
    expect(id.info.sdk).toMatchObject({ lang: "js", os: "MacOS", arch: "arm64", runtime: "node", packageVersion: "0.60.0" });
    expect(id.info.anthropicBeta).toContain("claude-code");
    expect(id.info.deviceId).toBe("d".repeat(64));
    expect(id.info.sessionId).toBe(SESSION_UUID);
    expect(id.clientHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("never stores credential headers", () => {
    const id = buildClientIdentity(req({ ...CLAUDE_HEADERS, "x-9r-peer-token": TOKEN, "x-9r-real-ip": "198.51.100.1", "x-goog-api-key": "AIzaSecret" }));
    const dump = JSON.stringify(id);
    for (const secret of ["sk-secret-gateway-key", "sk-ant-secret", "auth_token", "AIzaSecret", TOKEN]) {
      expect(dump).not.toContain(secret);
    }
  });

  it("parses legacy Claude user_id and session headers", () => {
    const legacy = "user_" + "a".repeat(64) + "_account__session_" + SESSION_UUID;
    expect(parseClaudeUserId(legacy)).toEqual({ deviceId: "a".repeat(64), accountUuid: null, sessionId: SESSION_UUID });
    const id = buildClientIdentity(req({ "x-claude-code-session-id": "sess-1" }));
    expect(id.info.sessionId).toBe("sess-1");
  });

  it("is fail-open on hostile input", () => {
    const id = buildClientIdentity(req({ "user-agent": "x".repeat(5000) }), { metadata: { user_id: "{not json" } });
    expect(id.userAgent.length).toBeLessThanOrEqual(512);
    const throwing = { headers: { get() { throw new Error("boom"); } } };
    expect(buildClientIdentity(throwing)).toBeNull();
  });
});

describe("computeClientHash", () => {
  const base = { ip: "203.0.113.9", userAgent: "claude-cli/2.1.3 (external, cli)", app: "cli", sdk: { lang: "js", os: "MacOS", arch: "arm64", runtime: "node" } };

  it("is stable for identical inputs and short", () => {
    expect(computeClientHash(base)).toBe(computeClientHash({ ...base }));
    expect(computeClientHash(base)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is stable across client version upgrades", () => {
    expect(computeClientHash({ ...base, userAgent: "claude-cli/2.2.0 (external, cli)" })).toBe(computeClientHash(base));
  });

  it("changes with IP, OS, or device id", () => {
    const h = computeClientHash(base);
    expect(computeClientHash({ ...base, ip: "203.0.113.10" })).not.toBe(h);
    expect(computeClientHash({ ...base, sdk: { ...base.sdk, os: "Linux" } })).not.toBe(h);
    expect(computeClientHash({ ...base, deviceId: "abc" })).not.toBe(h);
  });
});
