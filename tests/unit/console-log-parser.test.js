import { describe, expect, it } from "vitest";
import {
  buildDownloadContent,
  compileQueryMatcher,
  extractJsonPayload,
  filterParsedLogs,
  parseLogEntry,
} from "@/app/(dashboard)/dashboard/console-log/logParser.js";

describe("console log parser & fast filter", () => {
  it("parses timestamp, context, model hint, status, and duration", () => {
    const routing = parseLogEntry({
      id: 1,
      ts: 1700000000000,
      level: "log",
      line: "[14:22:01] ℹ️  [ROUTING] claude-sonnet → anthropic/claude-sonnet-4-5",
    });
    expect(routing.time).toBe("14:22:01");
    expect(routing.context).toBe("ROUTING");
    expect(routing.modelHint).toBe("anthropic/claude-sonnet-4-5");
    expect(routing.isModelCall).toBe(true);
    expect(routing.normLevel).toBe("info");

    const resp = parseLogEntry({
      id: 2,
      level: "log",
      line: "[14:22:03] 📤 200 (1420ms)",
    });
    expect(resp.statusHint).toBe(200);
    expect(resp.durationHint).toBe(1420);
    expect(resp.isModelCall).toBe(true);

    const sessionLine = parseLogEntry({
      id: 3,
      level: "warn",
      line: "[14:22:05] 🟢 ⚠️  [FALLBACK] ⇄ ACC:primary UNAVAILABLE (429) → NEXT ACCOUNT",
    });
    expect(sessionLine.sessionDot).toBe("🟢");
    expect(sessionLine.context).toBe("FALLBACK");
    expect(sessionLine.statusHint).toBe(429);
    expect(sessionLine.normLevel).toBe("warn");
    expect(sessionLine.isModelCall).toBe(true);
  });

  it("extracts embedded JSON payloads lazily", () => {
    const payload = extractJsonPayload('[14:22:01] ⚠️  [CHAT] Invalid model format {"model":"gpt-99","retries":2}');
    expect(payload).toEqual({ model: "gpt-99", retries: 2 });
    expect(extractJsonPayload("plain text line")).toBeNull();
  });

  it("filters by focus, levels, context, session, substring, and regex", () => {
    const entries = [
      parseLogEntry({ id: 1, level: "log", line: "[10:00:00] 🟢 [CHAT] model=gpt-4o ok" }),
      parseLogEntry({ id: 2, level: "warn", line: "[10:00:01] 🔵 [AUTH] token refresh slow" }),
      parseLogEntry({ id: 3, level: "error", line: "[10:00:02] 🟢 [FALLBACK] status 502 bad gateway" }),
      parseLogEntry({ id: 4, level: "debug", line: "[10:00:03] [SYSTEM] heartbeat" }),
    ];

    expect(filterParsedLogs(entries, { focus: "model" }).map((e) => e.id)).toEqual([1, 2, 3]);
    expect(filterParsedLogs(entries, { focus: "issues" }).map((e) => e.id)).toEqual([2, 3]);
    expect(filterParsedLogs(entries, { levels: new Set(["error"]) }).map((e) => e.id)).toEqual([3]);
    expect(filterParsedLogs(entries, { context: "AUTH" }).map((e) => e.id)).toEqual([2]);
    expect(filterParsedLogs(entries, { sessionDot: "🟢" }).map((e) => e.id)).toEqual([1, 3]);

    const sub = compileQueryMatcher("GPT-4O", { useRegex: false, caseSensitive: false });
    expect(sub.error).toBeNull();
    expect(filterParsedLogs(entries, { matcher: sub.matcher }).map((e) => e.id)).toEqual([1]);

    const rx = compileQueryMatcher("50[0-9]", { useRegex: true, caseSensitive: false });
    expect(rx.error).toBeNull();
    expect(filterParsedLogs(entries, { matcher: rx.matcher }).map((e) => e.id)).toEqual([3]);

    const badRx = compileQueryMatcher("[unclosed", { useRegex: true });
    expect(badRx.error).toBeTruthy();
    expect(filterParsedLogs(entries, { matcher: badRx.matcher })).toEqual([]);
  });

  it("formats .log and .jsonl downloads cleanly", () => {
    const entries = [
      parseLogEntry({ id: 10, ts: 1700000000000, level: "log", line: "[10:00:00] [CHAT] hello" }),
      parseLogEntry({ id: 11, ts: 1700000001000, level: "error", line: "[10:00:01] [CHAT] boom 500 (85ms)" }),
    ];

    const txt = buildDownloadContent(entries, "log");
    expect(txt.split("\n")).toEqual([
      "[10:00:00] [CHAT] hello",
      "[10:00:01] [CHAT] boom 500 (85ms)",
    ]);

    const jsonl = buildDownloadContent(entries, "jsonl").split("\n").map((l) => JSON.parse(l));
    expect(jsonl[1]).toMatchObject({
      id: 11,
      level: "error",
      context: "CHAT",
      status: 500,
      durationMs: 85,
    });
  });
});
