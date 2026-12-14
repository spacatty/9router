"use client";

import PropTypes from "prop-types";
import { cn } from "@/shared/utils/cn";
import { KEY_STATE, KEY_STATE_ORDER } from "@/shared/utils/keyHealth";

// Each state carries an icon and a label, so it never relies on colour alone.
const STATE_META = {
  [KEY_STATE.VALID]: { label: "Valid", icon: "check_circle", tone: "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/40" },
  [KEY_STATE.REVOKED]: { label: "Revoked", icon: "cancel", tone: "text-red-600 dark:text-red-400 bg-red-500/10 border-red-500/40" },
  [KEY_STATE.EXPIRED]: { label: "Expired", icon: "timer_off", tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/40" },
  [KEY_STATE.FAILING]: { label: "Failing", icon: "error", tone: "text-orange-600 dark:text-orange-400 bg-orange-500/10 border-orange-500/40" },
  [KEY_STATE.LIMITED]: { label: "Limited", icon: "hourglass_top", tone: "text-blue-600 dark:text-blue-400 bg-blue-500/10 border-blue-500/40" },
  [KEY_STATE.UNVERIFIED]: { label: "Unverified", icon: "help", tone: "text-text-muted bg-black/5 dark:bg-white/5 border-black/15 dark:border-white/15" },
  [KEY_STATE.DISABLED]: { label: "Disabled", icon: "block", tone: "text-text-muted bg-black/5 dark:bg-white/5 border-black/15 dark:border-white/15" },
};

export function KeyHealthPill({ state }) {
  const meta = STATE_META[state] || STATE_META[KEY_STATE.UNVERIFIED];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide", meta.tone)}>
      <span className="material-symbols-outlined text-[12px] leading-none">{meta.icon}</span>
      {meta.label}
    </span>
  );
}

KeyHealthPill.propTypes = { state: PropTypes.string.isRequired };

// Counts per state; each tile toggles a filter on the list below.
export function KeyHealthSummary({ counts, activeFilter, onFilter, onRecheckAll, onRemoveRevoked, rechecking, recheckProgress }) {
  const states = KEY_STATE_ORDER.filter((state) => state === KEY_STATE.VALID || counts[state] > 0);
  const sorted = [KEY_STATE.VALID, ...states.filter((s) => s !== KEY_STATE.VALID)];

  return (
    <div className="mb-3 flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {sorted.map((state) => {
          const meta = STATE_META[state];
          const isOn = activeFilter === state;
          return (
            <button
              key={state}
              type="button"
              aria-pressed={isOn}
              onClick={() => onFilter(isOn ? null : state)}
              className={cn(
                "flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors",
                meta.tone,
                isOn ? "ring-2 ring-current" : "border-transparent hover:border-current"
              )}
            >
              <span className="text-xl font-bold leading-tight">{counts[state]}</span>
              <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide">
                <span className="material-symbols-outlined text-[12px] leading-none">{meta.icon}</span>
                {meta.label}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
        {activeFilter && (
          <button type="button" onClick={() => onFilter(null)} className="mr-auto text-text-muted hover:text-primary">
            Showing {STATE_META[activeFilter].label.toLowerCase()} only — clear filter
          </button>
        )}
        <button
          type="button"
          onClick={onRecheckAll}
          disabled={rechecking}
          className="flex items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1 text-text-main hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10"
        >
          <span className={cn("material-symbols-outlined text-[14px]", rechecking && "animate-spin")}>{rechecking ? "progress_activity" : "refresh"}</span>
          {rechecking ? `Rechecking ${recheckProgress}` : "Recheck all"}
        </button>
        {counts[KEY_STATE.REVOKED] > 0 && (
          <button
            type="button"
            onClick={onRemoveRevoked}
            disabled={rechecking}
            className="flex items-center gap-1 rounded-lg border border-red-500/30 px-2.5 py-1 text-red-500 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[14px]">delete</span>
            Remove revoked ({counts[KEY_STATE.REVOKED]})
          </button>
        )}
      </div>
    </div>
  );
}

KeyHealthSummary.propTypes = {
  counts: PropTypes.object.isRequired,
  activeFilter: PropTypes.string,
  onFilter: PropTypes.func.isRequired,
  onRecheckAll: PropTypes.func.isRequired,
  onRemoveRevoked: PropTypes.func.isRequired,
  rechecking: PropTypes.bool,
  recheckProgress: PropTypes.string,
};
