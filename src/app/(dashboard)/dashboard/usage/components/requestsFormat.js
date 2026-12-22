// Shared formatting helpers for the Requests tab.

export const fmtNum = (n) => (n == null ? "—" : new Intl.NumberFormat().format(n));

export function fmtCompact(n) {
  if (n == null) return "—";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

export function fmtMs(ms) {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

// Absolute local datetime with milliseconds: 2026-12-17 14:32:08.412
export function fmtDateTime(iso) {
  const d = new Date(iso);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function statusClass(status) {
  if (status >= 200 && status < 300) return "2xx";
  if (status === 499) return "aborted";
  if (status >= 400 && status < 500) return "4xx";
  return "5xx";
}

export const STATUS_STYLE = {
  "2xx": { badge: "success", bar: "bg-success", label: "2xx" },
  "4xx": { badge: "warning", bar: "bg-warning", label: "4xx" },
  "5xx": { badge: "error", bar: "bg-danger", label: "5xx" },
  aborted: { badge: "neutral", bar: "bg-text-subtle", label: "Aborted" },
};
