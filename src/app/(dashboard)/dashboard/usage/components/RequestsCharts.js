"use client";

import { cn } from "@/shared/utils/cn";
import { fmtCompact } from "./requestsFormat";

const STACK = [
  { key: "ok", color: "bg-success", label: "2xx" },
  { key: "e4", color: "bg-warning", label: "4xx" },
  { key: "e5", color: "bg-danger", label: "5xx" },
  { key: "ab", color: "bg-text-subtle", label: "Aborted" },
];

// Stacked status-per-bucket bars. Click a bucket to zoom the time filter.
export function StatusTimeline({ buckets, onPick }) {
  const max = Math.max(1, ...buckets.map((b) => b.ok + b.e4 + b.e5 + b.ab));
  return (
    <div>
      <div className="flex h-28 items-end gap-[3px]">
        {buckets.map((b) => (
          <button
            key={b.t}
            type="button"
            onClick={() => onPick?.(b)}
            title={`${b.label}\n2xx ${b.ok} · 4xx ${b.e4} · 5xx ${b.e5} · aborted ${b.ab}`}
            className="group flex h-full flex-1 flex-col-reverse rounded-[3px] overflow-hidden"
          >
            {STACK.map((s) => (
              <span
                key={s.key}
                className={cn("block w-full transition-opacity group-hover:opacity-80", s.color)}
                style={{ height: `${(b[s.key] / max) * 100}%` }}
              />
            ))}
          </button>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-[10px] text-text-subtle tabular-nums">
        {buckets.filter((_, i) => i % Math.ceil(buckets.length / 5) === 0).map((b) => (
          <span key={b.t}>{b.short}</span>
        ))}
      </div>
    </div>
  );
}

export function StatusLegend() {
  return (
    <div className="flex items-center gap-3 text-[11px] text-text-muted">
      {STACK.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className={cn("size-2 rounded-[2px]", s.color)} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

// Horizontal error-share bars per provider account.
export function ErrorBreakdown({ rows, active, onPick }) {
  return (
    <div className="flex flex-col gap-2.5">
      {rows.map((r) => {
        const errs = r.e5 + r.e4;
        const pct = r.total ? (errs / r.total) * 100 : 0;
        return (
          <button
            key={r.key}
            type="button"
            onClick={() => onPick?.(r)}
            className={cn(
              "flex flex-col gap-1 rounded-[10px] px-2 py-1.5 -mx-2 text-left transition-colors",
              "hover:bg-surface-2",
              active === r.key && "bg-surface-2"
            )}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-text-main">{r.label}</span>
              <span className="tabular-nums text-text-muted">
                <span className={cn(pct > 10 && "text-danger font-semibold")}>{pct.toFixed(1)}%</span>
                <span className="text-text-subtle"> · {errs}/{fmtCompact(r.total)}</span>
              </span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <span className="bg-danger" style={{ width: `${(r.e5 / r.total) * 100}%` }} />
              <span className="bg-warning" style={{ width: `${(r.e4 / r.total) * 100}%` }} />
            </div>
          </button>
        );
      })}
    </div>
  );
}
