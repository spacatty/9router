"use client";

import { useState, useEffect, useMemo } from "react";
import Pagination from "@/shared/components/Pagination";
import SegmentedControl from "@/shared/components/SegmentedControl";
import { cn } from "@/shared/utils/cn";
import { fmt, fmtTime } from "./UsageTable";
import { fmtCompact } from "./requestsFormat";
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
  ShareBar,
  SplitTableCard,
  SplitTableHeader,
  SplitTableRow,
  SplitTableScroll,
  StatusPill,
  TokenRatioBar,
} from "./UsageSplitTable";

const PERIODS = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "all", label: "All" },
];

const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;
const KEYS_GRID = "grid-cols-[minmax(0,1.45fr)_136px_86px_92px]";
const LATEST_GRID = "grid-cols-[minmax(0,1.15fr)_minmax(0,1.05fr)_minmax(0,1.25fr)_94px_66px]";

function fmtShortTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function ClientLabelText({ app, userAgent, os, arch }) {
  const primary = app || (userAgent ? userAgent.split(" ")[0] : null);
  const platform = [os, arch].filter(Boolean).join("/");
  if (!primary && !platform) return "unknown";
  if (primary && platform) return `${primary} · ${platform}`;
  return primary || platform;
}

function KeyInspectorPane({ keyRow, period, activeKeyFilter, onFilterRequests, onToggleKeyFilter }) {
  const keyRef = keyRow?.keyRef || null;
  const url = keyRef ? `/api/usage/api-keys/clients?${new URLSearchParams({ keyRef, period })}` : null;
  const [result, setResult] = useState({ url: null, data: null });

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => {
        if (!cancelled) setResult({ url, data: d });
      });
    return () => { cancelled = true; };
  }, [url]);

  if (!keyRow) {
    return (
      <InspectorPane maxHeightClass="max-h-[380px]" className="items-center justify-center text-center text-text-muted">
        Select an API key to inspect its clients, observed IPs, and recent activity.
      </InspectorPane>
    );
  }

  const loading = result.url !== url;
  const data = result.url === url ? result.data : null;
  const clients = data?.clients || [];
  const ips = data?.ips || [];
  const isFilteredToKey = activeKeyFilter === keyRow.keyRef;

  return (
    <InspectorPane maxHeightClass="max-h-[380px]">
      <InspectorHeader
        title={keyRow.keyName}
        subtitle={`${keyRow.apiKeyMasked || "—"} · ${fmtCompact(keyRow.totalTokens)} tokens`}
        right={
          <span className="text-[13px] font-semibold tabular-nums text-text-main">
            {fmtCost(keyRow.cost)}
          </span>
        }
      />

      <InspectorSection>
        <InspectorKV label="Requests" value={fmt(keyRow.requests)} />
        <InspectorKV label="Distinct IPs / Clients" value={`${fmt(keyRow.distinctIps)} / ${fmt(keyRow.distinctClients)}`} />
        <InspectorKV label="Last used" value={fmtTime(keyRow.lastUsed)} title={keyRow.lastUsed || undefined} />
      </InspectorSection>

      {/* Clients list */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-text-muted">
            Clients ({loading ? "…" : clients.length})
          </span>
          <span className="text-[10.5px] text-text-subtle">Click to filter requests</span>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 rounded-[12px] lg-inset px-3 py-4 text-xs text-text-muted">
            <span className="material-symbols-outlined animate-spin text-[15px]">progress_activity</span>
            Loading clients…
          </div>
        ) : clients.length === 0 ? (
          <div className="rounded-[12px] lg-inset px-3 py-3 text-xs text-text-muted">
            No clients in this period
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {clients.map((c) => (
              <button
                key={c.clientHash || "legacy"}
                type="button"
                onClick={() => c.clientHash && onFilterRequests({ keyRef: keyRow.keyRef, clientHash: c.clientHash, ip: null })}
                disabled={!c.clientHash}
                className={cn(
                  "flex flex-col gap-1 rounded-[12px] border border-border bg-surface px-2.5 py-2 text-left transition-colors",
                  c.clientHash ? "hover:border-primary/45" : "cursor-default opacity-80",
                  c.isNew && "border-amber-500/35 bg-amber-500/[0.04]"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {c.clientHash ? (
                      <span className="font-mono text-[11.5px] font-medium text-brand-700 dark:text-brand-300">
                        {c.clientHash.slice(0, 10)}
                      </span>
                    ) : (
                      <span className="text-[11px] text-text-muted">before capture</span>
                    )}
                    {c.isNew && (
                      <StatusPill tone="warning" dot={false} className="px-1.5 py-0 text-[9.5px]">
                        NEW
                      </StatusPill>
                    )}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-text-main">
                    {fmt(c.requests)} req
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-text-muted">
                  <span className="truncate" title={c.userAgent || ""}>
                    <ClientLabelText {...c} />
                  </span>
                  <span className="shrink-0 font-mono">
                    {c.ip || "—"}
                    {c.distinctIps > 1 ? ` +${c.distinctIps - 1}` : ""}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-text-subtle">
                  <span className="truncate font-mono">
                    {c.deviceId ? `dev ${c.deviceId.slice(0, 8)}` : ""}
                    {c.sessionId ? `${c.deviceId ? " · " : ""}ses ${c.sessionId.slice(0, 8)}` : ""}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {fmtTime(c.firstSeen)} → {fmtTime(c.lastSeen)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Observed IPs */}
      {ips.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium text-text-muted">Observed IPs ({ips.length})</span>
          <div className="flex flex-wrap gap-1.5">
            {ips.map((ip) => (
              <button
                key={ip.ip}
                type="button"
                onClick={() => onFilterRequests({ keyRef: keyRow.keyRef, ip: ip.ip, clientHash: null })}
                title={`first ${ip.firstSeen} · last ${ip.lastSeen} · ${ip.clients} client(s)`}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                  ip.isNew
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "border-border bg-surface text-text-main hover:border-primary/45"
                )}
              >
                <span className="font-mono">{ip.ip}</span>
                <span className="tabular-nums text-text-muted">{fmt(ip.requests)}</span>
                {ip.isNew && <span className="text-[10px] font-semibold">NEW</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {data && !data.newFlags?.enabled && (
        <p className="text-[10.5px] leading-relaxed text-text-subtle">
          {data.newFlags?.baselineReady
            ? "NEW flags are off for this key: it is younger than the NEW window."
            : "NEW flags activate once client capture runs longer than the NEW window."}
        </p>
      )}

      <button
        type="button"
        onClick={() => onToggleKeyFilter(keyRow.keyRef)}
        className={cn(
          "w-full rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
          isFilteredToKey
            ? "border-primary bg-primary text-white hover:bg-primary-hover"
            : "border-primary/35 bg-primary/10 text-brand-700 hover:bg-primary hover:text-white dark:text-brand-300"
        )}
      >
        {isFilteredToKey ? `Showing ${keyRow.keyName} requests · Show all` : `Filter requests by ${keyRow.keyName} ↓`}
      </button>
    </InspectorPane>
  );
}

function KeysSplitCard({ data, period, selectedRef, activeKeyFilter, onInspect, onFilterRequests, onToggleKeyFilter }) {
  const [search, setSearch] = useState("");
  const [newOnly, setNewOnly] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);

  const keys = useMemo(() => data?.keys || [], [data]);
  const totalRequests = keys.reduce((s, k) => s + k.requests, 0) || 1;
  const totalCost = keys.reduce((s, k) => s + (k.cost || 0), 0);
  const newCount = keys.filter((k) => k.newClients > 0 || k.newIps > 0).length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return keys.filter((k) => {
      if (newOnly && !(k.newClients > 0 || k.newIps > 0)) return false;
      if (q && !`${k.keyName || ""} ${k.apiKeyMasked || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [keys, search, newOnly]);

  const inspectedKey = filtered.find((k) => k.keyRef === selectedRef) || filtered[0] || null;

  return (
    <SplitTableCard
      inspectorOpen={inspectorOpen}
      toolbar={
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-main">
              Usage by API key
              <CountPill>{filtered.length}</CountPill>
            </span>
            <FilterPillInput
              value={search}
              onChange={setSearch}
              placeholder="Filter key name or prefix…"
              className="w-full sm:w-[210px]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterPillChip
              active={newOnly}
              onClick={() => setNewOnly((v) => !v)}
              disabled={newCount === 0 && !newOnly}
              title={`NEW = client/IP first seen in the last ${data?.newWindowHours || 48}h on an older key`}
            >
              New client/IP ({newCount})
            </FilterPillChip>
            <FilterPillChip
              active={inspectorOpen}
              onClick={() => setInspectorOpen((o) => !o)}
              icon="dock_to_right"
            >
              Inspector
            </FilterPillChip>
          </div>
        </>
      }
      list={
        <SplitTableScroll maxHeightClass="max-h-[380px]">
          <div className="min-w-[480px]">
            <SplitTableHeader className={KEYS_GRID}>
              <span>API key</span>
              <span>Requests · share</span>
              <span className="text-right">Cost · tok</span>
              <span className="text-right">Last used</span>
            </SplitTableHeader>

            {filtered.length === 0 ? (
              <EmptyState message={keys.length === 0 ? "No API key usage recorded yet." : "No keys match this filter."} />
            ) : (
              <div className="flex flex-col gap-0.5">
                {filtered.map((k) => {
                  const pct = Math.round((k.requests / totalRequests) * 100);
                  const isSelected = inspectedKey?.keyRef === k.keyRef;
                  const hasNew = k.newClients > 0 || k.newIps > 0;
                  return (
                    <SplitTableRow
                      key={k.keyRef}
                      selected={isSelected}
                      onClick={() => {
                        onInspect(k.keyRef);
                        if (!inspectorOpen) setInspectorOpen(true);
                      }}
                      className={KEYS_GRID}
                    >
                      <div className="flex min-w-0 flex-col">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-text-main">{k.keyName}</span>
                          {k.keyActive === false && (
                            <StatusPill tone="neutral" dot={false} className="px-1.5 py-0 text-[10px]">
                              inactive
                            </StatusPill>
                          )}
                          {hasNew && (
                            <StatusPill
                              tone="warning"
                              dot={false}
                              className="px-1.5 py-0 text-[10px]"
                              title={`${k.newClients} new client(s), ${k.newIps} new IP(s)`}
                            >
                              NEW
                            </StatusPill>
                          )}
                        </div>
                        {k.apiKeyMasked && (
                          <span className="truncate font-mono text-[11px] text-text-muted">{k.apiKeyMasked}</span>
                        )}
                      </div>

                      <div className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 tabular-nums">
                          <span className="font-medium text-text-main">{fmt(k.requests)}</span>
                          <span className="text-[11px] text-text-muted">{pct}%</span>
                        </div>
                        <ShareBar pct={pct} />
                      </div>

                      <div className="flex flex-col items-end tabular-nums">
                        <span className="font-semibold text-text-main">{fmtCost(k.cost)}</span>
                        <span className="text-[11px] text-text-muted">{fmtCompact(k.totalTokens)}</span>
                      </div>

                      <div className="flex flex-col items-end tabular-nums">
                        <span className="whitespace-nowrap text-text-main" title={k.lastUsed || ""}>
                          {fmtTime(k.lastUsed)}
                        </span>
                        <span className="text-[11px] text-text-muted">
                          {fmt(k.distinctIps)} IP · {fmt(k.distinctClients)} cli
                        </span>
                      </div>
                    </SplitTableRow>
                  );
                })}
              </div>
            )}
          </div>
        </SplitTableScroll>
      }
      inspector={
        <KeyInspectorPane
          keyRow={inspectedKey}
          period={period}
          activeKeyFilter={activeKeyFilter}
          onFilterRequests={onFilterRequests}
          onToggleKeyFilter={onToggleKeyFilter}
        />
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[11px] text-text-muted">
          <span>
            IP is resolved by the server; App / OS / UA are client-reported. NEW = first seen in last {data?.newWindowHours || 48}h.
          </span>
          <span className="font-medium tabular-nums text-text-main">
            {keys.length} keys · {fmt(keys.reduce((s, k) => s + k.requests, 0))} req · {fmtCost(totalCost)}
          </span>
        </div>
      }
    />
  );
}

function LatestRequestInspector({ row, onFilter }) {
  if (!row) {
    return (
      <InspectorPane maxHeightClass="max-h-[400px]" className="items-center justify-center text-center text-text-muted">
        Select a request row to inspect client attribution, IP provenance, and token counts.
      </InspectorPane>
    );
  }

  return (
    <InspectorPane maxHeightClass="max-h-[400px]">
      <InspectorHeader
        title={row.model || "—"}
        subtitle={`${row.provider || "—"}${row.endpoint ? ` · ${row.endpoint}` : ""}`}
        monoTitle
        right={
          row.isNewClient ? (
            <StatusPill tone="warning" dot={false}>NEW client</StatusPill>
          ) : (
            <span className="text-[13px] font-semibold tabular-nums text-text-main">{fmtCost(row.cost)}</span>
          )
        }
      />

      <InspectorSection>
        <InspectorKV label="Timestamp" value={row.timestamp ? new Date(row.timestamp).toLocaleString() : "—"} />
        <InspectorKV
          label="API key"
          value={row.keyName || "—"}
          title={row.apiKeyMasked ? `${row.keyName} (${row.apiKeyMasked})` : row.keyName}
        />
        {row.apiKeyMasked && <InspectorKV label="Key prefix" value={row.apiKeyMasked} mono />}
        <InspectorKV
          label="Client IP"
          value={row.ip || "—"}
          mono
          title={row.forwarded ? `forwarded: ${JSON.stringify(row.forwarded)}` : undefined}
        />
        {row.ipSource && <InspectorKV label="IP source" value={row.ipSource} mono />}
        <InspectorKV label="Client hash" value={row.clientHash ? row.clientHash.slice(0, 16) : "—"} mono />
        <InspectorKV
          label="App / platform"
          value={<ClientLabelText {...row} />}
          title={row.userAgent || undefined}
        />
        {row.userAgent && <InspectorKV label="User-Agent" value={row.userAgent} mono />}
        <InspectorKV label="Cost" value={fmtCost(row.cost)} />
      </InspectorSection>

      <TokenRatioBar
        prompt={row.promptTokens || 0}
        cached={0}
        output={row.completionTokens || 0}
        formatNum={fmt}
      />

      <div className="flex flex-wrap gap-1.5">
        {row.keyRef && (
          <FilterPillChip onClick={() => onFilter({ keyRef: row.keyRef })} className="h-7 px-2.5 text-[11px]">
            Filter by key
          </FilterPillChip>
        )}
        {row.ip && (
          <FilterPillChip onClick={() => onFilter({ ip: row.ip })} className="h-7 px-2.5 text-[11px]">
            Filter by IP
          </FilterPillChip>
        )}
        {row.clientHash && (
          <FilterPillChip onClick={() => onFilter({ clientHash: row.clientHash })} className="h-7 px-2.5 text-[11px]">
            Filter by client
          </FilterPillChip>
        )}
      </div>
    </InspectorPane>
  );
}

function LatestRequestsCard({ keys, filters, setFilters, period }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [draft, setDraft] = useState({ ip: filters.ip || "", clientHash: filters.clientHash || "" });
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedId, setSelectedId] = useState(null);

  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), period });
  if (filters.keyRef) params.set("keyRef", filters.keyRef);
  if (filters.ip) params.set("ip", filters.ip);
  if (filters.clientHash) params.set("clientHash", filters.clientHash);
  const url = `/api/usage/requests?${params}`;

  const [result, setResult] = useState({ url: null, rows: [], totalItems: 0 });
  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => {
        if (!cancelled) setResult({ url, rows: d?.requests || [], totalItems: d?.pagination?.totalItems || 0 });
      });
    return () => { cancelled = true; };
  }, [url]);

  const loading = result.url !== url;
  const rows = result.rows;
  const pagination = { page, pageSize, totalItems: result.totalItems };

  const applyDraft = (nextDraft = draft) => {
    setFilters({
      ...filters,
      ip: nextDraft.ip.trim() || null,
      clientHash: nextDraft.clientHash.trim().toLowerCase() || null,
    });
  };

  const activeCount = [filters.keyRef, filters.ip, filters.clientHash].filter(Boolean).length;
  const selectedRow = rows.find((r) => r.id === selectedId) || rows[0] || null;
  const keyOptions = keys.map((k) => ({
    value: k.keyRef,
    label: k.apiKeyMasked ? `${k.keyName} (${k.apiKeyMasked})` : k.keyName,
  }));

  return (
    <SplitTableCard
      loadingDim={loading && rows.length > 0}
      inspectorOpen={inspectorOpen}
      toolbar={
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-main">
              Latest requests
              <CountPill>{fmt(pagination.totalItems)}</CountPill>
            </span>
            <FilterPillSelect
              id="ak-key-filter"
              label="API key"
              allLabel="All keys"
              value={filters.keyRef || ""}
              options={keyOptions}
              onChange={(v) => setFilters({ ...filters, keyRef: v || null })}
            />
            <FilterPillInput
              id="ak-ip-filter"
              value={draft.ip}
              onChange={(v) => {
                const next = { ...draft, ip: v };
                setDraft(next);
                if (!v) applyDraft(next);
              }}
              onKeyDown={(e) => e.key === "Enter" && applyDraft()}
              onBlur={() => applyDraft()}
              placeholder="Client IP…"
              className="w-[150px]"
            />
            <FilterPillInput
              id="ak-hash-filter"
              value={draft.clientHash}
              onChange={(v) => {
                const next = { ...draft, clientHash: v };
                setDraft(next);
                if (!v) applyDraft(next);
              }}
              onKeyDown={(e) => e.key === "Enter" && applyDraft()}
              onBlur={() => applyDraft()}
              placeholder="Client hash…"
              className="w-[155px]"
              inputClassName="font-mono"
            />
          </div>

          <div className="flex items-center gap-2">
            {activeCount > 0 && (
              <FilterPillChip
                onClick={() => setFilters({ keyRef: null, ip: null, clientHash: null })}
                icon="close"
              >
                Clear {activeCount}
              </FilterPillChip>
            )}
            <FilterPillChip
              active={inspectorOpen}
              onClick={() => setInspectorOpen((o) => !o)}
              icon="dock_to_right"
            >
              Inspector
            </FilterPillChip>
          </div>
        </>
      }
      list={
        <SplitTableScroll maxHeightClass="max-h-[400px]">
          <div className="min-w-[540px]">
            <SplitTableHeader className={LATEST_GRID}>
              <span>API key · time</span>
              <span>Client · IP</span>
              <span>Model · app</span>
              <span className="text-right">In / Out</span>
              <span className="text-right">Cost</span>
            </SplitTableHeader>

            {loading && rows.length === 0 ? (
              <EmptyState loading message="Loading requests…" />
            ) : rows.length === 0 ? (
              <EmptyState message="No requests match these filters." />
            ) : (
              <div className="flex flex-col gap-0.5">
                {rows.map((r) => (
                  <SplitTableRow
                    key={r.id}
                    selected={selectedRow?.id === r.id}
                    onClick={() => {
                      setSelectedId(r.id);
                      if (!inspectorOpen) setInspectorOpen(true);
                    }}
                    className={cn(LATEST_GRID, r.isNewClient && "bg-amber-500/[0.04]")}
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate font-medium text-text-main" title={r.apiKeyMasked ? `${r.keyName} · ${r.apiKeyMasked}` : r.keyName}>
                        {r.keyName || "—"}
                      </span>
                      <span className="truncate font-mono text-[10.5px] tabular-nums text-text-muted" title={r.timestamp ? new Date(r.timestamp).toLocaleString() : undefined}>
                        {fmtShortTime(r.timestamp)}
                      </span>
                    </div>

                    <div className="flex min-w-0 flex-col">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-[11.5px] text-brand-700 dark:text-brand-300">
                          {r.clientHash ? r.clientHash.slice(0, 10) : "—"}
                        </span>
                        {r.isNewClient && (
                          <StatusPill tone="warning" dot={false} className="px-1.5 py-0 text-[9.5px]">
                            NEW
                          </StatusPill>
                        )}
                      </div>
                      <span className="truncate font-mono text-[11px] text-text-muted">
                        {r.ip || "unverified"}
                      </span>
                    </div>

                    <div className="flex min-w-0 flex-col">
                      <span className="truncate font-mono text-[12px] font-medium text-text-main" title={`${r.provider}/${r.model}`}>
                        {r.model || "—"}
                      </span>
                      <span className="truncate text-[11px] text-text-muted" title={r.userAgent || ""}>
                        <ClientLabelText {...r} />
                      </span>
                    </div>

                    <div className="text-right font-mono text-[11.5px] tabular-nums text-text-muted">
                      {fmtCompact(r.promptTokens)} / {fmtCompact(r.completionTokens)}
                    </div>

                    <div className="text-right font-semibold tabular-nums text-text-main">
                      {fmtCost(r.cost)}
                    </div>
                  </SplitTableRow>
                ))}
              </div>
            )}
          </div>
        </SplitTableScroll>
      }
      inspector={
        <LatestRequestInspector
          row={selectedRow}
          onFilter={(patch) => setFilters({ ...filters, ...patch })}
        />
      }
      footer={
        rows.length > 0 && (
          <Pagination
            currentPage={pagination.page}
            pageSize={pagination.pageSize}
            totalItems={pagination.totalItems}
            onPageChange={setPage}
            onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
            className="px-4 py-2.5"
          />
        )
      }
    />
  );
}

export default function ApiKeysTab() {
  const [period, setPeriod] = useState("7d");
  const [summary, setSummary] = useState(null);
  const [inspectedRef, setInspectedRef] = useState(null);
  const [filters, setFilters] = useState({ keyRef: null, ip: null, clientHash: null });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/usage/api-keys?period=${period}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setSummary(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [period]);

  const handleToggleKeyFilter = (keyRef) => {
    setFilters((prev) => ({
      keyRef: prev.keyRef === keyRef ? null : keyRef,
      ip: null,
      clientHash: null,
    }));
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex justify-end">
        <SegmentedControl options={PERIODS} value={period} onChange={setPeriod} size="sm" className="w-full sm:w-auto" />
      </div>

      <KeysSplitCard
        data={summary}
        period={period}
        selectedRef={inspectedRef}
        activeKeyFilter={filters.keyRef}
        onInspect={setInspectedRef}
        onFilterRequests={(next) => setFilters({ keyRef: null, ip: null, clientHash: null, ...next })}
        onToggleKeyFilter={handleToggleKeyFilter}
      />

      <LatestRequestsCard
        key={`${period}|${filters.keyRef || ""}|${filters.ip || ""}|${filters.clientHash || ""}`}
        keys={summary?.keys || []}
        filters={filters}
        setFilters={setFilters}
        period={period}
      />
    </div>
  );
}
