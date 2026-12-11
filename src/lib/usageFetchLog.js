// App-side wiring for the provider usage-fetch log.
//
// open-sse records entries but never imports the app; this module hands it a
// sink that writes to SQLite (src/lib/db/repos/usageFetchLogRepo.js) and gives
// callers one helper to run a usage fetch inside a log context.
import {
  setUsageFetchLogSink,
  runWithUsageLog,
  connectionSecrets,
  recordUsageOutcome,
  logUsageEvent,
  getLastUsageFailure,
} from "open-sse/services/usage/usageLog.js";

const INSTALLED_KEY = "__9rUsageFetchLogSinkInstalled";

/** Install the SQLite sink once per process. Safe to call repeatedly. */
export function installUsageFetchLogSink() {
  if (globalThis[INSTALLED_KEY]) return;
  globalThis[INSTALLED_KEY] = true;
  setUsageFetchLogSink({
    async record(entry) {
      try {
        const { insertUsageFetchLog } = await import("@/lib/db/repos/usageFetchLogRepo.js");
        await insertUsageFetchLog(entry);
      } catch (e) {
        // Fail-open: a broken log must never surface in a usage fetch.
        if (process.env.NODE_ENV !== "production") console.warn(`[UsageFetchLog] write failed: ${e?.message}`);
      }
    },
  });
}

/**
 * Run fn inside a usage-log context for this connection and record the
 * outcome it returns. Thrown errors are recorded and re-thrown.
 * @param {object} connection - provider connection (id, provider, tokens)
 * @param {string} source - who triggered the fetch (dashboard, auto-ping, ...)
 * @param {() => Promise<any>} fn
 * @param {{ pick?: (result: any) => { result: any, status?: number } }} [opts]
 *   pick: map fn's return value to what the user saw (default: the value itself)
 */
export function withUsageFetchLog(connection, source, fn, opts = {}) {
  // The sink is installed at server start (src/instrumentation.js). Without it
  // the context still collects entries in memory (lastFetchFailure) but
  // nothing is persisted, e.g. in unit tests.
  return runWithUsageLog(
    {
      connectionId: connection?.id || null,
      provider: connection?.provider || null,
      source,
      secrets: connectionSecrets(connection),
    },
    async () => {
      try {
        const result = await fn();
        let seen = { result };
        try { if (typeof opts.pick === "function") seen = opts.pick(result) || seen; } catch {}
        recordUsageOutcome(seen.result, typeof seen.status === "number" ? { status: seen.status } : {});
        return result;
      } catch (error) {
        recordUsageOutcome({ error: error?.message || String(error) }, { step: "error" });
        throw error;
      }
    }
  );
}

export { logUsageEvent, getLastUsageFailure, recordUsageOutcome, connectionSecrets };
