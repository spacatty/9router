import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getProviderConnections, createProviderConnection } from "@/lib/db/index.js";
import { testConnectionCredentials } from "../[id]/test/testUtils.js";
import {
  ANTHROPIC_IMPORT_PROVIDERS,
  MAX_IMPORT_LINES,
  buildConnectionData,
  mapWithConcurrency,
  parseImportText,
  planAnthropicImport,
  redactSecrets,
  toPublicRow,
} from "@/lib/anthropicKeyImport.js";

export const dynamic = "force-dynamic";

// Auth: /api/providers/* is behind the deny-by-default /api/* gate in
// src/dashboardGuard.js (dashboard JWT cookie, CLI machine token, or requireLogin=false).

const MAX_TEXT_LENGTH = MAX_IMPORT_LINES * 700;
const VALIDATE_CONCURRENCY = 4;
const VALIDATE_TIMEOUT_MS = 20000;
const RESULT_TTL_MS = 10 * 60 * 1000;
const RESULT_CACHE_MAX = 1000;

// Validation results from the preview step, keyed by SHA-256 of the key (the key
// itself is never held here). Lets "import" reuse the preview's result instead of
// hitting Anthropic twice, without trusting a client-supplied "valid" flag.
const validationCache = new Map();

function keyHash(key) {
  return createHash("sha256").update(key).digest("hex");
}

function getCached(key) {
  const h = keyHash(key);
  const hit = validationCache.get(h);
  if (!hit) return null;
  if (Date.now() - hit.at > RESULT_TTL_MS) {
    validationCache.delete(h);
    return null;
  }
  return hit.result;
}

function setCached(key, result) {
  if (validationCache.size >= RESULT_CACHE_MAX) {
    const oldest = validationCache.keys().next().value;
    validationCache.delete(oldest);
  }
  validationCache.set(keyHash(key), { at: Date.now(), result });
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Validation timed out after ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function validateRow(row) {
  const connection = buildConnectionData(row);
  let result;
  try {
    // Same per-provider test the connection-row "test" button runs. No proxy:
    // a brand-new connection has none configured. Hosts are fixed in testUtils.
    const r = await withTimeout(testConnectionCredentials(connection, null), VALIDATE_TIMEOUT_MS);
    result = {
      valid: !!r?.valid,
      status: typeof r?.status === "number" ? r.status : null,
      error: r?.valid ? null : redactSecrets(r?.error || "Validation failed", [row.key]),
    };
  } catch (err) {
    result = { valid: false, status: null, error: redactSecrets(err?.message || "Validation failed", [row.key]) };
  }
  setCached(row.key, result);
  return result;
}

async function loadExisting() {
  const lists = await Promise.all(
    ANTHROPIC_IMPORT_PROVIDERS.map((provider) => getProviderConnections({ provider }))
  );
  return lists.flat();
}

function readEntries(body) {
  if (typeof body?.text === "string") {
    if (body.text.length > MAX_TEXT_LENGTH) return { error: "Input is too large" };
    return { entries: parseImportText(body.text) };
  }
  return { error: "text is required" };
}

/**
 * POST /api/providers/anthropic-bulk-import
 * Body: { action: "validate" | "import", text: string, force?: number[] }
 *   text  — one key per line, optional "key, name"
 *   force — row indexes (from a prior validate) to import even though validation failed
 * Response: { rows: [...], summary: {...} } — keys are only ever returned masked.
 */
export async function POST(request) {
  // JSON-only: a cross-site form post cannot set this content type without a
  // CORS preflight, which closes the CSRF hole when requireLogin is off.
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = body?.action;
  if (action !== "validate" && action !== "import") {
    return NextResponse.json({ error: "action must be \"validate\" or \"import\"" }, { status: 400 });
  }

  const { entries, error } = readEntries(body);
  if (error) return NextResponse.json({ error }, { status: 400 });
  if (entries.length === 0) return NextResponse.json({ error: "No keys found in input" }, { status: 400 });
  if (entries.length > MAX_IMPORT_LINES) {
    return NextResponse.json({ error: `Too many lines (max ${MAX_IMPORT_LINES})` }, { status: 400 });
  }

  const force = new Set(
    Array.isArray(body.force) ? body.force.filter((n) => Number.isInteger(n) && n >= 0) : []
  );

  try {
    const existing = await loadExisting();
    const planned = planAnthropicImport(entries, existing);

    // Validate every ready row (import reuses the preview's cached result).
    const ready = planned.filter((r) => r.status === "ready");
    const validations = await mapWithConcurrency(ready, VALIDATE_CONCURRENCY, async (row) => {
      if (action === "import") {
        const cached = getCached(row.key);
        if (cached) return cached;
      }
      return validateRow(row);
    });
    ready.forEach((row, i) => { row.validation = validations[i]; });

    if (action === "validate") {
      const rows = planned.map(toPublicRow);
      return NextResponse.json({ rows, summary: summarize(rows) });
    }

    // Import: serial, because createProviderConnection assigns MAX(priority)+1.
    for (const row of ready) {
      const forced = force.has(row.index);
      if (!row.validation.valid && !forced) {
        row.status = "skipped";
        row.error = row.validation.error || "Validation failed";
        continue;
      }
      try {
        const created = await createProviderConnection(buildConnectionData(row));
        row.status = "imported";
        row.forced = !row.validation.valid;
        row.id = created?.id;
      } catch (err) {
        row.status = "failed";
        row.error = err?.code === "PROVIDER_NAME_CONFLICT"
          ? `Name "${row.name}" is already used`
          : redactSecrets(err?.message || "Failed to save", [row.key]);
      }
    }

    const rows = planned.map(toPublicRow);
    return NextResponse.json({ rows, summary: summarize(rows) });
  } catch (err) {
    const secrets = entries.map((e) => e.key);
    console.log("[anthropic-bulk-import] failed:", redactSecrets(err?.message || String(err), secrets));
    return NextResponse.json({ error: "Bulk import failed" }, { status: 500 });
  }
}

function summarize(rows) {
  const s = { total: rows.length, ready: 0, valid: 0, invalid: 0, rejected: 0, duplicate: 0, imported: 0, skipped: 0, failed: 0 };
  for (const r of rows) {
    if (r.status in s) s[r.status]++;
    if (r.validation) r.validation.valid ? s.valid++ : s.invalid++;
  }
  return s;
}
