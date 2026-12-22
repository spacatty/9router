"use client";

import { useEffect, useState } from "react";
import { CardSkeleton } from "@/shared/components/Loading";
import Card from "@/shared/components/Card";
import Badge from "@/shared/components/Badge";
import Button from "@/shared/components/Button";
import SegmentedControl from "@/shared/components/SegmentedControl";
import Pagination from "@/shared/components/Pagination";
import { cn } from "@/shared/utils/cn";
import { StatusTimeline, StatusLegend, ErrorBreakdown } from "./RequestsCharts";
import { fmtNum, fmtCompact, fmtMs, fmtDateTime, statusClass, STATUS_STYLE } from "./requestsFormat";

const PERIODS = [
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "all", label: "All" },
];

const STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "errors", label: "Errors" },
  { value: "5xx", label: "5xx" },
  { value: "4xx", label: "4xx" },
  { value: "2xx", label: "2xx" },
];

const GRID = "172px 104px 150px 150px minmax(120px,1fr) 84px 44px 60px 60px 120px 110px 64px";

const EMPTY_SUMMARY = {
  total: 0, ok: 0, e4: 0, e5: 0, aborted: 0, errors: 0, errRate: 0,
  prompt: 0, out: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  cacheShare: 0, cost: 0, missing: 0,
};

function Chip({ active, children, onClick, title }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors",
        active
          ? "border-primary/30 bg-primary/10 text-primary font-semibold"
          : "border-border bg-surface-2/60 text-text-muted hover:text-text-main"
      )}
    >
      {children}
    </button>
  );
}

function normalizeOptions(options = []) {
  return options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
}

function FilterSelect({ label, value, options, onChange }) {
  const normalized = normalizeOptions(options);
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-7 max-w-[170px] cursor-pointer rounded-full border border-border bg-surface-2/60 px-3 text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/20"
      style={{ colorScheme: "auto" }}
    >
      <option value="">{label}: all</option>
      {normalized.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

function Kpi({ label, value, sub, tone }) {
  return (
    <Card className="flex min-w-0 flex-col items-center gap-0.5 px-3 py-3 text-center" padding="none">
      <span className="text-xs font-semibold uppercase text-text-muted">{label}</span>
      <span className={cn("w-full truncate text-lg font-bold tabular-nums xl:text-xl", tone || "text-text-main")} title={String(value)}>
        {value}
      </span>
      {sub && <span className="truncate text-[10px] text-text-muted">{sub}</span>}
    </Card>
  );
}

function TokenCell({ r }) {
  if (!r.tokens) return <span className="text-text-subtle">—</span>;
  return (
    <span className="tabular-nums">
      <span className="text-primary">{fmtNum(r.tokens.prompt)}</span>
      <span className="text-text-subtle"> / </span>
      <span className="text-success">{fmtNum(r.tokens.out)}</span>
    </span>
  );
}

function usageSourceLabel(r) {
  if (r.usageSource === "provider") return "Reported by provider";
  if (r.usageSource === "missing") return "Not reported — may still be billed";
  return r.attempts?.length ? "No response" : "No provider response";
}

function Detail({ r }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-text-main">
          <span className="font-mono">{r.id}</span>
          <span className="text-text-muted"> · {r.method || "POST"} {r.endpoint || "—"} · {r.stream ? "stream" : "non-stream"}</span>
        </span>
        <span className="font-mono text-text-muted tabular-nums">
          {fmtDateTime(r.timestamp)} → {fmtDateTime(new Date(new Date(r.timestamp).getTime() + (r.durationMs || 0)).toISOString())}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-muted">Attempts</span>
        {r.attempts?.length ? r.attempts.map((a, i) => (
          <span key={i} className="inline-flex min-w-0 items-center gap-2 rounded-[10px] border border-border bg-surface px-2.5 py-1">
            <Badge variant={STATUS_STYLE[statusClass(a.status)].badge} size="sm">{a.status}</Badge>
            <span className="truncate text-text-main">{(a.provider || r.provider || "unknown")} · {a.account || "—"}</span>
            <span className="tabular-nums text-text-muted">{fmtMs(a.ms)}</span>
            {a.error && <span className="max-w-[340px] truncate font-mono text-text-subtle" title={a.error}>{a.error}</span>}
          </span>
        )) : (
          <span className="rounded-[10px] border border-border bg-surface px-2.5 py-1 text-text-muted">
            {r.errorKind === "local" ? "Local error — failed before any provider attempt" : "No upstream attempt recorded"}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Card.Section className="p-2.5">
          <div className="text-text-muted">Upstream request id</div>
          <div className="truncate font-mono text-text-main" title={r.upstreamRequestId || undefined}>{r.upstreamRequestId || "—"}</div>
        </Card.Section>
        <Card.Section className="p-2.5">
          <div className="text-text-muted">Tokens source</div>
          <div className={cn("font-medium", r.usageSource === "missing" ? "text-warning" : "text-text-main")}>
            {usageSourceLabel(r)}
          </div>
        </Card.Section>
        <Card.Section className="p-2.5">
          <div className="text-text-muted">Cache read / write</div>
          <div className="tabular-nums text-text-main">{r.tokens ? `${fmtNum(r.tokens.cacheRead)} / ${fmtNum(r.tokens.cacheWrite)}` : "—"}</div>
        </Card.Section>
        <Card.Section className="p-2.5">
          <div className="text-text-muted">Retry-After</div>
          <div className="tabular-nums text-text-main">{r.retryAfter ? `${r.retryAfter}s` : "—"}</div>
        </Card.Section>
      </div>

      {r.requestedModel && r.requestedModel !== r.model && (
        <div className="text-text-muted">
          Requested as <span className="font-mono text-text-main">{r.requestedModel}</span>
          {r.errorKind && r.errorKind !== "local" && (
            <span className="ml-2 rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-semibold uppercase text-text-muted">{r.errorKind}</span>
          )}
        </div>
      )}

      {r.errorBody && (
        <pre className="max-h-40 overflow-auto rounded-[12px] border border-border bg-surface p-3 font-mono text-[11px] text-text-main">
          {r.errorBody}
        </pre>
      )}
    </div>
  );
}

function buildQuery({ period, statusFilter, key, provider, account, model, noUsage, fallback, query, page, pageSize }) {
  const params = new URLSearchParams();
  params.set("period", period);
  params.set("status", statusFilter);
  params.set("page", String(page));
  params.set("pageSize", String(pageSize));
  if (key) params.set("key", key);
  if (provider) params.set("provider", provider);
  if (account) params.set("account", account);
  if (model) params.set("model", model);
  if (noUsage) params.set("noUsage", "1");
  if (fallback) params.set("fallback", "1");
  if (query.trim()) params.set("q", query.trim());
  return params.toString();
}

export default function RequestsTab() {
  const [period, setPeriod] = useState("24h");
  const [statusFilter, setStatusFilter] = useState("all");
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState("");
  const [account, setAccount] = useState("");
  const [model, setModel] = useState("");
  const [noUsage, setNoUsage] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const reset = (fn) => { fn(); setPage(1); };
  const clearAll = () => {
    setStatusFilter("all"); setKey(""); setProvider(""); setAccount(""); setModel("");
    setNoUsage(false); setFallback(false); setQuery(""); setPage(1);
  };

  const queryString = buildQuery({
    period, statusFilter, key, provider, account, model, noUsage, fallback, query, page, pageSize,
  });

  useEffect(() => {
    let cancelled = false;
    let seq = 0;
    let activeController = null;

    const load = async (showLoading) => {
      const my = ++seq;
      try {
        if (showLoading && !cancelled) setLoading(true);
        activeController?.abort();
        activeController = new AbortController();
        const res = await fetch(`/api/usage/request-log?${queryString}`, {
          cache: "no-store",
          signal: activeController.signal,
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(json?.error || `Failed to fetch request log (HTTP ${res.status})`);
        if (cancelled || my !== seq) return;
        setData(json);
        setError(null);
        if (json?.pagination?.page && json.pagination.page !== page) setPage(json.pagination.page);
      } catch (err) {
        if (err?.name === "AbortError" || cancelled || my !== seq) return;
        setError(err?.message || "Failed to fetch request log");
      } finally {
        if (!cancelled && my === seq) setLoading(false);
      }
    };

    load(true);
    const interval = setInterval(() => load(false), 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      activeController?.abort();
    };
    // `page` is intentionally omitted from the debounce loop body except for the clamp sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryString, refreshTick]);

  if (!data && loading) return <CardSkeleton />;

  const rows = data?.rows || [];
  const summary = data?.summary || EMPTY_SUMMARY;
  const buckets = data?.timeline || [];
  const breakdown = data?.errorBreakdown || [];
  const options = data?.options || { keys: [], providers: [], accounts: [], models: [] };
  const pagination = data?.pagination || { page, pageSize, totalItems: 0, totalPages: 1 };
  const activeFilters = [key, provider, account, model].filter(Boolean).length
    + (noUsage ? 1 : 0) + (fallback ? 1 : 0) + (statusFilter !== "all" ? 1 : 0) + (query ? 1 : 0);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* Filter bar */}
      <Card className="flex flex-col gap-3" padding="sm">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl options={PERIODS} value={period} onChange={(v) => reset(() => setPeriod(v))} size="sm" ariaLabel="Time range" />
          <SegmentedControl options={STATUS_FILTERS} value={statusFilter} onChange={(v) => reset(() => setStatusFilter(v))} size="sm" ariaLabel="Status" />
          <FilterSelect label="Key" value={key} options={options.keys} onChange={(v) => reset(() => setKey(v))} />
          <FilterSelect label="Provider" value={provider} options={options.providers} onChange={(v) => reset(() => setProvider(v))} />
          <FilterSelect label="Account" value={account} options={options.accounts} onChange={(v) => reset(() => setAccount(v))} />
          <FilterSelect label="Model" value={model} options={options.models} onChange={(v) => reset(() => setModel(v))} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <span className="material-symbols-outlined pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-text-subtle">search</span>
            <input
              value={query}
              onChange={(e) => reset(() => setQuery(e.target.value))}
              placeholder="Search request id, key, provider, account, model, client…"
              className="h-8 w-full rounded-full border border-border bg-surface-2/60 pl-9 pr-3 text-xs text-text-main placeholder:text-text-subtle focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <Chip active={noUsage} onClick={() => reset(() => setNoUsage(!noUsage))} title="Streams that finished without a usage report">
            <span className="material-symbols-outlined text-[14px]">warning</span>
            No usage reported
          </Chip>
          <Chip active={fallback} onClick={() => reset(() => setFallback(!fallback))}>Had fallback</Chip>
          {activeFilters > 0 && (
            <Button variant="ghost" size="sm" icon="close" onClick={clearAll}>Clear {activeFilters}</Button>
          )}
          <span className="ml-auto flex items-center gap-2 text-[11px] text-text-subtle">
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-surface-2 hover:text-text-main"
              title="Refresh now"
            >
              <span className={cn("material-symbols-outlined text-[14px]", loading && "animate-spin")}>refresh</span>
              Refresh
            </button>
            <span><span className="material-symbols-outlined align-middle text-[12px] text-success">circle</span> Live · local time</span>
          </span>
        </div>
      </Card>

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger">
          <span>Could not load request log: {error}</span>
          <Button variant="ghost" size="xs" onClick={() => setRefreshTick((t) => t + 1)}>Retry</Button>
        </div>
      )}

      {/* KPIs */}
      <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Requests" value={fmtNum(summary.total)} sub={`${fmtNum(summary.ok)} ok`} />
        <Kpi label="Error rate" value={`${summary.errRate.toFixed(1)}%`} sub={`${fmtNum(summary.e5)} × 5xx · ${fmtNum(summary.e4)} × 4xx`} tone={summary.errRate > 5 ? "text-danger" : "text-text-main"} />
        <Kpi label="Input tokens" value={fmtCompact(summary.prompt)} sub={`${summary.cacheShare.toFixed(0)}% from cache`} tone="text-primary" />
        <Kpi label="Output tokens" value={fmtCompact(summary.out)} sub={`${fmtCompact(summary.reasoning)} reasoning`} tone="text-success" />
        <Kpi label="Est. cost" value={`$${summary.cost.toFixed(2)}`} sub="Estimated, not billing" tone="text-warning" />
        <Kpi label="No usage" value={fmtNum(summary.missing)} sub="Provider may have billed" tone={summary.missing ? "text-warning" : "text-text-main"} />
      </div>

      {/* Charts */}
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="flex min-w-0 flex-col gap-3 lg:col-span-2" padding="sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-text-main">Requests over time</h3>
            <StatusLegend />
          </div>
          {buckets.length ? <StatusTimeline buckets={buckets} /> : <div className="flex h-28 items-center justify-center text-sm text-text-muted">No requests match these filters.</div>}
        </Card>
        <Card className="flex min-w-0 flex-col gap-3" padding="sm">
          <h3 className="text-sm font-semibold text-text-main">Errors by account</h3>
          {breakdown.length ? <ErrorBreakdown rows={breakdown} /> : <div className="text-sm text-text-muted">No errors.</div>}
        </Card>
      </div>

      {/* Table */}
      <Card className={cn("flex min-w-0 flex-col overflow-hidden transition-opacity", loading && data && "opacity-70")} padding="none">
        <div className="overflow-x-auto">
          <div className="min-w-[1218px]">
            <div
              className="grid items-center gap-3 border-b border-border px-3 py-2.5 text-left font-semibold text-text-muted"
              style={{ gridTemplateColumns: GRID }}
            >
              <span>Time</span><span>Key</span><span>Client</span><span>Provider · account</span><span>Model</span><span>Status</span>
              <span className="text-right">Tries</span><span className="text-right">TTFT</span><span className="text-right">Total</span>
              <span className="text-right">In / Out</span><span className="text-right">Cache R / W</span><span className="text-right">Cost</span>
            </div>
            <div className="divide-y divide-border/50">
              {rows.map((r) => {
                const sc = statusClass(r.status);
                const open = expanded === r.id;
                const tries = r.attempts?.length || 0;
                return (
                  <div key={r.id} className="group">
                    <div>
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setExpanded(open ? null : r.id)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setExpanded(open ? null : r.id); } }}
                        className={cn(
                          "grid cursor-pointer items-center gap-3 px-3 py-2 transition-colors hover:bg-surface-2",
                          open && "bg-surface-2"
                        )}
                        style={{ gridTemplateColumns: GRID }}
                      >
                        <span className="font-mono tabular-nums text-text-main" title={new Date(r.timestamp).toUTCString()}>{fmtDateTime(r.timestamp)}</span>
                        <span className="truncate text-text-main" title={r.apiKeyMasked ? `${r.apiKey} · ${r.apiKeyMasked}` : r.apiKey}>{r.apiKey}</span>
                        <span className="truncate text-text-muted" title={`${r.client?.app || "unknown"} · ${r.client?.ip || "unverified"}`}>{r.client?.app || "unknown"} · {r.client?.ip || "unverified"}</span>
                        <span className="truncate text-text-main" title={r.connectionId || undefined}>{r.provider || "—"} · {r.account || "—"}</span>
                        <span className="truncate font-mono text-text-main" title={r.model || undefined}>{r.model || "—"}</span>
                        <span className="flex items-center gap-1.5">
                          <Badge variant={STATUS_STYLE[sc].badge} size="sm">{r.status}</Badge>
                          {r.usageSource === "missing" && (
                            <span className="material-symbols-outlined text-[14px] text-warning" title="No usage reported by provider">warning</span>
                          )}
                        </span>
                        <span className="text-right tabular-nums text-text-muted">{tries > 1 ? `↻ ${tries}` : String(tries || 1)}</span>
                        <span className="text-right tabular-nums text-text-muted">{fmtMs(r.ttft)}</span>
                        <span className="text-right tabular-nums text-text-main">{fmtMs(r.durationMs)}</span>
                        <span className="text-right"><TokenCell r={r} /></span>
                        <span className="text-right tabular-nums text-text-muted">{r.tokens ? `${fmtNum(r.tokens.cacheRead)} / ${fmtNum(r.tokens.cacheWrite)}` : "—"}</span>
                        <span className="text-right tabular-nums text-text-main">{r.usageSource === "missing" ? "?" : r.cost ? `$${r.cost.toFixed(3)}` : "—"}</span>
                      </div>
                      {open && <div className="border-t border-border-subtle bg-bg-alt/60"><Detail r={r} /></div>}
                    </div>
                  </div>
                );
              })}
              {!rows.length && (
                <div className="px-3 py-10 text-center text-sm text-text-muted">
                  {loading ? "Loading requests…" : "No requests match these filters."}
                </div>
              )}
            </div>
          </div>
        </div>
        <Pagination
          currentPage={pagination.page || page}
          pageSize={pagination.pageSize || pageSize}
          totalItems={pagination.totalItems || 0}
          onPageChange={setPage}
          onPageSizeChange={(s) => { setPageSize(s); setPage(1); }}
        />
      </Card>

      <p className="px-1 text-[11px] text-text-subtle">
        One row per routed request, including failures and retries. Metadata only — prompt/response bodies and API keys are never stored.
      </p>
    </div>
  );
}
