"use client";

import { useState, useEffect } from "react";
import Drawer from "@/shared/components/Drawer";
import Pagination from "@/shared/components/Pagination";
import { cn } from "@/shared/utils/cn";
import { AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";
import { getInputTokens, getOutputTokens, getCachedTokens, getCacheCreationTokens } from "./tokenDisplay";
import { fmtCompact, fmtMs } from "./requestsFormat";
import {
  CountPill,
  EmptyState,
  FilterPillChip,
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

let providerNameCache = null;
let providerNodesCache = null;

async function fetchProviderNames() {
  if (providerNameCache && providerNodesCache) {
    return { providerNameCache, providerNodesCache };
  }

  const nodesRes = await fetch("/api/provider-nodes");
  const nodesData = await nodesRes.json();
  const nodes = nodesData.nodes || [];
  providerNodesCache = {};

  for (const node of nodes) {
    providerNodesCache[node.id] = node.name;
  }

  providerNameCache = {
    ...AI_PROVIDERS,
    ...providerNodesCache,
  };

  return { providerNameCache, providerNodesCache };
}

function getProviderName(providerId, cache) {
  if (!providerId) return providerId;
  if (!cache) return providerId;

  const cached = cache[providerId];

  if (typeof cached === "string") {
    return cached;
  }

  if (cached?.name) {
    return cached.name;
  }

  const providerConfig = getProviderByAlias(providerId) || AI_PROVIDERS[providerId];
  return providerConfig?.name || providerId;
}

const DETAILS_GRID = "grid-cols-[72px_minmax(0,1.45fr)_130px_84px_108px]";

function detailStatusTone(status) {
  if (!status || status === "success" || status === "ok") return "success";
  return "error";
}

function detailStatusLabel(status) {
  if (!status || status === "success" || status === "ok") return "OK";
  return String(status);
}

function CollapsibleSection({ title, children, defaultOpen = false, icon = null }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className="overflow-hidden rounded-[12px] border border-border">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex w-full items-center justify-between bg-surface-2/60 p-3 transition-colors hover:bg-surface-2"
      >
        <div className="flex items-center gap-2">
          {icon && <span className="material-symbols-outlined text-[18px] text-text-muted">{icon}</span>}
          <span className="text-sm font-semibold text-text-main">{title}</span>
        </div>
        <span
          className={cn(
            "material-symbols-outlined text-[20px] text-text-muted transition-transform duration-200",
            isOpen && "rotate-90"
          )}
        >
          chevron_right
        </span>
      </button>

      {isOpen && (
        <div className="border-t border-border-subtle p-4">
          {children}
        </div>
      )}
    </div>
  );
}

function DetailInspector({ detail, providerNameCache, onOpenDrawer }) {
  if (!detail) {
    return (
      <InspectorPane maxHeightClass="max-h-[480px]" className="items-center justify-center text-center text-text-muted">
        Select a request row to preview tokens, latency, and response content.
      </InspectorPane>
    );
  }

  const inputTok = getInputTokens(detail.tokens);
  const cachedTok = getCachedTokens(detail.tokens);
  const cacheCreateTok = getCacheCreationTokens(detail.tokens);
  const outputTok = getOutputTokens(detail.tokens);
  const providerLabel = getProviderName(detail.provider, providerNameCache) || "—";
  const contentPreview = detail.response?.content ? String(detail.response.content).slice(0, 260) : "";

  return (
    <InspectorPane maxHeightClass="max-h-[480px]">
      <InspectorHeader
        title={detail.model || "—"}
        subtitle={`${detail.id || "—"} · ${providerLabel}`}
        monoTitle
        right={
          <StatusPill tone={detailStatusTone(detail.status)}>
            {detailStatusLabel(detail.status)}
          </StatusPill>
        }
      />

      <InspectorSection>
        <InspectorKV
          label="Timestamp"
          value={detail.timestamp ? new Date(detail.timestamp).toLocaleString() : "—"}
        />
        <InspectorKV label="Provider" value={providerLabel} />
        <InspectorKV
          label="Latency"
          value={`TTFT ${fmtMs(detail.latency?.ttft ?? 0)} · Total ${fmtMs(detail.latency?.total ?? 0)}`}
        />
        {cacheCreateTok > 0 && (
          <InspectorKV label="Cache creation" value={cacheCreateTok.toLocaleString()} />
        )}
      </InspectorSection>

      <TokenRatioBar
        prompt={inputTok}
        cached={cachedTok}
        output={outputTok}
        formatNum={(n) => (n || 0).toLocaleString()}
      />

      {detail.pxpipe && (
        <InspectorSection>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-text-main">
              <span className="material-symbols-outlined text-[15px] text-text-muted">image</span>
              PXPIPE
            </span>
            <StatusPill tone={detail.pxpipe.applied ? "success" : "warning"} dot={false} className="px-1.5 py-0 text-[10px]">
              {detail.pxpipe.applied ? `Saved ${detail.pxpipe.savedPct || 0}%` : "Skipped"}
            </StatusPill>
          </div>
          {detail.pxpipe.applied ? (
            <InspectorKV
              label="Compressed"
              value={`${(detail.pxpipe.tokensBeforeEst || 0).toLocaleString()} → ${(detail.pxpipe.tokensAfterEst || 0).toLocaleString()} (${detail.pxpipe.imageCount || 0} img)`}
            />
          ) : (
            <span className="truncate font-mono text-[11px] text-text-muted">
              {detail.pxpipe.reason}{detail.pxpipe.detail ? ` — ${detail.pxpipe.detail}` : ""}
            </span>
          )}
        </InspectorSection>
      )}

      {contentPreview && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-text-muted">Response preview</span>
          <div className="max-h-24 overflow-hidden rounded-[10px] border border-border bg-surface p-2.5 font-mono text-[11px] leading-relaxed text-text-muted">
            {contentPreview}{detail.response.content.length > 260 ? "…" : ""}
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => onOpenDrawer(detail)}
        className="w-full rounded-full border border-primary/35 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-brand-700 transition-colors hover:bg-primary hover:text-white dark:text-brand-300"
      >
        Inspect full payloads →
      </button>
    </InspectorPane>
  );
}

export default function RequestDetailsTab() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedKey, setSelectedKey] = useState(null);
  const [drawerDetail, setDrawerDetail] = useState(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [showDateTray, setShowDateTray] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [providers, setProviders] = useState([]);
  const [providerNameCache, setProviderNameCache] = useState(null);
  const [filters, setFilters] = useState({
    provider: "",
    startDate: "",
    endDate: "",
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/usage/providers");
        const data = await res.json();
        const cache = await fetchProviderNames();
        if (cancelled) return;
        setProviders(data.providers || []);
        setProviderNameCache(cache.providerNameCache);
      } catch (error) {
        console.error("Failed to fetch providers:", error);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const queryParams = new URLSearchParams({
    page: page.toString(),
    pageSize: pageSize.toString(),
  });
  if (filters.provider) queryParams.append("provider", filters.provider);
  if (filters.startDate) queryParams.append("startDate", filters.startDate);
  if (filters.endDate) queryParams.append("endDate", filters.endDate);
  const detailsUrl = `/api/usage/request-details?${queryParams}`;

  const [result, setResult] = useState({
    url: null,
    details: [],
    pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 },
  });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    fetch(detailsUrl, { signal: controller.signal })
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        setResult({
          url: detailsUrl,
          details: data.details || [],
          pagination: data.pagination || { page, pageSize, totalItems: 0, totalPages: 0 },
        });
      })
      .catch((error) => {
        if (error?.name === "AbortError" || cancelled) return;
        console.error("Failed to fetch request details:", error);
        setResult((prev) => ({ ...prev, url: detailsUrl }));
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [detailsUrl, page, pageSize]);

  const loading = result.url !== detailsUrl;
  const details = result.details;
  const pagination = {
    page,
    pageSize,
    totalItems: result.pagination?.totalItems || 0,
    totalPages: result.pagination?.totalPages || 0,
  };

  const handleOpenDrawer = (detail) => {
    setDrawerDetail(detail);
    setIsDrawerOpen(true);
  };

  const handlePageChange = (newPage) => {
    setPage(newPage);
  };

  const handlePageSizeChange = (newPageSize) => {
    setPageSize(newPageSize);
    setPage(1);
  };

  const handleClearFilters = () => {
    setFilters({ provider: "", startDate: "", endDate: "" });
    setPage(1);
  };

  const dateFilterCount = (filters.startDate ? 1 : 0) + (filters.endDate ? 1 : 0);
  const activeFilterCount = (filters.provider ? 1 : 0) + dateFilterCount;

  const rowKey = (d, i) => `${d.id || "row"}-${i}`;
  const inspectedDetail =
    details.find((d, i) => rowKey(d, i) === selectedKey) || details[0] || null;
  const inspectedKey = inspectedDetail ? rowKey(inspectedDetail, details.indexOf(inspectedDetail)) : null;

  const providerOptions = providers.map((p) => ({ value: p.id, label: p.name }));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SplitTableCard
        loadingDim={loading && details.length > 0}
        inspectorOpen={inspectorOpen}
        toolbar={
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-text-main">
                Request details
                <CountPill>{pagination.totalItems || 0}</CountPill>
              </span>
              <FilterPillSelect
                id="provider-filter"
                label="Provider"
                allLabel="All Providers"
                value={filters.provider}
                options={providerOptions}
                onChange={(v) => {
                  setFilters((f) => ({ ...f, provider: v }));
                  setPage(1);
                }}
              />
              <FilterPillChip
                active={showDateTray || dateFilterCount > 0}
                onClick={() => setShowDateTray((s) => !s)}
                icon="tune"
              >
                Date range
                {dateFilterCount > 0 && (
                  <CountPill className="bg-primary/15 px-1.5 py-0 text-[10px] text-brand-700 dark:text-brand-300">
                    {dateFilterCount}
                  </CountPill>
                )}
              </FilterPillChip>
            </div>

            <div className="flex items-center gap-2">
              {activeFilterCount > 0 && (
                <FilterPillChip onClick={handleClearFilters} icon="close">
                  Clear {activeFilterCount}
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
        filterTray={
          (showDateTray || dateFilterCount > 0) && (
            <>
              <label htmlFor="start-date-filter" className="text-xs font-medium text-text-muted">Start</label>
              <input
                id="start-date-filter"
                type="datetime-local"
                value={filters.startDate}
                onChange={(e) => {
                  setFilters((f) => ({ ...f, startDate: e.target.value }));
                  setPage(1);
                }}
                className="h-8 rounded-full lg-inset px-3 text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
              <label htmlFor="end-date-filter" className="text-xs font-medium text-text-muted">End</label>
              <input
                id="end-date-filter"
                type="datetime-local"
                value={filters.endDate}
                onChange={(e) => {
                  setFilters((f) => ({ ...f, endDate: e.target.value }));
                  setPage(1);
                }}
                className="h-8 rounded-full lg-inset px-3 text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
            </>
          )
        }
        list={
          <SplitTableScroll maxHeightClass="max-h-[480px]">
            <div className="min-w-[540px]">
              <SplitTableHeader className={DETAILS_GRID}>
                <span>Status</span>
                <span>Model &amp; provider</span>
                <span>Timestamp</span>
                <span className="text-right">Latency</span>
                <span className="text-right">In / Out</span>
              </SplitTableHeader>

              {loading && details.length === 0 ? (
                <EmptyState loading message="Loading request details…" />
              ) : details.length === 0 ? (
                <EmptyState message="No request details found." />
              ) : (
                <div className="flex flex-col gap-0.5">
                  {details.map((detail, index) => {
                    const key = rowKey(detail, index);
                    const inputTok = getInputTokens(detail.tokens);
                    const cachedTok = getCachedTokens(detail.tokens);
                    const outputTok = getOutputTokens(detail.tokens);
                    const d = detail.timestamp ? new Date(detail.timestamp) : null;
                    const validDate = d && !Number.isNaN(d.getTime());

                    return (
                      <SplitTableRow
                        key={key}
                        selected={inspectedKey === key}
                        onClick={() => {
                          setSelectedKey(key);
                          if (!inspectorOpen) setInspectorOpen(true);
                        }}
                        onDoubleClick={() => handleOpenDrawer(detail)}
                        className={DETAILS_GRID}
                      >
                        <div>
                          <StatusPill tone={detailStatusTone(detail.status)}>
                            {detailStatusLabel(detail.status)}
                          </StatusPill>
                        </div>

                        <div className="flex min-w-0 flex-col">
                          <span className="truncate font-mono text-[12.5px] font-medium text-text-main" title={detail.model || undefined}>
                            {detail.model || "—"}
                          </span>
                          <span className="truncate text-[11px] text-text-muted">
                            {getProviderName(detail.provider, providerNameCache) || "—"}
                            {detail.pxpipe?.applied ? ` · pxpipe -${detail.pxpipe.savedPct || 0}%` : ""}
                          </span>
                        </div>

                        <div className="flex min-w-0 flex-col tabular-nums">
                          <span className="truncate font-mono text-[11.5px] text-text-main">
                            {validDate ? d.toLocaleTimeString() : "—"}
                          </span>
                          <span className="truncate text-[10.5px] text-text-muted">
                            {validDate ? d.toLocaleDateString() : ""}
                          </span>
                        </div>

                        <div className="flex flex-col items-end tabular-nums">
                          <span className="font-medium text-text-main">{fmtMs(detail.latency?.total ?? 0)}</span>
                          <span className="text-[10.5px] text-text-muted">
                            TTFT {fmtMs(detail.latency?.ttft ?? 0)}
                          </span>
                        </div>

                        <div className="flex flex-col items-end tabular-nums">
                          <span className="font-mono text-[11.5px] font-medium text-text-main">
                            {fmtCompact(inputTok)} / {fmtCompact(outputTok)}
                          </span>
                          <span className="text-[10.5px] text-text-muted">
                            {cachedTok > 0 ? `${fmtCompact(cachedTok)} cached` : "no cache"}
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
          <DetailInspector
            detail={inspectedDetail}
            providerNameCache={providerNameCache}
            onOpenDrawer={handleOpenDrawer}
          />
        }
        footer={
          details.length > 0 && (
            <Pagination
              currentPage={pagination.page}
              pageSize={pagination.pageSize}
              totalItems={pagination.totalItems}
              onPageChange={handlePageChange}
              onPageSizeChange={handlePageSizeChange}
              className="px-4 py-2.5"
            />
          )
        }
      />

      <Drawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        title="Request Details"
        width="lg"
      >
        {drawerDetail && (
          <div className="space-y-6">
            <div className="grid min-w-0 grid-cols-1 gap-4 text-sm sm:grid-cols-2">
              <div>
                <span className="text-text-muted">ID:</span>{" "}
                <span className="break-all font-mono text-text-main">{drawerDetail.id}</span>
              </div>
              <div>
                <span className="text-text-muted">Timestamp:</span>{" "}
                <span className="text-text-main">
                  {drawerDetail.timestamp ? new Date(drawerDetail.timestamp).toLocaleString() : "—"}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Provider:</span>{" "}
                <span className="font-medium text-text-main">
                  {getProviderName(drawerDetail.provider, providerNameCache)}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Model:</span>{" "}
                <span className="font-mono text-text-main">{drawerDetail.model}</span>
              </div>
              <div>
                <span className="text-text-muted">Status:</span>{" "}
                <span
                  className={cn(
                    "font-medium",
                    detailStatusTone(drawerDetail.status) === "success" ? "text-success" : "text-danger"
                  )}
                >
                  {drawerDetail.status}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Latency:</span>{" "}
                <span className="font-mono text-text-main">
                  TTFT {drawerDetail.latency?.ttft || 0}ms / Total {drawerDetail.latency?.total || 0}ms
                </span>
              </div>
              <div>
                <span className="text-text-muted">Input Tokens:</span>{" "}
                <span className="font-mono text-text-main">
                  {getInputTokens(drawerDetail.tokens).toLocaleString()}
                </span>
              </div>
              {getCachedTokens(drawerDetail.tokens) > 0 && (
                <div>
                  <span className="text-text-muted">Cached Tokens:</span>{" "}
                  <span className="font-mono text-text-main">
                    {getCachedTokens(drawerDetail.tokens).toLocaleString()}
                  </span>
                </div>
              )}
              {getCacheCreationTokens(drawerDetail.tokens) > 0 && (
                <div>
                  <span className="text-text-muted">Cache Creation:</span>{" "}
                  <span className="font-mono text-text-main">
                    {getCacheCreationTokens(drawerDetail.tokens).toLocaleString()}
                  </span>
                </div>
              )}
              <div>
                <span className="text-text-muted">Output Tokens:</span>{" "}
                <span className="font-mono text-text-main">
                  {getOutputTokens(drawerDetail.tokens).toLocaleString()}
                </span>
              </div>
            </div>

            {drawerDetail.pxpipe && (
              <div className="rounded-[12px] border border-border p-4">
                <div className="mb-2 flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-text-muted">image</span>
                  <span className="text-sm font-semibold text-text-main">PXPIPE</span>
                  <StatusPill tone={drawerDetail.pxpipe.applied ? "success" : "warning"} dot={false}>
                    {drawerDetail.pxpipe.applied ? "Activated" : "Skipped"}
                  </StatusPill>
                </div>
                {drawerDetail.pxpipe.applied ? (
                  <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                    <div>
                      <span className="block text-xs text-text-muted">Original (est.)</span>
                      <span className="font-mono">{(drawerDetail.pxpipe.tokensBeforeEst || 0).toLocaleString()} tokens</span>
                    </div>
                    <div>
                      <span className="block text-xs text-text-muted">Compressed (est.)</span>
                      <span className="font-mono">{(drawerDetail.pxpipe.tokensAfterEst || 0).toLocaleString()} tokens</span>
                    </div>
                    <div>
                      <span className="block text-xs text-text-muted">Saved</span>
                      <span className="font-mono text-success">{drawerDetail.pxpipe.savedPct || 0}%</span>
                    </div>
                    <div>
                      <span className="block text-xs text-text-muted">Images</span>
                      <span className="font-mono">{drawerDetail.pxpipe.imageCount || 0} ({drawerDetail.pxpipe.durationMs || 0}ms)</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-text-muted">
                    Reason: <span className="font-mono">{drawerDetail.pxpipe.reason}</span>
                    {drawerDetail.pxpipe.detail ? ` — ${drawerDetail.pxpipe.detail}` : ""}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-4">
              <CollapsibleSection title="1. Client Request (Input)" defaultOpen={true} icon="input">
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-border bg-surface-2/60 p-3 font-mono text-xs text-text-main sm:p-4">
                  {JSON.stringify(drawerDetail.request, null, 2)}
                </pre>
              </CollapsibleSection>

              {drawerDetail.providerRequest && (
                <CollapsibleSection title="2. Provider Request (Translated)" icon="translate">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-border bg-surface-2/60 p-3 font-mono text-xs text-text-main sm:p-4">
                    {JSON.stringify(drawerDetail.providerRequest, null, 2)}
                  </pre>
                </CollapsibleSection>
              )}

              {drawerDetail.providerResponse && (
                <CollapsibleSection title="3. Provider Response (Raw)" icon="data_object">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-border bg-surface-2/60 p-3 font-mono text-xs text-text-main sm:p-4">
                    {typeof drawerDetail.providerResponse === "object"
                      ? JSON.stringify(drawerDetail.providerResponse, null, 2)
                      : drawerDetail.providerResponse}
                  </pre>
                </CollapsibleSection>
              )}

              <CollapsibleSection title="4. Client Response (Final)" defaultOpen={true} icon="output">
                {drawerDetail.response?.thinking && (
                  <div className="mb-4">
                    <h4 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-text-main opacity-70">
                      <span className="material-symbols-outlined text-[16px]">psychology</span>
                      Thinking Process
                    </h4>
                    <pre className="max-h-[200px] max-w-full overflow-auto rounded-lg border border-amber-200 bg-amber-50 p-3 font-mono text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100 sm:p-4">
                      {drawerDetail.response.thinking}
                    </pre>
                  </div>
                )}

                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-main opacity-70">
                  Content
                </h4>
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-border bg-surface-2/60 p-3 font-mono text-xs text-text-main sm:p-4">
                  {drawerDetail.response?.content || "[No content]"}
                </pre>
              </CollapsibleSection>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
