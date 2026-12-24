"use client";

import { useState, useEffect, useMemo } from "react";
import SegmentedControl from "./SegmentedControl";
import Toggle from "./Toggle";
import {
  CountPill,
  EmptyState,
  FilterPillChip,
  FilterPillInput,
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
} from "@/app/(dashboard)/dashboard/usage/components/UsageSplitTable";

const LOG_GRID = "grid-cols-[84px_minmax(0,1.45fr)_minmax(0,0.95fr)_128px_96px]";

const STATUS_TABS = [
  { value: "all", label: "All" },
  { value: "ok", label: "OK" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "Pending" },
];

function parseLogLine(raw, index) {
  const parts = String(raw || "").split(" | ");
  if (parts.length < 7) return null;
  const status = parts[6].trim();
  const isPending = status.includes("PENDING");
  const isFailed = status.includes("FAILED");
  const isSuccess = status.includes("OK");
  const tone = isSuccess ? "success" : isFailed ? "error" : isPending ? "primary" : "neutral";
  const category = isSuccess ? "ok" : isFailed ? "failed" : isPending ? "pending" : "other";
  return {
    id: `${index}-${parts[0]}-${parts[1]}`,
    raw,
    dateTime: parts[0].trim(),
    model: parts[1].trim(),
    provider: parts[2].trim(),
    account: parts[3].trim(),
    inTokens: Number(String(parts[4]).replace(/[^0-9]/g, "")) || 0,
    outTokens: Number(String(parts[5]).replace(/[^0-9]/g, "")) || 0,
    inRaw: parts[4].trim(),
    outRaw: parts[5].trim(),
    status,
    tone,
    category,
    isPending,
  };
}

export default function RequestLogger() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedId, setSelectedId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/usage/request-logs");
        if (res.ok) {
          const data = await res.json();
          if (!cancelled) setLogs(Array.isArray(data) ? data : []);
        }
      } catch (error) {
        console.error("Failed to fetch logs:", error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    if (!autoRefresh) return () => { cancelled = true; };
    const interval = setInterval(load, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [autoRefresh]);

  const parsed = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs
      .map(parseLogLine)
      .filter(Boolean)
      .filter((entry) => {
        if (statusFilter !== "all" && entry.category !== statusFilter) return false;
        if (q && !entry.raw.toLowerCase().includes(q)) return false;
        return true;
      });
  }, [logs, statusFilter, search]);

  const selected = parsed.find((e) => e.id === selectedId) || parsed[0] || null;

  const handleDownload = () => {
    if (!parsed.length) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const content = parsed.map((e) => e.raw).join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `9router-request-logs-${stamp}.log`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SplitTableCard
        inspectorOpen={inspectorOpen}
        toolbar={
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-main">
                Request logs
                <CountPill>{parsed.length}</CountPill>
              </span>
              <SegmentedControl
                options={STATUS_TABS}
                value={statusFilter}
                onChange={setStatusFilter}
                size="sm"
                ariaLabel="Log status"
              />
              <FilterPillInput
                value={search}
                onChange={setSearch}
                placeholder="Filter model, provider, account…"
                className="w-full sm:w-[220px]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Toggle
                size="sm"
                checked={autoRefresh}
                onChange={setAutoRefresh}
                label="Auto 3s"
              />
              <FilterPillChip
                onClick={handleDownload}
                disabled={parsed.length === 0}
                icon="download"
                title="Download visible request logs (.log)"
              >
                Download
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
          <SplitTableScroll maxHeightClass="max-h-[480px]">
            <div className="min-w-[540px]">
              <SplitTableHeader className={LOG_GRID}>
                <span>Status</span>
                <span>Model &amp; provider</span>
                <span>Account</span>
                <span>DateTime</span>
                <span className="text-right">In / Out</span>
              </SplitTableHeader>

              {loading && parsed.length === 0 ? (
                <EmptyState loading message="Loading logs…" />
              ) : parsed.length === 0 ? (
                <EmptyState message={logs.length === 0 ? "No logs recorded yet." : "No log entries match these filters."} />
              ) : (
                <div className="flex flex-col gap-0.5">
                  {parsed.map((entry) => (
                    <SplitTableRow
                      key={entry.id}
                      selected={selected?.id === entry.id}
                      onClick={() => {
                        setSelectedId(entry.id);
                        if (!inspectorOpen) setInspectorOpen(true);
                      }}
                      className={LOG_GRID}
                    >
                      <div>
                        <StatusPill tone={entry.tone} className={entry.isPending ? "animate-pulse" : undefined}>
                          {entry.status}
                        </StatusPill>
                      </div>

                      <div className="flex min-w-0 flex-col">
                        <span className="truncate font-mono text-[12.5px] font-medium text-text-main" title={entry.model}>
                          {entry.model}
                        </span>
                        <span className="truncate text-[11px] text-text-muted">{entry.provider}</span>
                      </div>

                      <div className="truncate text-text-muted" title={entry.account}>
                        {entry.account}
                      </div>

                      <div className="truncate font-mono text-[11px] tabular-nums text-text-muted">
                        {entry.dateTime}
                      </div>

                      <div className="text-right font-mono text-[11.5px] tabular-nums">
                        <span className="text-primary">{entry.inRaw}</span>
                        <span className="text-text-subtle"> / </span>
                        <span className="text-success">{entry.outRaw}</span>
                      </div>
                    </SplitTableRow>
                  ))}
                </div>
              )}
            </div>
          </SplitTableScroll>
        }
        inspector={
          selected ? (
            <InspectorPane maxHeightClass="max-h-[480px]">
              <InspectorHeader
                title={selected.model}
                subtitle={`${selected.provider} · ${selected.dateTime}`}
                monoTitle
                right={<StatusPill tone={selected.tone}>{selected.status}</StatusPill>}
              />

              <InspectorSection>
                <InspectorKV label="Timestamp" value={selected.dateTime} mono />
                <InspectorKV label="Provider" value={selected.provider} />
                <InspectorKV label="Account" value={selected.account} />
                <InspectorKV label="Status" value={selected.status} />
              </InspectorSection>

              <TokenRatioBar
                prompt={selected.inTokens}
                cached={0}
                output={selected.outTokens}
              />

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-text-muted">Raw log line</span>
                <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-[10px] border border-border bg-surface p-2.5 font-mono text-[11px] text-text-muted">
                  {selected.raw}
                </pre>
              </div>
            </InspectorPane>
          ) : (
            <InspectorPane maxHeightClass="max-h-[480px]" className="items-center justify-center text-center text-text-muted">
              Select a log entry to inspect parsed fields and raw output.
            </InspectorPane>
          )
        }
        footer={
          <div className="px-4 py-2 text-[11px] text-text-subtle">
            Logs are loaded from the request history database.
          </div>
        }
      />
    </div>
  );
}
