"use client";

import { cn } from "@/shared/utils/cn";

const STATUS_TONES = {
  success: {
    pill: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
    dot: "bg-emerald-500",
  },
  warning: {
    pill: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25",
    dot: "bg-amber-500",
  },
  error: {
    pill: "bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/20",
    dot: "bg-red-500",
  },
  neutral: {
    pill: "bg-surface-2 text-text-muted border-border",
    dot: "bg-text-subtle",
  },
  primary: {
    pill: "bg-primary/12 text-brand-700 dark:text-brand-300 border-primary/25",
    dot: "bg-primary",
  },
};

export function StatusPill({ tone = "neutral", dot = true, children, className, title }) {
  const style = STATUS_TONES[tone] || STATUS_TONES.neutral;
  return (
    <span
      title={title}
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums",
        style.pill,
        className
      )}
    >
      {dot && <span className={cn("size-1.5 shrink-0 rounded-full", style.dot)} />}
      {children}
    </span>
  );
}

export function CountPill({ children, className }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border border-border-subtle bg-black/[0.04] px-2 py-0.5 text-[11px] font-medium tabular-nums text-text-muted dark:bg-white/[0.06]",
        className
      )}
    >
      {children}
    </span>
  );
}

export function FilterPillInput({ value, onChange, onKeyDown, onBlur, placeholder, className, inputClassName, ariaLabel, id }) {
  return (
    <div className={cn("relative inline-flex min-w-0 items-center", className)}>
      <span
        aria-hidden="true"
        className="material-symbols-outlined pointer-events-none absolute left-2.5 text-[15px] text-text-subtle"
      >
        search
      </span>
      <input
        id={id}
        aria-label={ariaLabel || placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        placeholder={placeholder}
        className={cn(
          "h-8 w-full rounded-full lg-inset pl-8 pr-7 text-xs text-text-main placeholder:text-text-subtle",
          "focus:outline-none focus:ring-2 focus:ring-primary/25",
          inputClassName
        )}
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-2 inline-flex size-4 items-center justify-center rounded-full text-text-subtle transition-colors hover:bg-surface-2 hover:text-text-main"
        >
          <span className="material-symbols-outlined text-[13px]">close</span>
        </button>
      ) : null}
    </div>
  );
}

export function FilterPillSelect({ label, value, options = [], onChange, allLabel, className, id }) {
  const normalized = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  return (
    <select
      id={id}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "h-8 max-w-[180px] cursor-pointer rounded-full lg-inset pl-3 pr-7 text-xs text-text-main",
        "focus:outline-none focus:ring-2 focus:ring-primary/25",
        className
      )}
      style={{ colorScheme: "auto" }}
    >
      <option value="">{allLabel || `${label}: All`}</option>
      {normalized.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

export function FilterPillChip({ active, children, onClick, title, icon, className, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-45",
        active
          ? "border-primary/40 bg-primary/12 text-brand-700 dark:text-brand-300"
          : "border-border lg-inset text-text-muted hover:text-text-main",
        className
      )}
    >
      {icon && <span aria-hidden="true" className="material-symbols-outlined text-[14px]">{icon}</span>}
      {children}
    </button>
  );
}

export function SplitTableCard({
  toolbar,
  filterTray,
  list,
  inspector,
  inspectorOpen = true,
  footer,
  loadingDim = false,
  className,
}) {
  return (
    <div
      className={cn(
        "lg-surface flex min-w-0 flex-col overflow-hidden rounded-[18px] transition-opacity",
        loadingDim && "opacity-75",
        className
      )}
    >
      {toolbar && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
          {toolbar}
        </div>
      )}

      {filterTray && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-bg-alt/65 px-4 py-2.5 dark:bg-black/20">
          {filterTray}
        </div>
      )}

      <div
        className={cn(
          "grid min-w-0",
          inspectorOpen && inspector ? "grid-cols-1 lg:grid-cols-[minmax(0,1fr)_344px]" : "grid-cols-1"
        )}
      >
        <div className="min-w-0">{list}</div>
        {inspectorOpen && inspector && (
          <aside className="min-w-0 border-t border-border bg-bg-alt/60 dark:bg-black/20 lg:border-l lg:border-t-0">
            {inspector}
          </aside>
        )}
      </div>

      {footer && (
        <div className="border-t border-border-subtle">{footer}</div>
      )}
    </div>
  );
}

export function SplitTableScroll({ children, maxHeightClass = "max-h-[460px]", className }) {
  return (
    <div className={cn("overflow-y-auto px-2 pb-2", maxHeightClass, className)}>
      {children}
    </div>
  );
}

export function SplitTableHeader({ children, className, style }) {
  return (
    <div
      className={cn(
        "sticky top-0 z-10 -mx-2 mb-1 grid items-center gap-2.5 border-b border-border-subtle px-5 py-2",
        "bg-white/92 text-[11px] font-medium text-text-muted backdrop-blur-md dark:bg-[#262626]/92",
        "select-none",
        className
      )}
      style={style}
    >
      {children}
    </div>
  );
}

export function SplitTableRow({ selected, onClick, onDoubleClick, children, className, style }) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={Boolean(selected)}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick?.(e);
        }
      }}
      className={cn(
        "grid cursor-pointer items-center gap-2.5 rounded-[12px] px-3 py-2 text-xs transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        selected
          ? "bg-primary/[0.09] shadow-[inset_3px_0_0_var(--color-primary)] dark:bg-primary/[0.14]"
          : "hover:bg-black/[0.035] dark:hover:bg-white/[0.045]",
        className
      )}
      style={style}
    >
      {children}
    </div>
  );
}

export function InspectorPane({ children, maxHeightClass = "max-h-[460px]", className }) {
  return (
    <div className={cn("flex flex-col gap-3 overflow-y-auto p-3.5 text-xs", maxHeightClass, className)}>
      {children}
    </div>
  );
}

export function InspectorHeader({ title, subtitle, right, monoTitle = false }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-border-subtle pb-2.5">
      <div className="min-w-0">
        <div
          className={cn("truncate text-[13px] font-semibold text-text-main", monoTitle && "font-mono")}
          title={typeof title === "string" ? title : undefined}
        >
          {title}
        </div>
        {subtitle && (
          <div
            className="mt-0.5 truncate font-mono text-[11px] text-text-muted"
            title={typeof subtitle === "string" ? subtitle : undefined}
          >
            {subtitle}
          </div>
        )}
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  );
}

export function InspectorSection({ children, className }) {
  return (
    <div className={cn("flex flex-col gap-1.5 rounded-[12px] lg-inset p-2.5", className)}>
      {children}
    </div>
  );
}

export function InspectorKV({ label, value, mono = false, valueClassName, title }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="shrink-0 text-[11px] text-text-muted">{label}</span>
      <span
        className={cn(
          "min-w-0 truncate text-right font-medium tabular-nums text-text-main",
          mono && "font-mono",
          valueClassName
        )}
        title={title ?? (typeof value === "string" ? value : undefined)}
      >
        {value}
      </span>
    </div>
  );
}

export function TokenRatioBar({ prompt = 0, cached = 0, output = 0, label, rightText, formatNum }) {
  const fmt = formatNum || ((n) => new Intl.NumberFormat().format(n || 0));
  const safePrompt = Math.max(0, prompt || 0);
  const safeCached = Math.min(safePrompt, Math.max(0, cached || 0));
  const uncachedPrompt = Math.max(0, safePrompt - safeCached);
  const safeOutput = Math.max(0, output || 0);
  const total = safePrompt + safeOutput;

  const cachePct = total ? Math.round((safeCached / total) * 100) : 0;
  const promptPct = total ? Math.round((uncachedPrompt / total) * 100) : 0;
  const outputPct = total ? Math.max(safeOutput > 0 ? 2 : 0, 100 - cachePct - promptPct) : 0;

  return (
    <InspectorSection className="gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] text-text-muted">{label || `Tokens (${fmt(total)})`}</span>
        <span className="text-right text-[11px] font-medium tabular-nums text-text-main">
          {rightText || `${fmt(safePrompt)} in / ${fmt(safeOutput)} out`}
        </span>
      </div>
      {total > 0 ? (
        <>
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
            {safeCached > 0 && (
              <span
                className="h-full bg-emerald-500"
                style={{ width: `${cachePct}%` }}
                title={`Cached: ${fmt(safeCached)}`}
              />
            )}
            {uncachedPrompt > 0 && (
              <span
                className="h-full bg-primary"
                style={{ width: `${promptPct}%` }}
                title={`Prompt: ${fmt(uncachedPrompt)}`}
              />
            )}
            {safeOutput > 0 && (
              <span
                className="h-full bg-blue-400"
                style={{ width: `${outputPct}%` }}
                title={`Output: ${fmt(safeOutput)}`}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[10.5px] tabular-nums text-text-muted">
            <span className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              Cache {fmt(safeCached)}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-primary" />
              Prompt {fmt(uncachedPrompt)}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-blue-400" />
              Out {fmt(safeOutput)}
            </span>
          </div>
        </>
      ) : (
        <span className="text-[11px] text-text-subtle">No token counts recorded</span>
      )}
    </InspectorSection>
  );
}

export function ShareBar({ pct = 0, className }) {
  const clamped = Math.max(0, Math.min(100, pct || 0));
  return (
    <div className={cn("h-1 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.09]", className)}>
      <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function EmptyState({ message, loading = false }) {
  return (
    <div className="flex items-center justify-center gap-2 px-4 py-12 text-center text-sm text-text-muted">
      {loading && (
        <span aria-hidden="true" className="material-symbols-outlined animate-spin text-[18px]">
          progress_activity
        </span>
      )}
      <span>{message}</span>
    </div>
  );
}
