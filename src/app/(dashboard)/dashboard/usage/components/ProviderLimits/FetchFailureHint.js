"use client";

function formatWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * Inline "last failure" line under a usage message, with a link to the log.
 * @param {{ failure: { at?: string, step?: string, status?: number|null, error?: string|null } | null, onOpen: () => void }} props
 */
export default function FetchFailureHint({ failure, onOpen }) {
  const parts = [];
  if (failure) {
    if (failure.step) parts.push(failure.step);
    if (typeof failure.status === "number") parts.push(`HTTP ${failure.status}`);
    else if (failure.error) parts.push(failure.error.length > 60 ? `${failure.error.slice(0, 60)}…` : failure.error);
    const when = formatWhen(failure.at);
    if (when) parts.push(when);
  }
  return (
    <p className="mt-1 text-[10px] text-text-muted">
      {parts.length > 0 && (
        <span className="text-amber-600 dark:text-amber-500" title={failure?.error || undefined}>
          Last failure: {parts.join(" · ")}
          {" · "}
        </span>
      )}
      <button
        type="button"
        onClick={onOpen}
        className="underline decoration-dotted underline-offset-2 hover:text-primary"
      >
        View fetch log
      </button>
    </p>
  );
}
