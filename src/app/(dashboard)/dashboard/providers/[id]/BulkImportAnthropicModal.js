"use client";

import { useMemo, useState } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";
import { classifyAnthropicKey, maskKey, parseImportText } from "@/lib/anthropicKeyImport.js";

const ENDPOINT = "/api/providers/anthropic-bulk-import";

const PLACEHOLDER = `sk-ant-oat01-...
sk-ant-oat01-..., Team laptop
sk-ant-api03-..., Console key`;

const PROVIDER_LABEL = { claude: "Claude Code", anthropic: "Anthropic" };

function StatusCell({ row }) {
  const v = row.validation;
  if (row.status === "imported") {
    return <span className="text-green-500">{row.forced ? translate("Imported (forced)") : translate("Imported")}</span>;
  }
  if (row.status === "failed" || row.status === "skipped") {
    return <span className="text-red-400">{row.status === "skipped" ? translate("Skipped") : translate("Failed")}: {row.error}</span>;
  }
  if (row.status === "rejected") return <span className="text-red-400">{row.error}</span>;
  if (row.status === "duplicate") return <span className="text-yellow-500">{translate("Duplicate")}: {row.error}</span>;
  if (!v) return <span className="text-text-muted">{translate("Not validated")}</span>;
  if (v.valid) return <span className="text-green-500">{translate("Valid")}</span>;
  return (
    <span className="text-red-400">
      {translate("Invalid")}{v.status ? ` (${v.status})` : ""}: {v.error}
    </span>
  );
}

StatusCell.propTypes = { row: PropTypes.object.isRequired };

export default function BulkImportAnthropicModal({ isOpen, onClose, onSuccess }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(null); // "validate" | "import" | null
  const [error, setError] = useState("");
  const [result, setResult] = useState(null); // server rows from validate/import
  const [phase, setPhase] = useState("edit"); // edit | validated | imported
  const [force, setForce] = useState(() => new Set());

  // Local preview (no network): classification only, dedupe/naming is done server-side.
  const preview = useMemo(
    () => parseImportText(text).map((e, index) => {
      const c = classifyAnthropicKey(e.key);
      return { index, line: e.line, masked: maskKey(c.key), name: e.name, ...(c.ok ? { provider: c.provider, label: c.label } : { error: c.error }) };
    }),
    [text]
  );

  const reset = () => {
    setText("");
    setError("");
    setResult(null);
    setPhase("edit");
    setForce(new Set());
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const call = async (action) => {
    setError("");
    setBusy(action);
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, text, force: [...force] }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.error || `Request failed: ${res.status}`);
        return;
      }
      setResult(data);
      if (action === "validate") {
        setPhase("validated");
      } else {
        setPhase("imported");
        if (data?.summary?.imported > 0 && typeof onSuccess === "function") onSuccess();
      }
    } catch (err) {
      setError(err?.message || translate("Request failed"));
    } finally {
      setBusy(null);
    }
  };

  const onTextChange = (value) => {
    setText(value);
    if (phase !== "edit") {
      setResult(null);
      setPhase("edit");
      setForce(new Set());
    }
  };

  const toggleForce = (index) => {
    setForce((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const rows = result?.rows || null;
  const importable = rows
    ? rows.filter((r) => r.status === "ready" && (r.validation?.valid || force.has(r.index))).length
    : 0;
  const summary = result?.summary;

  return (
    <Modal isOpen={isOpen} title={translate("Bulk Add Claude / Anthropic Keys")} onClose={handleClose} size="full">
      <div className="flex flex-col gap-4">
        <p className="text-xs text-text-muted">
          {translate("One key per line, optionally followed by a comma and a name. sk-ant-oat… tokens go to Claude Code; sk-ant-api…/usr…/svc… keys go to Anthropic. Each key is tested against Anthropic before it is saved.")}
        </p>

        <textarea
          className="w-full rounded border border-accent/30 bg-sidebar p-2 text-sm font-mono resize-y min-h-[140px] focus:outline-none focus:ring-1 focus:ring-primary"
          placeholder={PLACEHOLDER}
          value={text}
          onChange={(e) => onTextChange(e.target.value)}
          disabled={!!busy || phase === "imported"}
          spellCheck={false}
          autoComplete="off"
        />

        {error && <p className="text-xs text-red-500 break-words">{error}</p>}

        {summary && (
          <div className="text-xs text-text-muted flex flex-wrap gap-3">
            <span>{translate("Total")}: {summary.total}</span>
            {phase === "validated" && <span>{translate("Valid")}: {summary.valid}</span>}
            {phase === "validated" && <span>{translate("Invalid")}: {summary.invalid}</span>}
            {phase === "imported" && <span className="text-green-500">{translate("Imported")}: {summary.imported}</span>}
            {phase === "imported" && summary.skipped > 0 && <span>{translate("Skipped")}: {summary.skipped}</span>}
            {phase === "imported" && summary.failed > 0 && <span className="text-red-400">{translate("Failed")}: {summary.failed}</span>}
            <span>{translate("Rejected")}: {summary.rejected}</span>
            <span>{translate("Duplicate")}: {summary.duplicate}</span>
          </div>
        )}

        {(rows || preview.length > 0) && (
          <div className="max-h-72 overflow-auto rounded border border-accent/20">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-sidebar text-text-muted">
                <tr>
                  <th className="p-1.5 text-left">#</th>
                  <th className="p-1.5 text-left">{translate("Key")}</th>
                  <th className="p-1.5 text-left">{translate("Provider")}</th>
                  <th className="p-1.5 text-left">{translate("Name")}</th>
                  <th className="p-1.5 text-left">{translate("Result")}</th>
                  {phase === "validated" && <th className="p-1.5 text-left">{translate("Force")}</th>}
                </tr>
              </thead>
              <tbody>
                {(rows || preview).map((r) => (
                  <tr key={r.index} className="border-t border-accent/10 align-top">
                    <td className="p-1.5 text-text-muted">{r.line}</td>
                    <td className="p-1.5 font-mono whitespace-nowrap">{r.masked || "—"}</td>
                    <td className="p-1.5 whitespace-nowrap">{r.provider ? PROVIDER_LABEL[r.provider] : "—"}</td>
                    <td className="p-1.5">{r.name || (rows ? "—" : <span className="text-text-muted">{translate("auto")}</span>)}</td>
                    <td className="p-1.5 break-words">
                      {rows ? <StatusCell row={r} /> : r.error
                        ? <span className="text-red-400">{r.error}</span>
                        : <span className="text-text-muted">{r.label}</span>}
                    </td>
                    {phase === "validated" && (
                      <td className="p-1.5">
                        {r.status === "ready" && r.validation && !r.validation.valid && (
                          <label className="flex items-center gap-1 cursor-pointer" title={translate("Import even though validation failed (e.g. rate-limited right now)")}>
                            <input type="checkbox" checked={force.has(r.index)} onChange={() => toggleForce(r.index)} />
                            {translate("Import anyway")}
                          </label>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex gap-2">
          {phase === "edit" && (
            <Button onClick={() => call("validate")} fullWidth disabled={!!busy || preview.length === 0}>
              {busy === "validate" ? translate("Validating...") : translate("Validate")}
            </Button>
          )}
          {phase === "validated" && (
            <Button onClick={() => call("import")} fullWidth disabled={!!busy || importable === 0}>
              {busy === "import" ? translate("Importing...") : `${translate("Import")} ${importable}`}
            </Button>
          )}
          {phase === "imported" && (
            <Button onClick={reset} fullWidth variant="secondary">
              {translate("Import more")}
            </Button>
          )}
          <Button onClick={handleClose} variant="ghost" fullWidth disabled={!!busy}>
            {translate("Close")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

BulkImportAnthropicModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSuccess: PropTypes.func,
};
