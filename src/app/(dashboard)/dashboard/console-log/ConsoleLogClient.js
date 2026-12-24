"use client";

import { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from "react";
import { CONSOLE_LOG_CONFIG } from "@/shared/constants/config";
import { cn } from "@/shared/utils/cn";
import SegmentedControl from "@/shared/components/SegmentedControl";
import {
  CountPill,
  EmptyState,
  FilterPillChip,
  InspectorHeader,
  InspectorKV,
  InspectorPane,
  InspectorSection,
  SplitTableCard,
  StatusPill,
} from "@/app/(dashboard)/dashboard/usage/components/UsageSplitTable";
import {
  buildDownloadContent,
  compileQueryMatcher,
  extractJsonPayload,
  filterParsedLogs,
  parseLogEntry,
} from "./logParser";

const ROW_HEIGHT = 28;
const OVERSCAN = 12;

const LEVEL_META = {
  error: {
    label: "ERR",
    tone: "error",
    text: "text-red-600 dark:text-red-400",
    rowTint: "bg-red-500/[0.04] dark:bg-red-500/[0.07]",
    dot: "bg-red-500",
  },
  warn: {
    label: "WARN",
    tone: "warning",
    text: "text-amber-700 dark:text-amber-400",
    rowTint: "bg-amber-500/[0.035] dark:bg-amber-500/[0.06]",
    dot: "bg-amber-500",
  },
  info: {
    label: "INFO",
    tone: "success",
    text: "text-text-main",
    rowTint: "",
    dot: "bg-emerald-500",
  },
  debug: {
    label: "DBG",
    tone: "primary",
    text: "text-purple-700 dark:text-purple-300",
    rowTint: "",
    dot: "bg-purple-500",
  },
};

const LEVEL_ORDER = ["error", "warn", "info", "debug"];

function triggerBlobDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function HighlightedText({ text, regex }) {
  if (!regex || !text) return text;
  const parts = String(text).split(regex);
  if (parts.length <= 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark
        key={i}
        className="rounded-[3px] bg-primary/25 px-0.5 text-inherit dark:bg-primary/35"
      >
        {part}
      </mark>
    ) : (
      part
    )
  );
}

function LogInspector({
  entry,
  allLogs,
  onSelectId,
  onFilterContext,
  onFilterModel,
  onFilterSession,
}) {
  const [copied, setCopied] = useState(false);

  const jsonPayload = useMemo(
    () => (entry ? extractJsonPayload(entry.raw) : null),
    [entry]
  );

  const nearby = useMemo(() => {
    if (!entry || !allLogs.length) return [];
    const idx = allLogs.findIndex((e) => e.id === entry.id);
    if (idx === -1) return [];
    const start = Math.max(0, idx - 3);
    const end = Math.min(allLogs.length, idx + 4);
    return allLogs.slice(start, end);
  }, [entry, allLogs]);

  const handleCopy = async () => {
    if (!entry) return;
    try {
      await navigator.clipboard.writeText(entry.raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  if (!entry) {
    return (
      <InspectorPane
        maxHeightClass="h-[calc(100dvh-16.5rem)] min-h-[360px]"
        className="items-center justify-center text-center text-text-muted"
      >
        <span aria-hidden="true" className="material-symbols-outlined text-[24px] text-text-subtle">
          manage_search
        </span>
        <p className="max-w-[220px] text-xs">
          Click any log line or use ↑/↓ arrows to inspect payloads, model hints, and nearby lines.
        </p>
      </InspectorPane>
    );
  }

  const meta = LEVEL_META[entry.normLevel] || LEVEL_META.info;
  const statusTone =
    entry.statusHint >= 500
      ? "error"
      : entry.statusHint >= 400
        ? "warning"
        : entry.statusHint >= 200
          ? "success"
          : "neutral";

  return (
    <InspectorPane maxHeightClass="h-[calc(100dvh-16.5rem)] min-h-[360px]">
      <InspectorHeader
        title={entry.context ? `[${entry.context}]` : entry.modelHint || `Log #${entry.id}`}
        subtitle={`${entry.time || "—"} · #${entry.id}${entry.sessionDot ? ` · ${entry.sessionDot}` : ""}`}
        monoTitle
        right={<StatusPill tone={meta.tone}>{meta.label}</StatusPill>}
      />

      {/* Quick pivot actions */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-border lg-inset px-2.5 text-[11px] font-medium text-text-muted transition-colors hover:text-text-main"
        >
          <span aria-hidden="true" className="material-symbols-outlined text-[13px]">
            {copied ? "check" : "content_copy"}
          </span>
          {copied ? "Copied" : "Copy"}
        </button>

        {entry.context && (
          <button
            type="button"
            onClick={() => onFilterContext(entry.context)}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-border lg-inset px-2.5 text-[11px] font-medium text-text-muted transition-colors hover:border-primary/40 hover:text-text-main"
            title={`Filter logs by [${entry.context}]`}
          >
            <span aria-hidden="true" className="material-symbols-outlined text-[13px]">filter_alt</span>
            [{entry.context}]
          </button>
        )}

        {entry.modelHint && (
          <button
            type="button"
            onClick={() => onFilterModel(entry.modelHint)}
            className="inline-flex h-7 max-w-[190px] items-center gap-1 rounded-full border border-border lg-inset px-2.5 text-[11px] font-medium text-text-muted transition-colors hover:border-primary/40 hover:text-text-main"
            title={`Search for "${entry.modelHint}"`}
          >
            <span aria-hidden="true" className="material-symbols-outlined shrink-0 text-[13px]">search</span>
            <span className="truncate font-mono">{entry.modelHint}</span>
          </button>
        )}

        {entry.sessionDot && (
          <button
            type="button"
            onClick={() => onFilterSession(entry.sessionDot)}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-border lg-inset px-2.5 text-[11px] font-medium text-text-muted transition-colors hover:border-primary/40 hover:text-text-main"
            title="Filter all lines from this request session"
          >
            <span>{entry.sessionDot}</span>
            <span>Session</span>
          </button>
        )}
      </div>

      {/* Parsed metadata */}
      <InspectorSection>
        <InspectorKV label="Time" value={entry.time || "—"} mono />
        <InspectorKV label="Level" value={entry.level} mono />
        {entry.context && <InspectorKV label="Context" value={entry.context} mono />}
        {entry.modelHint && <InspectorKV label="Model" value={entry.modelHint} mono />}
        {entry.statusHint && (
          <InspectorKV
            label="HTTP Status"
            value={<StatusPill tone={statusTone} dot={false} className="px-1.5 py-0 text-[10px]">{entry.statusHint}</StatusPill>}
          />
        )}
        {entry.durationHint != null && (
          <InspectorKV label="Latency" value={`${entry.durationHint}ms`} mono />
        )}
      </InspectorSection>

      {/* Full raw message */}
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-text-muted">Message</span>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-border bg-surface p-2.5 font-mono text-[11px] leading-relaxed text-text-main">
          {entry.raw}
        </pre>
      </div>

      {/* Pretty-printed embedded JSON if detected */}
      {jsonPayload && (
        <div className="flex flex-col gap-1">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-text-muted">
            <span aria-hidden="true" className="material-symbols-outlined text-[13px]">data_object</span>
            Parsed JSON
          </span>
          <pre className="max-h-52 overflow-auto rounded-[10px] border border-border bg-surface p-2.5 font-mono text-[11px] leading-relaxed text-text-main">
            {JSON.stringify(jsonPayload, null, 2)}
          </pre>
        </div>
      )}

      {/* Nearby context from the full unfiltered buffer */}
      {nearby.length > 1 && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-text-muted">
            Nearby context (±3 lines)
          </span>
          <div className="flex flex-col gap-0.5 rounded-[10px] border border-border bg-surface p-1.5">
            {nearby.map((n) => {
              const isCurrent = n.id === entry.id;
              const nMeta = LEVEL_META[n.normLevel] || LEVEL_META.info;
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectId(n.id)}
                  className={cn(
                    "flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-left font-mono text-[10.5px] transition-colors",
                    isCurrent
                      ? "bg-primary/12 font-semibold text-text-main"
                      : "text-text-muted hover:bg-black/[0.04] hover:text-text-main dark:hover:bg-white/[0.05]"
                  )}
                  title={n.raw}
                >
                  <span className={cn("size-1.5 shrink-0 rounded-full", nMeta.dot)} />
                  <span className="shrink-0 text-text-subtle">{n.time || `#${n.id}`}</span>
                  <span className="min-w-0 truncate">{n.message || n.raw}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </InspectorPane>
  );
}

export default function ConsoleLogClient() {
  const [logs, setLogs] = useState([]);
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);

  // Filters
  const [focus, setFocus] = useState("all"); // "all" | "model" | "issues"
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [selectedLevels, setSelectedLevels] = useState(() => new Set());
  const [contextFilter, setContextFilter] = useState("");
  const [sessionFilter, setSessionFilter] = useState("");
  const [showFilters, setShowFilters] = useState(false);

  // Inspector & download menu
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);

  // Virtualizer state
  const scrollRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);

  // Refs for pause buffer & keyboard focus
  const pausedRef = useRef(false);
  const pausedQueueRef = useRef([]);
  const fallbackIdRef = useRef(1);
  const searchInputRef = useRef(null);
  const downloadMenuRef = useRef(null);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const appendParsed = useCallback((rawList) => {
    if (!rawList.length) return;
    const parsedBatch = rawList.map((entry) => parseLogEntry(entry, fallbackIdRef.current++));
    if (pausedRef.current) {
      pausedQueueRef.current.push(...parsedBatch);
      if (pausedQueueRef.current.length > CONSOLE_LOG_CONFIG.maxLines) {
        pausedQueueRef.current = pausedQueueRef.current.slice(-CONSOLE_LOG_CONFIG.maxLines);
      }
      setQueuedCount(pausedQueueRef.current.length);
      return;
    }
    setLogs((prev) => {
      const next = prev.length ? [...prev, ...parsedBatch] : parsedBatch;
      return next.length > CONSOLE_LOG_CONFIG.maxLines
        ? next.slice(-CONSOLE_LOG_CONFIG.maxLines)
        : next;
    });
  }, []);

  // SSE subscription
  useEffect(() => {
    const es = new EventSource("/api/translator/console-logs/stream");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    es.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === "init") {
        const initList = (msg.logs || []).slice(-CONSOLE_LOG_CONFIG.maxLines);
        const parsed = initList.map((entry) => parseLogEntry(entry, fallbackIdRef.current++));
        pausedQueueRef.current = [];
        setQueuedCount(0);
        setLogs(parsed);
      } else if (msg.type === "line" && msg.line) {
        appendParsed([msg.line]);
      } else if (msg.type === "lines" && Array.isArray(msg.lines)) {
        appendParsed(msg.lines);
      } else if (msg.type === "clear") {
        pausedQueueRef.current = [];
        setQueuedCount(0);
        setLogs([]);
        setSelectedId(null);
      }
    };

    return () => es.close();
  }, [appendParsed]);

  // Measure viewport height for virtualization
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setViewportHeight(entry.contentRect.height);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Close download menu on outside click
  useEffect(() => {
    if (!downloadMenuOpen) return;
    const onDown = (e) => {
      if (downloadMenuRef.current && !downloadMenuRef.current.contains(e.target)) {
        setDownloadMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [downloadMenuOpen]);

  // Compile search matcher once
  const { matcher, highlightRegex, error: regexError } = useMemo(
    () => compileQueryMatcher(deferredSearch, { useRegex, caseSensitive }),
    [deferredSearch, useRegex, caseSensitive]
  );

  // Facets & counts computed in a single pass
  const facets = useMemo(() => {
    const levels = { error: 0, warn: 0, info: 0, debug: 0 };
    const ctxCounts = new Map();
    const sessionCounts = new Map();
    let modelCalls = 0;

    for (let i = 0; i < logs.length; i++) {
      const e = logs[i];
      levels[e.normLevel] = (levels[e.normLevel] || 0) + 1;
      if (e.isModelCall) modelCalls++;
      if (e.context) ctxCounts.set(e.context, (ctxCounts.get(e.context) || 0) + 1);
      if (e.sessionDot) sessionCounts.set(e.sessionDot, (sessionCounts.get(e.sessionDot) || 0) + 1);
    }

    const contexts = [...ctxCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 18)
      .map(([name, count]) => ({ name, count }));

    const sessions = [...sessionCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([dot, count]) => ({ dot, count }));

    return {
      levels,
      issues: levels.error + levels.warn,
      modelCalls,
      contexts,
      sessions,
    };
  }, [logs]);

  // Filtered entries (sub-millisecond)
  const filtered = useMemo(
    () =>
      filterParsedLogs(logs, {
        focus,
        levels: selectedLevels,
        context: contextFilter,
        sessionDot: sessionFilter,
        matcher,
      }),
    [logs, focus, selectedLevels, contextFilter, sessionFilter, matcher]
  );

  // Selected entry (lookup in filtered first, fallback to full buffer so nearby-context clicks work!)
  const selectedEntry = useMemo(() => {
    if (selectedId == null) return null;
    return filtered.find((e) => e.id === selectedId) || logs.find((e) => e.id === selectedId) || null;
  }, [selectedId, filtered, logs]);

  // Auto-follow bottom on new logs
  useEffect(() => {
    if (!autoFollow || paused) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [filtered.length, autoFollow, paused]);

  // Keyboard shortcuts: "/" to search, Escape to clear/blur, ↑/↓ to navigate rows
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName;
      const isInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable;

      if (e.key === "/" && !isInput && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === "Escape") {
        if (downloadMenuOpen) {
          setDownloadMenuOpen(false);
          return;
        }
        if (isInput && e.target === searchInputRef.current) {
          if (search) setSearch("");
          else searchInputRef.current?.blur();
        }
        return;
      }

      if (!isInput && (e.key === "ArrowDown" || e.key === "ArrowUp") && filtered.length > 0) {
        e.preventDefault();
        const curIdx = filtered.findIndex((item) => item.id === selectedId);
        let nextIdx;
        if (curIdx === -1) {
          nextIdx = e.key === "ArrowDown" ? 0 : filtered.length - 1;
        } else {
          nextIdx = e.key === "ArrowDown"
            ? Math.min(filtered.length - 1, curIdx + 1)
            : Math.max(0, curIdx - 1);
        }
        const nextEntry = filtered[nextIdx];
        if (nextEntry) {
          setSelectedId(nextEntry.id);
          const el = scrollRef.current;
          if (el) {
            const rowTop = nextIdx * ROW_HEIGHT;
            const rowBottom = rowTop + ROW_HEIGHT;
            if (rowTop < el.scrollTop) el.scrollTop = rowTop;
            else if (rowBottom > el.scrollTop + el.clientHeight) el.scrollTop = rowBottom - el.clientHeight;
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filtered, selectedId, search, downloadMenuOpen]);

  const handleScroll = useCallback((e) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoFollow(distFromBottom <= 48);
  }, []);

  const handleJumpToLatest = () => {
    if (paused) handleTogglePause();
    setAutoFollow(true);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const handleTogglePause = () => {
    setPaused((wasPaused) => {
      if (wasPaused) {
        const queued = pausedQueueRef.current.splice(0, pausedQueueRef.current.length);
        setQueuedCount(0);
        if (queued.length) {
          setLogs((prev) => {
            const next = [...prev, ...queued];
            return next.length > CONSOLE_LOG_CONFIG.maxLines
              ? next.slice(-CONSOLE_LOG_CONFIG.maxLines)
              : next;
          });
        }
        return false;
      }
      return true;
    });
  };

  const handleClear = async () => {
    try {
      await fetch("/api/translator/console-logs", { method: "DELETE" });
    } catch (err) {
      console.error("Failed to clear console logs:", err);
    }
  };

  const toggleLevel = (lvl) => {
    setSelectedLevels((prev) => {
      const next = new Set(prev);
      if (next.has(lvl)) next.delete(lvl);
      else next.add(lvl);
      return next;
    });
  };

  const clearAllFilters = () => {
    setFocus("all");
    setSearch("");
    setUseRegex(false);
    setCaseSensitive(false);
    setSelectedLevels(new Set());
    setContextFilter("");
    setSessionFilter("");
  };

  const hasActiveFilters =
    focus !== "all" ||
    Boolean(search.trim()) ||
    selectedLevels.size > 0 ||
    Boolean(contextFilter) ||
    Boolean(sessionFilter);

  const trayFilterCount =
    selectedLevels.size + (contextFilter ? 1 : 0) + (sessionFilter ? 1 : 0);

  const handleDownload = (scope, format) => {
    const source = scope === "all" ? logs : filtered;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const suffix = scope === "filtered" && hasActiveFilters ? "-filtered" : "";
    const ext = format === "jsonl" ? "jsonl" : "log";
    const mime = format === "jsonl" ? "application/x-ndjson;charset=utf-8" : "text/plain;charset=utf-8";
    const content = buildDownloadContent(source, format);
    triggerBlobDownload(content, `9router-console-${stamp}${suffix}.${ext}`, mime);
    setDownloadMenuOpen(false);
  };

  // Virtual window slice
  const totalHeight = filtered.length * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(filtered.length, startIndex + visibleCount);
  const visibleSlice = filtered.slice(startIndex, endIndex);
  const offsetY = startIndex * ROW_HEIGHT;

  const focusOptions = useMemo(
    () => [
      { value: "all", label: "All" },
      { value: "model", label: `Model calls (${facets.modelCalls})` },
      { value: "issues", label: `Issues (${facets.issues})` },
    ],
    [facets.modelCalls, facets.issues]
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SplitTableCard
        inspectorOpen={inspectorOpen}
        toolbar={
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {/* Live connection pill */}
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-black/[0.03] px-2.5 py-1 text-[11px] font-medium text-text-muted dark:bg-white/[0.05]"
                title={connected ? "Streaming live via SSE" : "Reconnecting to log stream…"}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    connected
                      ? paused
                        ? "bg-amber-500"
                        : "bg-emerald-500 animate-pulse"
                      : "bg-red-500"
                  )}
                />
                {connected ? (paused ? "Paused" : "Live") : "Offline"}
                <CountPill className="ml-0.5 px-1.5 py-0 text-[10px]">
                  {filtered.length === logs.length
                    ? logs.length
                    : `${filtered.length} / ${logs.length}`}
                </CountPill>
              </span>

              {/* Quick focus tabs */}
              <SegmentedControl
                options={focusOptions}
                value={focus}
                onChange={setFocus}
                size="sm"
                ariaLabel="Log focus"
              />

              {/* Fast search input + Regex / Case toggles */}
              <div className="flex min-w-0 items-center gap-1">
                <div className="relative inline-flex w-full sm:w-[230px] items-center">
                  <span
                    aria-hidden="true"
                    className="material-symbols-outlined pointer-events-none absolute left-2.5 text-[15px] text-text-subtle"
                  >
                    search
                  </span>
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter logs… (press /)"
                    aria-label="Filter console logs"
                    className={cn(
                      "h-8 w-full rounded-full lg-inset pl-8 pr-7 text-xs text-text-main placeholder:text-text-subtle",
                      "focus:outline-none focus:ring-2 focus:ring-primary/25",
                      regexError && "ring-2 ring-danger/50"
                    )}
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      aria-label="Clear search"
                      className="absolute right-2 inline-flex size-4 items-center justify-center rounded-full text-text-subtle transition-colors hover:bg-surface-2 hover:text-text-main"
                    >
                      <span className="material-symbols-outlined text-[13px]">close</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setUseRegex((v) => !v)}
                  title="Toggle Regular Expression search"
                  aria-pressed={useRegex}
                  className={cn(
                    "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] font-semibold transition-colors",
                    useRegex
                      ? "border-primary/40 bg-primary/12 text-brand-700 dark:text-brand-300"
                      : "border-border lg-inset text-text-muted hover:text-text-main"
                  )}
                >
                  .*
                </button>
                <button
                  type="button"
                  onClick={() => setCaseSensitive((v) => !v)}
                  title="Toggle Case-Sensitive search"
                  aria-pressed={caseSensitive}
                  className={cn(
                    "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] font-semibold transition-colors",
                    caseSensitive
                      ? "border-primary/40 bg-primary/12 text-brand-700 dark:text-brand-300"
                      : "border-border lg-inset text-text-muted hover:text-text-main"
                  )}
                >
                  Aa
                </button>
              </div>
            </div>

            {/* Right controls */}
            <div className="flex flex-wrap items-center gap-1.5">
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

              {hasActiveFilters && (
                <FilterPillChip onClick={clearAllFilters} icon="close" title="Reset all filters">
                  Reset
                </FilterPillChip>
              )}

              <FilterPillChip
                active={paused}
                onClick={handleTogglePause}
                icon={paused ? "play_arrow" : "pause"}
                title={paused ? "Resume live log stream" : "Pause live updates while inspecting"}
              >
                {paused ? (queuedCount > 0 ? `Resume (+${queuedCount})` : "Resume") : "Pause"}
              </FilterPillChip>

              {/* Download menu */}
              <div className="relative" ref={downloadMenuRef}>
                <FilterPillChip
                  active={downloadMenuOpen}
                  onClick={() => setDownloadMenuOpen((o) => !o)}
                  icon="download"
                  disabled={logs.length === 0}
                  title="Download logs (.log or .jsonl)"
                >
                  Download
                </FilterPillChip>
                {downloadMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-9 z-30 w-52 overflow-hidden rounded-[14px] border border-border bg-surface p-1 shadow-lg dark:bg-[#262626]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleDownload("filtered", "log")}
                      disabled={filtered.length === 0}
                      className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-xs text-text-main transition-colors hover:bg-black/[0.04] disabled:opacity-40 dark:hover:bg-white/[0.06]"
                    >
                      <span>{hasActiveFilters ? "Filtered (.log)" : "Current (.log)"}</span>
                      <span className="font-mono text-[10.5px] text-text-muted">{filtered.length}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleDownload("filtered", "jsonl")}
                      disabled={filtered.length === 0}
                      className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-xs text-text-main transition-colors hover:bg-black/[0.04] disabled:opacity-40 dark:hover:bg-white/[0.06]"
                    >
                      <span>{hasActiveFilters ? "Filtered (.jsonl)" : "Current (.jsonl)"}</span>
                      <span className="font-mono text-[10.5px] text-text-muted">{filtered.length}</span>
                    </button>
                    {hasActiveFilters && (
                      <>
                        <div className="my-1 border-t border-border-subtle" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleDownload("all", "log")}
                          className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-xs text-text-main transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        >
                          <span>All buffered (.log)</span>
                          <span className="font-mono text-[10.5px] text-text-muted">{logs.length}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleDownload("all", "jsonl")}
                          className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-xs text-text-main transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        >
                          <span>All buffered (.jsonl)</span>
                          <span className="font-mono text-[10.5px] text-text-muted">{logs.length}</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <FilterPillChip
                onClick={handleClear}
                icon="delete"
                disabled={logs.length === 0}
                title="Clear server log buffer"
              >
                Clear
              </FilterPillChip>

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
          (showFilters || trayFilterCount > 0 || regexError) && (
            <div className="flex w-full flex-col gap-2">
              {regexError && (
                <div className="text-[11px] font-medium text-danger">
                  Regex error: {regexError}
                </div>
              )}

              {/* Levels + Session dots */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] font-medium text-text-muted">Levels</span>
                {LEVEL_ORDER.map((lvl) => {
                  const meta = LEVEL_META[lvl];
                  const active = selectedLevels.has(lvl);
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => toggleLevel(lvl)}
                      className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
                        active
                          ? "border-primary/40 bg-primary/12 text-brand-700 dark:text-brand-300"
                          : "border-border lg-inset text-text-muted hover:text-text-main"
                      )}
                    >
                      <span className={cn("size-1.5 rounded-full", meta.dot)} />
                      {meta.label}
                      <span className="font-mono text-[10px] opacity-75">{facets.levels[lvl] || 0}</span>
                    </button>
                  );
                })}

                {facets.sessions.length > 0 && (
                  <>
                    <span className="ml-2 mr-1 text-[11px] font-medium text-text-muted">Sessions</span>
                    {facets.sessions.map(({ dot, count }) => {
                      const active = sessionFilter === dot;
                      return (
                        <button
                          key={dot}
                          type="button"
                          onClick={() => setSessionFilter(active ? "" : dot)}
                          className={cn(
                            "inline-flex h-7 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors",
                            active
                              ? "border-primary/40 bg-primary/12 text-brand-700 dark:text-brand-300"
                              : "border-border lg-inset text-text-muted hover:text-text-main"
                          )}
                          title={`Filter session ${dot}`}
                        >
                          <span>{dot}</span>
                          <span className="font-mono text-[10px] opacity-75">{count}</span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>

              {/* Dynamic Context / Tag chips */}
              {facets.contexts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] font-medium text-text-muted">Tags</span>
                  {facets.contexts.map(({ name, count }) => {
                    const active = contextFilter === name;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setContextFilter(active ? "" : name)}
                        className={cn(
                          "inline-flex h-6 items-center gap-1 rounded-full border px-2 font-mono text-[10.5px] transition-colors",
                          active
                            ? "border-primary/40 bg-primary/12 font-semibold text-brand-700 dark:text-brand-300"
                            : "border-border lg-inset text-text-muted hover:text-text-main"
                        )}
                      >
                        <span>{name}</span>
                        <span className="opacity-65">{count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )
        }
        list={
          <div className="relative">
            <div
              ref={scrollRef}
              role="log"
              aria-live="off"
              onScroll={handleScroll}
              className="h-[calc(100dvh-16.5rem)] min-h-[360px] overflow-y-auto bg-bg/40 font-mono text-[12px] dark:bg-[#171717]"
            >
              {filtered.length === 0 ? (
                <EmptyState
                  message={
                    logs.length === 0
                      ? "No console logs yet. Server activity and model calls will stream here live."
                      : "No log lines match your current filters."
                  }
                />
              ) : (
                <div style={{ height: totalHeight, position: "relative" }}>
                  <div
                    style={{
                      transform: `translateY(${offsetY}px)`,
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                    }}
                  >
                    {visibleSlice.map((entry) => {
                      const meta = LEVEL_META[entry.normLevel] || LEVEL_META.info;
                      const isSelected = selectedEntry?.id === entry.id;
                      return (
                        <div
                          key={entry.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setSelectedId(entry.id);
                            if (!inspectorOpen) setInspectorOpen(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedId(entry.id);
                              if (!inspectorOpen) setInspectorOpen(true);
                            }
                          }}
                          style={{ height: ROW_HEIGHT }}
                          className={cn(
                            "flex cursor-pointer items-center gap-2 border-b border-border-subtle/50 px-3 text-[11.5px] leading-none transition-colors select-text",
                            meta.rowTint,
                            isSelected
                              ? "bg-primary/[0.11] shadow-[inset_3px_0_0_var(--color-primary)] dark:bg-primary/[0.18]"
                              : "hover:bg-black/[0.035] dark:hover:bg-white/[0.045]"
                          )}
                        >
                          {/* Timestamp */}
                          <span className="w-[58px] shrink-0 tabular-nums text-[10.5px] text-text-subtle">
                            {entry.time || "—"}
                          </span>

                          {/* Level dot + label */}
                          <span className="inline-flex w-[42px] shrink-0 items-center gap-1 text-[10px] font-semibold tracking-tight">
                            <span className={cn("size-1.5 shrink-0 rounded-full", meta.dot)} />
                            <span className={meta.text}>{meta.label}</span>
                          </span>

                          {/* Optional session dot */}
                          {entry.sessionDot && (
                            <span
                              className="shrink-0 text-[11px]"
                              title={`Session ${entry.sessionDot}`}
                            >
                              {entry.sessionDot}
                            </span>
                          )}

                          {/* Optional context tag pill */}
                          {entry.context && (
                            <span className="shrink-0 rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                              {entry.context}
                            </span>
                          )}

                          {/* Optional HTTP status pill */}
                          {entry.statusHint && (
                            <span
                              className={cn(
                                "shrink-0 rounded px-1 py-0.5 text-[10px] font-semibold tabular-nums",
                                entry.statusHint >= 500
                                  ? "bg-red-500/15 text-red-700 dark:text-red-300"
                                  : entry.statusHint >= 400
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                    : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                              )}
                            >
                              {entry.statusHint}
                            </span>
                          )}

                          {/* Message */}
                          <span className={cn("min-w-0 flex-1 truncate", meta.text)}>
                            {entry.symbol && <span className="mr-1 opacity-90">{entry.symbol}</span>}
                            <HighlightedText
                              text={entry.message || entry.raw}
                              regex={highlightRegex}
                            />
                          </span>

                          {/* Optional latency badge */}
                          {entry.durationHint != null && (
                            <span className="shrink-0 tabular-nums text-[10.5px] text-text-subtle">
                              {entry.durationHint}ms
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Floating "Jump to latest" pill when scrolled up or paused */}
            {(!autoFollow || paused) && filtered.length > 0 && (
              <button
                type="button"
                onClick={handleJumpToLatest}
                className="absolute bottom-3 right-4 z-10 inline-flex h-8 items-center gap-1.5 rounded-full border border-primary/35 bg-surface/95 px-3 text-xs font-semibold text-brand-700 shadow-md backdrop-blur-md transition-colors hover:bg-primary hover:text-white dark:bg-[#262626]/95 dark:text-brand-300"
              >
                <span aria-hidden="true" className="material-symbols-outlined text-[15px]">
                  vertical_align_bottom
                </span>
                {paused && queuedCount > 0 ? `Jump to latest (+${queuedCount})` : "Jump to latest"}
              </button>
            )}
          </div>
        }
        inspector={
          <LogInspector
            entry={selectedEntry}
            allLogs={logs}
            onSelectId={setSelectedId}
            onFilterContext={(ctx) => {
              setContextFilter((prev) => (prev === ctx ? "" : ctx));
              setShowFilters(true);
            }}
            onFilterModel={(model) => {
              setSearch(model);
              setUseRegex(false);
            }}
            onFilterSession={(dot) => {
              setSessionFilter((prev) => (prev === dot ? "" : dot));
              setShowFilters(true);
            }}
          />
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[11px] text-text-subtle">
            <span>
              Buffer holds up to {CONSOLE_LOG_CONFIG.maxLines.toLocaleString()} live server lines · Virtualized for instant filtering
            </span>
            <span className="hidden sm:inline font-mono text-[10.5px]">
              / search · ↑↓ navigate · Esc clear
            </span>
          </div>
        }
      />
    </div>
  );
}
