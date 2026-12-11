import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  classifyAnthropicKey,
  parseImportText,
  planAnthropicImport,
  maskKey,
  buildConnectionData,
  redactSecrets,
  mapWithConcurrency,
} from "../../src/lib/anthropicKeyImport.js";

const OAT = (n) => `sk-ant-oat01-${"a".repeat(40)}${n}`;
const API = (n) => `sk-ant-api03-${"b".repeat(40)}${n}`;

describe("classifyAnthropicKey", () => {
  it.each([
    ["sk-ant-oat01-xyz", true, "claude", "oauth"],
    ["sk-ant-api03-xyz", true, "anthropic", "apikey"],
    ["sk-ant-usr01-xyz", true, "anthropic", "apikey"],
    ["sk-ant-svc01-xyz", true, "anthropic", "apikey"],
  ])("accepts %s", (key, ok, provider, authType) => {
    const r = classifyAnthropicKey(key);
    expect(r.ok).toBe(ok);
    expect(r.provider).toBe(provider);
    expect(r.authType).toBe(authType);
  });

  it("rejects admin keys", () => {
    const r = classifyAnthropicKey("sk-ant-admin01-xyz");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/admin/i);
  });

  it("rejects refresh tokens", () => {
    const r = classifyAnthropicKey("sk-ant-ort01-xyz");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/refresh token/i);
  });

  it.each(["sk-proj-abc", "hello", "sk-ant-", "SK-ANT-OAT01-x"])("rejects unsupported %s", (key) => {
    const r = classifyAnthropicKey(key);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/unsupported/i);
  });

  it("rejects empty / non-string", () => {
    expect(classifyAnthropicKey("   ").ok).toBe(false);
    expect(classifyAnthropicKey(undefined).ok).toBe(false);
  });

  it("strips all whitespace including internal line-wrap spaces", () => {
    const r = classifyAnthropicKey("  sk-ant-oat01-ab\tcd \n ef ");
    expect(r.ok).toBe(true);
    expect(r.key).toBe("sk-ant-oat01-abcdef");
  });
});

describe("parseImportText", () => {
  it("parses key-only and key,name lines, skips blanks and comments", () => {
    const rows = parseImportText(`\n  sk-ant-oat01-a  \r\n# comment\nsk-ant-api03-b ,  My Key , extra\n\n`);
    expect(rows).toEqual([
      { line: 2, key: "sk-ant-oat01-a", name: "" },
      { line: 4, key: "sk-ant-api03-b", name: "My Key , extra" },
    ]);
  });

  it("returns [] for non-string", () => {
    expect(parseImportText(null)).toEqual([]);
  });
});

describe("maskKey", () => {
  it("never returns the whole key", () => {
    const k = OAT(1);
    const m = maskKey(k);
    expect(m).not.toBe(k);
    expect(m.startsWith("sk-ant-oat")).toBe(true);
    expect(m.length).toBeLessThan(20);
    expect(maskKey("short")).toBe("…");
  });
});

describe("planAnthropicImport", () => {
  it("routes by prefix and numbers names per provider from existing count + 1", () => {
    const existing = [
      { provider: "claude", authType: "oauth", name: "Company Key 1", accessToken: "x1" },
      { provider: "claude", authType: "oauth", name: "Someone", accessToken: "x2" },
      { provider: "anthropic", authType: "apikey", name: "Anthropic Key 1", apiKey: "y1" },
    ];
    const rows = planAnthropicImport(
      [{ key: OAT(1) }, { key: API(1) }, { key: OAT(2) }],
      existing
    );
    expect(rows.map((r) => [r.provider, r.name, r.status])).toEqual([
      ["claude", "Company Key 3", "ready"],
      ["anthropic", "Anthropic Key 2", "ready"],
      ["claude", "Company Key 4", "ready"],
    ]);
  });

  it("skips numbers already taken by existing names or explicit names in the batch", () => {
    const existing = [{ provider: "claude", authType: "oauth", name: "Company Key 2", accessToken: "x" }];
    const rows = planAnthropicImport(
      [{ key: OAT(1) }, { key: OAT(2), name: "Company Key 3" }, { key: OAT(3) }],
      existing
    );
    // count=1 → starts at 2; 2 is taken (existing), 3 reserved (explicit) → 4, then 5
    expect(rows.map((r) => r.name)).toEqual(["Company Key 4", "Company Key 3", "Company Key 5"]);
  });

  it("dedupes within the batch and against stored connections", () => {
    const existing = [{ provider: "anthropic", authType: "apikey", name: "k", apiKey: API(9) }];
    const rows = planAnthropicImport([{ key: OAT(1) }, { key: OAT(1) }, { key: API(9) }], existing);
    expect(rows.map((r) => r.status)).toEqual(["ready", "duplicate", "duplicate"]);
    expect(rows[1].error).toMatch(/earlier line/);
    expect(rows[2].error).toMatch(/already stored/i);
  });

  it("rejects explicit names that collide", () => {
    const existing = [{ provider: "claude", authType: "oauth", name: "Laptop", accessToken: "x" }];
    const rows = planAnthropicImport(
      [{ key: OAT(1), name: "Laptop" }, { key: OAT(2), name: "A" }, { key: OAT(3), name: "A" }],
      existing
    );
    expect(rows.map((r) => r.status)).toEqual(["rejected", "ready", "rejected"]);
  });

  it("reports rejected prefixes with a reason", () => {
    const rows = planAnthropicImport([{ key: "sk-ant-admin01-x" }, { key: "nope" }], []);
    expect(rows.every((r) => r.status === "rejected" && r.error)).toBe(true);
  });
});

describe("buildConnectionData", () => {
  it("matches the owner's script shape for oauth tokens", () => {
    expect(buildConnectionData({ provider: "claude", name: "Company Key 1", key: "T" })).toMatchObject({
      provider: "claude", authType: "oauth", accessToken: "T", providerSpecificData: {}, testStatus: "active",
    });
  });
  it("uses apiKey + no-overwrite for console keys", () => {
    expect(buildConnectionData({ provider: "anthropic", name: "Anthropic Key 1", key: "K" })).toMatchObject({
      provider: "anthropic", authType: "apikey", apiKey: "K", testStatus: "active", allowOverwrite: false,
    });
  });
});

describe("helpers", () => {
  it("redactSecrets masks any embedded key", () => {
    const k = OAT(7);
    expect(redactSecrets(`bad token ${k} here`, [k])).not.toContain(k);
  });
  it("mapWithConcurrency caps in-flight work and preserves order", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBeLessThanOrEqual(3);
  });
});

// ── Route, with upstream validation mocked ───────────────────────────────────

const originalDataDir = process.env.DATA_DIR;

describe("POST /api/providers/anthropic-bulk-import", () => {
  let tempDir;
  let POST;
  let db;
  let testCreds;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-anthropic-bulk-"));
    process.env.DATA_DIR = tempDir;
    try { global._dbAdapter?.instance?.close?.(); } catch { /* ignore */ }
    delete global._dbAdapter;
    vi.resetModules();
    vi.doMock("next/server", () => ({
      NextResponse: {
        json(body, init = {}) {
          return new Response(JSON.stringify(body), {
            status: init.status || 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
    }));
    testCreds = vi.fn();
    vi.doMock("@/app/api/providers/[id]/test/testUtils.js", () => ({ testConnectionCredentials: testCreds }));
    ({ POST } = await import("@/app/api/providers/anthropic-bulk-import/route.js"));
    db = await import("@/lib/db/index.js");
  });

  afterEach(() => {
    vi.doUnmock("next/server");
    vi.doUnmock("@/app/api/providers/[id]/test/testUtils.js");
    vi.resetModules();
    try { global._dbAdapter?.instance?.close?.(); } catch { /* ignore */ }
    delete global._dbAdapter;
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* sqlite handle on windows */ }
  });

  const req = (body, contentType = "application/json") =>
    new Request("http://localhost/api/providers/anthropic-bulk-import", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: JSON.stringify(body),
    });

  it("rejects non-JSON content type and bad actions", async () => {
    expect((await POST(req({ action: "validate", text: OAT(1) }, "text/plain"))).status).toBe(415);
    expect((await POST(req({ action: "nope", text: OAT(1) }))).status).toBe(400);
    expect((await POST(req({ action: "validate", text: "  \n" }))).status).toBe(400);
  });

  it("validate: returns masked rows with upstream result, never the key, writes nothing", async () => {
    const bad = OAT(2);
    testCreds.mockImplementation(async (conn) =>
      conn.accessToken === bad
        ? { valid: false, error: `Token invalid ${bad}`, status: 401 }
        : { valid: true, error: null, status: 200 }
    );
    const text = [OAT(1), bad, API(1), "sk-ant-admin01-zzzzzzzzzzzzzzzzzzzz", OAT(1)].join("\n");
    const res = await POST(req({ action: "validate", text }));
    expect(res.status).toBe(200);
    const raw = await res.text();
    for (const k of [OAT(1), bad, API(1)]) expect(raw).not.toContain(k);
    const data = JSON.parse(raw);
    expect(data.rows.map((r) => r.status)).toEqual(["ready", "ready", "ready", "rejected", "duplicate"]);
    expect(data.rows[1].validation).toMatchObject({ valid: false, status: 401 });
    expect(data.rows[2]).toMatchObject({ provider: "anthropic", name: "Anthropic Key 1" });
    expect(testCreds).toHaveBeenCalledTimes(3);
    expect(await db.getProviderConnections({})).toHaveLength(0);
  });

  it("import: saves only valid rows, plus failed rows explicitly forced; reuses preview result", async () => {
    const rateLimited = OAT(2);
    const invalid = OAT(3);
    testCreds.mockImplementation(async (conn) => {
      const k = conn.accessToken || conn.apiKey;
      if (k === rateLimited) return { valid: false, error: "rate_limit_error", status: 429 };
      if (k === invalid) return { valid: false, error: "Token invalid or revoked", status: 401 };
      return { valid: true, error: null, status: 200 };
    });
    const text = [OAT(1), rateLimited, invalid, `${API(1)}, Console`].join("\n");
    await POST(req({ action: "validate", text }));
    expect(testCreds).toHaveBeenCalledTimes(4);

    const res = await POST(req({ action: "import", text, force: [1] }));
    const raw = await res.text();
    for (const k of [OAT(1), rateLimited, invalid, API(1)]) expect(raw).not.toContain(k);
    const data = JSON.parse(raw);
    expect(testCreds).toHaveBeenCalledTimes(4); // cached, not re-probed
    expect(data.rows.map((r) => r.status)).toEqual(["imported", "imported", "skipped", "imported"]);
    expect(data.rows[1].forced).toBe(true);
    expect(data.summary.imported).toBe(3);

    const claude = await db.getProviderConnections({ provider: "claude" });
    expect(claude.map((c) => c.name).sort()).toEqual(["Company Key 1", "Company Key 2"]);
    expect(claude[0]).toMatchObject({ authType: "oauth", testStatus: "active" });
    expect(claude.map((c) => c.accessToken).sort()).toEqual([OAT(1), rateLimited].sort());
    const anth = await db.getProviderConnections({ provider: "anthropic" });
    expect(anth).toHaveLength(1);
    expect(anth[0]).toMatchObject({ name: "Console", authType: "apikey", apiKey: API(1) });

    // Re-importing the same text: everything is now a stored duplicate.
    const again = await (await POST(req({ action: "import", text }))).json();
    expect(again.rows.filter((r) => r.status === "duplicate")).toHaveLength(3);
    expect(again.summary.imported).toBe(0);
  });

  it("import validates rows that were never previewed, and treats a thrown probe as invalid", async () => {
    testCreds.mockRejectedValue(new Error(`socket hang up ${OAT(5)}`));
    const res = await POST(req({ action: "import", text: OAT(5) }));
    const raw = await res.text();
    expect(raw).not.toContain(OAT(5));
    const data = JSON.parse(raw);
    expect(testCreds).toHaveBeenCalledTimes(1);
    expect(data.rows[0].status).toBe("skipped");
    expect(await db.getProviderConnections({})).toHaveLength(0);
  });
});
