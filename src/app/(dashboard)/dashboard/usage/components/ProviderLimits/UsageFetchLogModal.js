"use client";

import { useCallback, useEffect, useState } from "react";
import Modal from "@/shared/components/Modal";
import Button from "@/shared/components/Button";

const PAGE_SIZE = 50;

function formatTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function statusTone(entry) {
  if (entry.error) return "text-red-500";
  if (typeof entry.status === "number") {
    if (entry.status >= 500) return "text-red-500";
    if (entry.status >= 400) return "text-amber-500";
    if (entry.status >= 200 && entry.status < 300) return "text-green-600 dark:text-green-500";
  }
  return "text-text-muted";
}

function statusLabel(entry) {
  if (entry.kind === "http") {
    if (entry.error) return "ERR";
    return entry.status ?? "-";
  }
  if (entry.kind === "outcome") return "result";
  return typeof entry.status === "number" ? `${entry.status}*` : "info";
}

function prettyBody(body) {
  if (!body) return "";
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function LogRow({ entry }) {
  const [open, setOpen] = useState(false);
  const hasDetail = Boolean(entry.responseBody || entry.url || entry.error || (entry.message && entry.message.length > 80));
  const summary = entry.kind === "http"
    ? entry.error || `${entry.method || "GET"} ${entry.url || ""}`
    : entry.message || "";

  return (
    <li className="border-b border-black/5 last:border-b-0 dark:border-white/5">
      <button
        type="button"
        onClick={() => hasDetail && setOpen((v) => !v)}
        className={`grid w-full grid-cols-[86px_minmax(0,110px)_52px_56px_minmax(0,1fr)_16px] items-center gap-2 px-2 py-1.5 text-left text-[11px] ${hasDetail ? "hover:bg-black/[0.03] dark:hover:bg-white/[0.03]" : "cursor-default"}`}
        aria-expanded={open}
      >
        <span className="tabular-nums text-text-muted">{formatTime(entry.timestamp)}</span>
        <span className="truncate font-medium text-text-main" title={entry.step || ""}>{entry.step || entry.kind}</span>
        <span className={`font-mono font-semibold tabular-nums ${statusTone(entry)}`}>{statusLabel(entry)}</span>
        <span className="tabular-nums text-text-muted">{typeof entry.durationMs === "number" ? `${entry.durationMs}ms` : ""}</span>
        <span className="truncate text-text-muted" title={summary}>{summary}</span>
        <span className="material-symbols-outlined text-[14px] text-text-muted">
          {hasDetail ? (open ? "expand_less" : "expand_more") : ""}
        </span>
      </button>
      {open && (
        <div className="space-y-1.5 px-2 pb-2 text-[11px]">
          {entry.url && (
            <div className="break-all font-mono text-text-muted">
              <span className="font-semibold text-text-main">{entry.method || "GET"}</span> {entry.url}
            </div>
          )}
          {entry.source && <div className="text-text-muted">Triggered by: {entry.source}</div>}
          {entry.error && <div className="break-words text-red-500">Error: {entry.error}</div>}
          {entry.message && <div className="break-words text-text-main">{entry.message}</div>}
          {entry.responseBody && (
            <div>
              <div className="mb-0.5 text-text-muted">
                Response body{entry.bodyTruncated ? " (first 4 KB)" : ""}
              </div>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-black/10 bg-black/[0.03] p-2 font-mono text-[10.5px] text-text-main dark:border-white/10 dark:bg-white/[0.04]">
                {prettyBody(entry.responseBody)}
              </pre>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Per-connection usage-fetch log viewer.
 * @param {{ connection: { id: string, provider: string } | null, label?: string, onClose: () => void }} props
 */
export default function UsageFetchLogModal({ connection, label, onClose }) {
  const [entries, setEntries] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [page, setPage] = useState(1);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState(null);
  const connectionId = connection?.id;

  const fetchPage = useCallback(async () => {
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (failuresOnly) qs.set("failuresOnly", "1");
    const res = await fetch(`/api/usage/${encodeURIComponent(connectionId)}/fetch-log?${qs}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }, [connectionId, page, failuresOnly]);

  const apply = useCallback((promise) => promise
    .then((data) => {
      setError(null);
      setEntries(Array.isArray(data.entries) ? data.entries : []);
      setPagination(data.pagination || { page: 1, totalPages: 1, total: 0 });
    })
    .catch((e) => setError(e.message || "Failed to load log"))
    .finally(() => setLoading(false)), []);

  const load = useCallback(() => {
    if (!connectionId) return Promise.resolve();
    setLoading(true);
    return apply(fetchPage());
  }, [apply, connectionId, fetchPage]);

  useEffect(() => {
    if (!connectionId) return;
    apply(fetchPage());
  }, [apply, connectionId, fetchPage]);

  const handleClear = async () => {
    if (!connectionId) return;
    setClearing(true);
    try {
      const res = await fetch(`/api/usage/${encodeURIComponent(connectionId)}/fetch-log`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setPage(1);
      await load();
    } catch (e) {
      setError(e.message || "Failed to clear log");
    } finally {
      setClearing(false);
    }
  };

  return (
    <Modal
      isOpen={Boolean(connection)}
      onClose={onClose}
      title="Usage fetch log"
      size="full"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={handleClear} loading={clearing} disabled={loading || entries.length === 0}>
            Clear log
          </Button>
          <Button variant="secondary" size="sm" onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 truncate text-xs text-text-muted">
            {label ? `${label} · ` : ""}{connection?.provider} · {pagination.total} entries (newest first, last 200 kept)
          </p>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-text-muted">
              <input
                type="checkbox"
                checked={failuresOnly}
                onChange={(e) => { setPage(1); setFailuresOnly(e.target.checked); }}
              />
              Failures only
            </label>
            <Button variant="ghost" size="xs" onClick={load} loading={loading} icon="refresh" aria-label="Reload log">
              Reload
            </Button>
          </div>
        </div>

        {error && <p className="text-xs text-red-500">{error}</p>}

        <div className="rounded-xl border border-black/10 dark:border-white/10">
          <div className="grid grid-cols-[86px_minmax(0,110px)_52px_56px_minmax(0,1fr)_16px] gap-2 border-b border-black/10 bg-black/[0.02] px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted dark:border-white/10 dark:bg-white/[0.03]">
            <span>Time</span>
            <span>Step</span>
            <span>Status</span>
            <span>Took</span>
            <span>Detail</span>
            <span />
          </div>
          {entries.length === 0 && !loading ? (
            <p className="px-2 py-6 text-center text-xs text-text-muted">
              No usage fetches recorded for this connection yet. Refresh its quota to record one.
            </p>
          ) : (
            <ul>
              {entries.map((entry) => <LogRow key={entry.id} entry={entry} />)}
            </ul>
          )}
        </div>

        <p className="text-[10px] text-text-muted">
          Tokens, keys, cookies and auth headers are never stored; request headers are not logged and
          token-like values in URLs and bodies are replaced with [REDACTED]. A status ending in * is from a
          step that made no request (e.g. a 429 cooldown).
        </p>

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-end gap-2 text-xs text-text-muted">
            <Button variant="ghost" size="xs" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading}>
              Prev
            </Button>
            <span className="tabular-nums">{pagination.page} / {pagination.totalPages}</span>
            <Button variant="ghost" size="xs" onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))} disabled={page >= pagination.totalPages || loading}>
              Next
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
