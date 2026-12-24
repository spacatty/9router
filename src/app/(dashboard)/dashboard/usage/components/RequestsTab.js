"use client";

import { useEffect, useMemo, useState } from "react";
import { CardSkeleton } from "@/shared/components/Loading";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import SegmentedControl from "@/shared/components/SegmentedControl";
import Pagination from "@/shared/components/Pagination";
import { cn } from "@/shared/utils/cn";
import { StatusTimeline, StatusLegend, ErrorBreakdown } from "./RequestsCharts";
import { fmtNum, fmtCompact, fmtMs, fmtDateTime, statusClass, STATUS_STYLE } from "./requestsFormat";
import {
  CountPill,
  EmptyState,
  FilterPillChip,
  FilterPillInput,
  FilterPillSelect,
  InspectorHeader,
  InspectorKV,
  InspectorPane,
  InspectorSection,
  SplitTableCard,
  SplitTableHeader,
  SplitTableRow,
  SplitTableScroll,
  StatusPill,
  TokenRatioBar,
} from "./UsageSplitTable";

const PERIODS = [
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "all", label: "All" },
];

const STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "2xx", label: "2xx" },
  { value: "errors", label: "Errors" },
  { value: "4xx", label: "4xx" },
  { value: "5xx", label: "5xx" },
];

const EMPTY_SUMMARY = {
  total: 0, ok: 0, e4: 0, e5: 0, aborted: 0, errors: 0, errRate: 0,
  prompt: 0, out: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
  cacheShare: 0, cost: 0, missing: 0,
};

const REQ_GRID = "grid-cols-[72px_minmax(0,1.5fr)_minmax(0,0.95fr)_84px_66px]";

function fmtShortTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function usageSourceLabel(r) {
  if (r.usageSource === "provider") return "Reported by provider";
  if (r.usageSource === "missing") return "Not reported — may still be billed";
  return r.attempts?.length ? "No response" : "No provider response";
}

function Kpi({ label, value, sub, tone }) {
  return (
    <Card className="flex min-w-0 flex-col gap-0.5 px-3.5 py-3" padding="none">
      <span className="text-xs font-medium text-text-muted">{label}</span>
      <span className={cn("w-full truncate text-lg font-semibold tabular-nums xl:text-xl", tone || "text-text-main")} title={String(value)}>
        {value}
      </span>
      {sub && <span className="truncate text-[11px] text-text-subtle">{sub}</span>}
    </Card>
  );
}

function RequestInspector({ r }) {
  if (!r) {
    return (
      <InspectorPane maxHeightClass="max-h-[460px]" className="items-center justify-center text-center text-text-muted">
        Select a request row to inspect timing, token breakdown, and upstream attempts.
      </InspectorPane>
    );
  }

  const sc = statusClass(r.status);
  const startDate = r.timestamp ? new Date(r.timestamp) : null;
  const endIso = startDate && !Number.isNaN(startDate.getTime())
    ? new Date(startDate.getTime() + (r.durationMs || 0)).toISOString()
    : null;

  return (
    <InspectorPane maxHeightClass="max-h-[460px]">
      <InspectorHeader
        title={r.model || "—"}
        subtitle={`${r.id} · ${r.method || "POST"} ${r.endpoint || "—"} · ${r.stream ? "stream" : "non-stream"}`}
        monoTitle
        right={
          <StatusPill tone={STATUS_STYLE[sc].badge}>
            {r.status}
          </StatusPill>
        }
      />

      <InspectorSection>
        <InspectorKV
          label="Timestamp"
          value={r.timestamp ? fmtDateTime(r.timestamp) : "—"}
          mono
          title={endIso ? `${fmtDateTime(r.timestamp)} → ${fmtDateTime(endIso)}` : undefined}
        />
        <InspectorKV
          label="Route"
          value={`${r.provider || "—"} · ${r.account || "—"}`}
          title={r.connectionId ? `${r.provider || "—"} · ${r.account || "—"} (${r.connectionId})` : undefined}
        />
        <InspectorKV
          label="API key"
          value={r.apiKey || "—"}
          title={r.apiKeyMasked ? `${r.apiKey} · ${r.apiKeyMasked}` : r.apiKey}
        />
        <InspectorKV
          label="Client"
          value={`${r.client?.app || "unknown"} · ${r.client?.ip || "unverified"}`}
          mono
        />
        <InspectorKV
          label="Latency"
          value={`TTFT ${fmtMs(r.ttft)} · Total ${fmtMs(r.durationMs)}`}
        />
        <InspectorKV
          label="Cost"
          value={r.usageSource === "missing" ? "Unknown (?)" : r.cost ? `$${r.cost.toFixed(4)}` : "—"}
          valueClassName={r.usageSource === "missing" ? "text-warning" : undefined}
        />
        <InspectorKV
          label="Upstream ID"
          value={r.upstreamRequestId || "—"}
          mono
        />
        <InspectorKV
          label="Tokens source"
          value={usageSourceLabel(r)}
          valueClassName={r.usageSource === "missing" ? "text-warning" : undefined}
        />
        {r.retryAfter ? <InspectorKV label="Retry-After" value={`${r.retryAfter}s`} /> : null}
        {r.requestedModel && r.requestedModel !== r.model ? (
          <InspectorKV label="Requested model" value={r.requestedModel} mono />
        ) : null}
      </InspectorSection>

      <TokenRatioBar
        prompt={r.tokens?.prompt || 0}
        cached={r.tokens?.cacheRead || 0}
        output={r.tokens?.out || 0}
        formatNum={fmtNum}
        rightText={
          r.usageSource === "missing"
            ? "Not reported"
            : r.tokens
              ? `${fmtNum(r.tokens.prompt)} in / ${fmtNum(r.tokens.out)} out`
              : "—"
        }
      />

      {r.tokens?.cacheWrite > 0 && (
        <InspectorSection className="py-2">
          <InspectorKV label="Cache write" value={fmtNum(r.tokens.cacheWrite)} />
        </InspectorSection>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-text-muted">
            Attempts ({r.attempts?.length || 0})
          </span>
          {r.errorKind && r.errorKind !== "local" && (
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-text-muted">
              {r.errorKind}
            </span>
          )}
        </div>
        {r.attempts?.length ? (
          <div className="flex flex-col gap-1.5">
            {r.attempts.map((a, i) => (
              <div
                key={i}
                className="flex flex-col gap-1 rounded-[10px] border border-border bg-surface px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <StatusPill tone={STATUS_STYLE[statusClass(a.status)].badge} dot={false} className="px-1.5 py-0 text-[10.5px]">
                      {a.status}
                    </StatusPill>
                    <span className="truncate font-medium text-text-main">
                      {a.provider || r.provider || "unknown"} · {a.account || "—"}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums text-text-muted">{fmtMs(a.ms)}</span>
                </div>
                {a.error && (
                  <span className="truncate font-mono text-[10.5px] text-text-subtle" title={a.error}>
                    {a.error}
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-[10px] border border-border bg-surface px-2.5 py-2 text-[11px] text-text-muted">
            {r.errorKind === "local" ? "Local error — failed before any provider attempt" : "No upstream attempt recorded"}
          </div>
        )}
      </div>

      {r.errorBody && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-text-muted">Error body</span>
          <pre className="max-h-36 overflow-auto rounded-[10px] border border-danger/20 bg-danger/5 p-2.5 font-mono text-[11px] text-danger">
            {r.errorBody}
          </pre>
        </div>
      )}
    </InspectorPane>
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
  const [showFilters, setShowFilters] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [pageSort, setPageSort] = useState({ field: null, dir: "desc" });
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

  const rows = useMemo(() => {
    const rawRows = data?.rows || [];
    if (!pageSort.field) return rawRows;
    const dir = pageSort.dir === "asc" ? 1 : -1;
    return [...rawRows].sort((a, b) => {
      if (pageSort.field === "duration") return ((a.durationMs || 0) - (b.durationMs || 0)) * dir;
      if (pageSort.field === "cost") return ((a.cost || 0) - (b.cost || 0)) * dir;
      return 0;
    });
  }, [data?.rows, pageSort]);

  if (!data && loading) return <CardSkeleton />;

  const summary = data?.summary || EMPTY_SUMMARY;
  const buckets = data?.timeline || [];
  const breakdown = data?.errorBreakdown || [];
  const options = data?.options || { keys: [], providers: [], accounts: [], models: [] };
  const pagination = data?.pagination || { page, pageSize, totalItems: 0, totalPages: 1 };

  const trayFilterCount = [key, provider, account, model].filter(Boolean).length
    + (noUsage ? 1 : 0) + (fallback ? 1 : 0);
  const totalActiveFilters = trayFilterCount + (statusFilter !== "all" ? 1 : 0) + (query.trim() ? 1 : 0);

  const selectedRow = rows.find((r) => r.id === selectedId) || rows[0] || null;

  const toggleSort = (field) => {
    setPageSort((prev) => {
      if (prev.field !== field) return { field, dir: "desc" };
      if (prev.dir === "desc") return { field, dir: "asc" };
      return { field: null, dir: "desc" };
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* Scope row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          options={PERIODS}
          value={period}
          onChange={(v) => reset(() => setPeriod(v))}
          size="sm"
          ariaLabel="Time range"
        />
        <div className="flex items-center gap-2 text-xs text-text-muted">
          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-border lg-inset px-2.5 text-xs text-text-muted transition-colors hover:text-text-main"
            title="Refresh now"
          >
            <span className={cn("material-symbols-outlined text-[14px]", loading && "animate-spin")}>refresh</span>
            Refresh
          </button>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-text-subtle">
            <span className="size-1.5 rounded-full bg-success" />
            Live · local time
          </span>
        </div>
      </div>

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

      {/* Liquid Glass Split-Inspector Table */}
      <SplitTableCard
        loadingDim={loading && Boolean(data)}
        inspectorOpen={inspectorOpen}
        toolbar={
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-main">
                Requests
                <CountPill>{fmtNum(pagination.totalItems || 0)}</CountPill>
              </span>
              <SegmentedControl
                options={STATUS_FILTERS}
                value={statusFilter}
                onChange={(v) => reset(() => setStatusFilter(v))}
                size="sm"
                ariaLabel="Status"
              />
              <FilterPillInput
                value={query}
                onChange={(v) => reset(() => setQuery(v))}
                placeholder="Search ID, key, model, client, IP…"
                className="w-full sm:w-[230px]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <FilterPillChip
                active={showFilters || trayFilterCount > 0}
                onClick={() => setShowFilters((s) => !s)}
                icon="tune"
              >
                Filters
                {trayFilterCount > 0 && (
                  <CountPill className="bg-primary/15 px-1.5 py-0 text-[10px] text-brand-700 dark:text-brand-300">
                    {trayFilterCount}
                  </CountPill>
                )}
              </FilterPillChip>
              {totalActiveFilters > 0 && (
                <FilterPillChip onClick={clearAll} icon="close">
                  Clear {totalActiveFilters}
                </FilterPillChip>
              )}
              <FilterPillChip
                active={inspectorOpen}
                onClick={() => setInspectorOpen((o) => !o)}
                icon="dock_to_right"
                title="Toggle detail inspector pane"
              >
                Inspector
              </FilterPillChip>
            </div>
          </>
        }
        filterTray={
          (showFilters || trayFilterCount > 0) && (
            <>
              <FilterPillSelect label="Key" value={key} options={options.keys} onChange={(v) => reset(() => setKey(v))} />
              <FilterPillSelect label="Provider" value={provider} options={options.providers} onChange={(v) => reset(() => setProvider(v))} />
              <FilterPillSelect label="Account" value={account} options={options.accounts} onChange={(v) => reset(() => setAccount(v))} />
              <FilterPillSelect label="Model" value={model} options={options.models} onChange={(v) => reset(() => setModel(v))} />
              <FilterPillChip active={fallback} onClick={() => reset(() => setFallback(!fallback))}>
                Had fallback
              </FilterPillChip>
              <FilterPillChip
                active={noUsage}
                onClick={() => reset(() => setNoUsage(!noUsage))}
                icon="warning"
                title="Streams that finished without a usage report"
              >
                No usage reported
              </FilterPillChip>
            </>
          )
        }
        list={
          <SplitTableScroll maxHeightClass="max-h-[460px]">
            <div className="min-w-[540px]">
              <SplitTableHeader className={REQ_GRID}>
                <span>Status</span>
                <span>Model &amp; route</span>
                <span>Key &amp; client</span>
                <button
                  type="button"
                  onClick={() => toggleSort("duration")}
                  className="inline-flex items-center justify-end gap-1 text-right transition-colors hover:text-text-main"
                >
                  Latency
                  {pageSort.field === "duration" && (
                    <span className="text-primary">{pageSort.dir === "asc" ? "↑" : "↓"}</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => toggleSort("cost")}
                  className="inline-flex items-center justify-end gap-1 text-right transition-colors hover:text-text-main"
                >
                  Cost
                  {pageSort.field === "cost" && (
                    <span className="text-primary">{pageSort.dir === "asc" ? "↑" : "↓"}</span>
                  )}
                </button>
              </SplitTableHeader>

              {rows.length === 0 ? (
                <EmptyState
                  loading={loading}
                  message={loading ? "Loading requests…" : "No requests match these filters."}
                />
              ) : (
                <div className="flex flex-col gap-0.5">
                  {rows.map((r) => {
                    const sc = statusClass(r.status);
                    const tries = r.attempts?.length || 0;
                    const isSelected = selectedRow?.id === r.id;
                    return (
                      <SplitTableRow
                        key={r.id}
                        selected={isSelected}
                        onClick={() => {
                          setSelectedId(r.id);
                          if (!inspectorOpen) setInspectorOpen(true);
                        }}
                        className={REQ_GRID}
                      >
                        <div className="flex items-center gap-1">
                          <StatusPill tone={STATUS_STYLE[sc].badge}>{r.status}</StatusPill>
                        </div>

                        <div className="flex min-w-0 flex-col">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-mono text-[12.5px] font-medium text-text-main" title={r.model || undefined}>
                              {r.model || "—"}
                            </span>
                            {r.usageSource === "missing" && (
                              <span className="material-symbols-outlined shrink-0 text-[13px] text-warning" title="No usage reported by provider">
                                warning
                              </span>
                            )}
                          </div>
                          <span className="truncate text-[11px] text-text-muted" title={r.connectionId || undefined}>
                            {r.provider || "—"} · {r.account || "—"}
                            {tries > 1 ? ` · ↻ ${tries}` : ""}
                          </span>
                        </div>

                        <div className="flex min-w-0 flex-col">
                          <span className="truncate font-medium text-text-main" title={r.apiKeyMasked ? `${r.apiKey} · ${r.apiKeyMasked}` : r.apiKey}>
                            {r.apiKey || "—"}
                          </span>
                          <span className="truncate text-[11px] text-text-muted" title={`${r.client?.app || "unknown"} · ${r.client?.ip || "unverified"}`}>
                            {r.client?.app || "unknown"}
                          </span>
                        </div>

                        <div className="flex min-w-0 flex-col items-end tabular-nums">
                          <span className="font-medium text-text-main">{fmtMs(r.durationMs)}</span>
                          <span className="font-mono text-[10.5px] text-text-muted" title={r.timestamp ? fmtDateTime(r.timestamp) : undefined}>
                            {fmtShortTime(r.timestamp)}
                          </span>
                        </div>

                        <div className={cn(
                          "text-right font-semibold tabular-nums",
                          r.usageSource === "missing" ? "text-warning" : "text-text-main"
                        )}>
                          {r.usageSource === "missing" ? "?" : r.cost ? `$${r.cost.toFixed(3)}` : "—"}
                        </div>
                      </SplitTableRow>
                    );
                  })}
                </div>
              )}
            </div>
          </SplitTableScroll>
        }
        inspector={<RequestInspector r={selectedRow} />}
        footer={
          <Pagination
            currentPage={pagination.page || page}
            pageSize={pagination.pageSize || pageSize}
            totalItems={pagination.totalItems || 0}
            onPageChange={setPage}
            onPageSizeChange={(s) => { setPageSize(s); setPage(1); }}
            className="px-4 py-2.5"
          />
        }
      />

      <p className="px-1 text-[11px] text-text-subtle">
        One row per routed request, including failures and retries. Metadata only — prompt/response bodies and API keys are never stored.
      </p>
    </div>
  );
}
