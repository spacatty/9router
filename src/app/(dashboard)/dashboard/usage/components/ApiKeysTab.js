"use client";

import { useState, useEffect } from "react";
import Card from "@/shared/components/Card";
import Badge from "@/shared/components/Badge";
import Button from "@/shared/components/Button";
import Pagination from "@/shared/components/Pagination";
import SegmentedControl from "@/shared/components/SegmentedControl";
import { cn } from "@/shared/utils/cn";
import { fmt, fmtTime } from "./UsageTable";

const PERIODS = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "all", label: "All" },
];

const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;
const th = "px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-text-muted";
const td = "px-4 py-2.5 text-sm text-text-main";
const inputCls = cn(
  "h-9 px-3 rounded-lg border border-black/10 dark:border-white/10 bg-surface",
  "w-full min-w-0 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/20"
);

function NewBadge({ title }) {
  return (
    <span title={title}>
      <Badge variant="warning" size="sm" icon="fiber_new">NEW</Badge>
    </span>
  );
}

function ClientLabel({ app, userAgent, os, arch }) {
  const primary = app || (userAgent ? userAgent.split(" ")[0] : null);
  const platform = [os, arch].filter(Boolean).join("/");
  if (!primary && !platform) return <span className="text-text-muted">unknown</span>;
  return (
    <span className="flex min-w-0 flex-col" title={userAgent || ""}>
      <span className="truncate">{primary || "—"}</span>
      {platform && <span className="truncate text-xs text-text-muted">{platform}</span>}
    </span>
  );
}

function HashChip({ hash, onClick }) {
  if (!hash) return <span className="text-text-muted">—</span>;
  return (
    <button type="button" onClick={onClick} className="font-mono text-xs text-primary hover:underline" title="Filter requests by this client">
      {hash.slice(0, 10)}
    </button>
  );
}

function IpChip({ ip, onClick }) {
  if (!ip) return <span className="text-text-muted" title="No proxy-verified IP (request did not pass through custom-server)">—</span>;
  return (
    <button type="button" onClick={onClick} className="font-mono text-xs hover:underline" title="Filter requests by this IP">
      {ip}
    </button>
  );
}

function KeysTable({ data, selectedRef, onSelect }) {
  const keys = data?.keys || [];
  const total = keys.reduce((s, k) => s + k.requests, 0) || 1;
  return (
    <Card padding="none">
      <div className="flex items-center justify-between border-b border-black/5 px-4 py-3 dark:border-white/5">
        <span className="text-sm font-semibold text-text-main">Usage by API key</span>
        <span className="text-xs text-text-muted">NEW = client/IP first seen in the last {data?.newWindowHours || 48}h on an older key</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px]">
          <thead>
            <tr className="border-b border-black/5 dark:border-white/5">
              <th className={th}>Key</th>
              <th className={cn(th, "text-right")}>Requests</th>
              <th className={th}>Share</th>
              <th className={cn(th, "text-right")}>Tokens</th>
              <th className={cn(th, "text-right")}>Cost</th>
              <th className={cn(th, "text-right")}>IPs</th>
              <th className={cn(th, "text-right")}>Clients</th>
              <th className={th}>Last used</th>
            </tr>
          </thead>
          <tbody>
            {keys.length === 0 ? (
              <tr><td colSpan="8" className="p-8 text-center text-sm text-text-muted">No API key usage recorded yet</td></tr>
            ) : keys.map((k) => {
              const pct = Math.round((k.requests / total) * 100);
              return (
                <tr
                  key={k.keyRef}
                  onClick={() => onSelect(k.keyRef === selectedRef ? null : k.keyRef)}
                  className={cn(
                    "cursor-pointer border-b border-black/5 transition-colors last:border-b-0 hover:bg-black/[0.02] dark:border-white/5 dark:hover:bg-white/[0.02]",
                    k.keyRef === selectedRef && "bg-primary/5"
                  )}
                >
                  <td className={td}>
                    <div className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-2 font-medium">
                        {k.keyName}
                        {k.keyActive === false && <Badge size="sm">inactive</Badge>}
                        {(k.newClients > 0 || k.newIps > 0) && (
                          <NewBadge title={`${k.newClients} new client(s), ${k.newIps} new IP(s)`} />
                        )}
                      </span>
                      {k.apiKeyMasked && <span className="font-mono text-xs text-text-muted">{k.apiKeyMasked}</span>}
                    </div>
                  </td>
                  <td className={cn(td, "text-right font-mono")}>{fmt(k.requests)}</td>
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-black/5 dark:bg-white/10">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-xs text-text-muted">{pct}%</span>
                    </div>
                  </td>
                  <td className={cn(td, "text-right font-mono")}>{fmt(k.totalTokens)}</td>
                  <td className={cn(td, "text-right font-mono")}>{fmtCost(k.cost)}</td>
                  <td className={cn(td, "text-right font-mono")}>{fmt(k.distinctIps)}</td>
                  <td className={cn(td, "text-right font-mono")}>{fmt(k.distinctClients)}</td>
                  <td className={cn(td, "whitespace-nowrap text-text-muted")} title={k.lastUsed || ""}>{fmtTime(k.lastUsed)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function KeyClients({ keyRef, period, onFilter }) {
  // { url, data } — loading is derived: the stored result belongs to a different URL.
  const url = `/api/usage/api-keys/clients?${new URLSearchParams({ keyRef, period })}`;
  const [result, setResult] = useState({ url: null, data: null });

  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => { if (!cancelled) setResult({ url, data: d }); });
    return () => { cancelled = true; };
  }, [url]);

  const loading = result.url !== url;
  const data = result.data;
  if (loading && !data) return <Card padding="md"><span className="text-sm text-text-muted">Loading clients…</span></Card>;
  if (!data) return null;

  return (
    <Card padding="none">
      <div className="flex flex-col gap-1 border-b border-black/5 px-4 py-3 dark:border-white/5">
        <span className="text-sm font-semibold text-text-main">Clients using {data.key?.keyName}</span>
        <span className="text-xs text-text-muted">
          IP is resolved by the server (trusted only via TRUSTED_PROXIES). App / OS / user-agent are <b>client-reported</b> and can be faked.
          {!data.newFlags?.enabled && (
            data.newFlags?.baselineReady
              ? " NEW flags are off for this key: it is younger than the NEW window."
              : " NEW flags turn on once client capture has been running longer than the NEW window."
          )}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px]">
          <thead>
            <tr className="border-b border-black/5 dark:border-white/5">
              <th className={th}>Client</th>
              <th className={th}>Last IP</th>
              <th className={th}>App / UA (client-reported)</th>
              <th className={th}>Device / session</th>
              <th className={th}>First seen</th>
              <th className={th}>Last seen</th>
              <th className={cn(th, "text-right")}>Requests</th>
            </tr>
          </thead>
          <tbody>
            {data.clients.length === 0 ? (
              <tr><td colSpan="7" className="p-6 text-center text-sm text-text-muted">No clients in this period</td></tr>
            ) : data.clients.map((c) => (
              <tr key={c.clientHash || "legacy"} className={cn("border-b border-black/5 last:border-b-0 dark:border-white/5", c.isNew && "bg-yellow-500/5")}>
                <td className={td}>
                  <span className="flex items-center gap-2">
                    {c.clientHash ? <HashChip hash={c.clientHash} onClick={() => onFilter({ clientHash: c.clientHash })} /> : <span className="text-xs text-text-muted">before capture</span>}
                    {c.isNew && <NewBadge title="First seen for this key within the NEW window" />}
                  </span>
                </td>
                <td className={td}><IpChip ip={c.ip} onClick={() => onFilter({ ip: c.ip })} />{c.distinctIps > 1 && <span className="ml-1 text-xs text-text-muted">+{c.distinctIps - 1}</span>}</td>
                <td className={cn(td, "max-w-[260px]")}><ClientLabel {...c} /></td>
                <td className={cn(td, "font-mono text-xs text-text-muted")}>
                  {c.deviceId ? `dev ${c.deviceId.slice(0, 8)}` : "—"}
                  {c.sessionId ? <span className="block truncate max-w-[180px]" title={c.sessionId}>ses {c.sessionId.slice(0, 8)}</span> : null}
                </td>
                <td className={cn(td, "whitespace-nowrap text-text-muted")} title={c.firstSeen}>{fmtTime(c.firstSeen)}</td>
                <td className={cn(td, "whitespace-nowrap text-text-muted")} title={c.lastSeen}>{fmtTime(c.lastSeen)}</td>
                <td className={cn(td, "text-right font-mono")}>{fmt(c.requests)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.ips.length > 0 && (
        <div className="border-t border-black/5 px-4 py-3 dark:border-white/5">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">IPs</div>
          <div className="flex flex-wrap gap-2">
            {data.ips.map((ip) => (
              <button
                key={ip.ip}
                type="button"
                onClick={() => onFilter({ ip: ip.ip })}
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs",
                  ip.isNew ? "border-yellow-500/40 bg-yellow-500/10" : "border-black/10 dark:border-white/10"
                )}
                title={`first ${ip.firstSeen} · last ${ip.lastSeen} · ${ip.clients} client(s)`}
              >
                <span className="font-mono">{ip.ip}</span>
                <span className="text-text-muted">{fmt(ip.requests)} req</span>
                {ip.isNew && <span className="font-semibold text-yellow-600 dark:text-yellow-400">NEW</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function RequestsTable({ keys, filters, setFilters, period }) {
  // The parent remounts this component (key) when filters/period change, which resets
  // page and draft inputs without effects.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [draft, setDraft] = useState({ ip: filters.ip || "", clientHash: filters.clientHash || "" });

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

  const applyDraft = () => setFilters({ ...filters, ip: draft.ip.trim() || null, clientHash: draft.clientHash.trim().toLowerCase() || null });
  const hasFilter = filters.keyRef || filters.ip || filters.clientHash;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card padding="md">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="ak-key-filter" className="text-sm font-medium text-text-main">API key</label>
            <select
              id="ak-key-filter"
              value={filters.keyRef || ""}
              onChange={(e) => setFilters({ ...filters, keyRef: e.target.value || null })}
              className={cn(inputCls, "cursor-pointer")}
              style={{ colorScheme: "auto" }}
            >
              <option value="">All keys</option>
              {keys.map((k) => <option key={k.keyRef} value={k.keyRef}>{k.keyName}{k.apiKeyMasked ? ` (${k.apiKeyMasked})` : ""}</option>)}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="ak-ip-filter" className="text-sm font-medium text-text-main">Client IP</label>
            <input id="ak-ip-filter" value={draft.ip} onChange={(e) => setDraft({ ...draft, ip: e.target.value })} onKeyDown={(e) => e.key === "Enter" && applyDraft()} onBlur={applyDraft} placeholder="e.g. 203.0.113.7" className={inputCls} />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="ak-hash-filter" className="text-sm font-medium text-text-main">Client hash</label>
            <input id="ak-hash-filter" value={draft.clientHash} onChange={(e) => setDraft({ ...draft, clientHash: e.target.value })} onKeyDown={(e) => e.key === "Enter" && applyDraft()} onBlur={applyDraft} placeholder="16 hex chars" className={cn(inputCls, "font-mono")} />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="hidden text-sm font-medium opacity-0 lg:block" aria-hidden="true">Clear</span>
            <Button variant="ghost" className="w-full" disabled={!hasFilter} onClick={() => setFilters({ keyRef: null, ip: null, clientHash: null })}>Clear Filters</Button>
          </div>
        </div>
      </Card>

      <Card padding="none">
        <div className="border-b border-black/5 px-4 py-3 text-sm font-semibold text-text-main dark:border-white/5">Latest requests</div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px]">
            <thead>
              <tr className="border-b border-black/5 dark:border-white/5">
                <th className={th}>Time</th>
                <th className={th}>API key</th>
                <th className={th}>IP</th>
                <th className={th}>Client</th>
                <th className={th}>App / UA (client-reported)</th>
                <th className={th}>Model</th>
                <th className={cn(th, "text-right")}>In / Out</th>
                <th className={cn(th, "text-right")}>Cost</th>
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 ? (
                <tr><td colSpan="8" className="p-8 text-center text-sm text-text-muted">Loading…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan="8" className="p-8 text-center text-sm text-text-muted">No requests match</td></tr>
              ) : rows.map((r) => (
                <tr key={r.id} className={cn("border-b border-black/5 last:border-b-0 dark:border-white/5", r.isNewClient && "bg-yellow-500/5")}>
                  <td className={cn(td, "whitespace-nowrap text-text-muted")}>{new Date(r.timestamp).toLocaleString()}</td>
                  <td className={td}>
                    <button type="button" className="flex min-w-0 flex-col text-left hover:underline" onClick={() => setFilters({ ...filters, keyRef: r.keyRef })}>
                      <span className="truncate max-w-[160px]">{r.keyName}</span>
                      {r.apiKeyMasked && <span className="font-mono text-xs text-text-muted">{r.apiKeyMasked}</span>}
                    </button>
                  </td>
                  <td className={td} title={r.forwarded ? `forwarded: ${JSON.stringify(r.forwarded)}${r.ipSource ? ` · via ${r.ipSource}` : ""}` : (r.ipSource ? `via ${r.ipSource}` : "")}>
                    <IpChip ip={r.ip} onClick={() => setFilters({ ...filters, ip: r.ip })} />
                  </td>
                  <td className={td}>
                    <span className="flex items-center gap-2">
                      <HashChip hash={r.clientHash} onClick={() => setFilters({ ...filters, clientHash: r.clientHash })} />
                      {r.isNewClient && <NewBadge title="Client first seen for this key within the NEW window" />}
                    </span>
                  </td>
                  <td className={cn(td, "max-w-[240px]")}><ClientLabel {...r} /></td>
                  <td className={cn(td, "max-w-[200px] truncate font-mono text-xs")} title={`${r.provider}/${r.model} · ${r.endpoint || ""}`}>{r.model}</td>
                  <td className={cn(td, "whitespace-nowrap text-right font-mono text-xs")}>{fmt(r.promptTokens)} / {fmt(r.completionTokens)}</td>
                  <td className={cn(td, "text-right font-mono text-xs")}>{fmtCost(r.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > 0 && (
          <div className="border-t border-black/5 dark:border-white/5">
            <Pagination
              currentPage={pagination.page}
              pageSize={pagination.pageSize}
              totalItems={pagination.totalItems}
              onPageChange={setPage}
              onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
            />
          </div>
        )}
      </Card>
    </div>
  );
}

export default function ApiKeysTab() {
  const [period, setPeriod] = useState("7d");
  const [summary, setSummary] = useState(null);
  const [selectedRef, setSelectedRef] = useState(null);
  const [filters, setFilters] = useState({ keyRef: null, ip: null, clientHash: null });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/usage/api-keys?period=${period}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setSummary(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [period]);

  const selectKey = (ref) => {
    setSelectedRef(ref);
    setFilters({ keyRef: ref, ip: null, clientHash: null });
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex justify-end">
        <SegmentedControl options={PERIODS} value={period} onChange={setPeriod} size="sm" className="w-full sm:w-auto" />
      </div>
      <KeysTable data={summary} selectedRef={selectedRef} onSelect={selectKey} />
      {selectedRef && (
        <KeyClients
          keyRef={selectedRef}
          period={period}
          onFilter={(f) => setFilters({ keyRef: selectedRef, ip: null, clientHash: null, ...f })}
        />
      )}
      <RequestsTable
        key={`${period}|${filters.keyRef || ""}|${filters.ip || ""}|${filters.clientHash || ""}`}
        keys={summary?.keys || []}
        filters={filters}
        setFilters={setFilters}
        period={period}
      />
    </div>
  );
}
