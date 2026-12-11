"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Input, Modal } from "@/shared/components";

const FIELD_LABELS = {
  apiKey: "API key",
  accessToken: "OAuth access token",
  refreshToken: "OAuth refresh token",
};

// Reveals one connection's stored secret after re-entering the dashboard password.
// The value lives only in this component's state and is dropped when the modal closes.
export default function ExportCredentialModal({ isOpen, connection, onClose }) {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [visible, setVisible] = useState({});
  const [copied, setCopied] = useState("");

  const handleClose = () => {
    setPassword("");
    setError("");
    setResult(null);
    setVisible({});
    setCopied("");
    onClose();
  };

  const handleReveal = async (event) => {
    event?.preventDefault();
    if (!password || loading || !connection?.id) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(connection.id)}/credential`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || `Request failed (${res.status})`);
        return;
      }
      setResult(data);
      setPassword("");
    } catch (err) {
      setError(err.message || "Request failed");
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async (field, value) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(field);
      setTimeout(() => setCopied((c) => (c === field ? "" : c)), 1500);
    } catch {
      setError("Clipboard is unavailable. Show the value and copy it manually.");
    }
  };

  const entries = result ? Object.entries(result.credentials || {}) : [];

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Export credential"
      size="lg"
      footer={
        result ? (
          <Button onClick={handleClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={handleClose}>Cancel</Button>
            <Button onClick={handleReveal} disabled={!password} loading={loading}>Reveal</Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-text-muted">
          {connection?.name ? <><span className="font-medium text-text-main">{connection.name}</span> — </> : null}
          anyone holding this value can use the account. Share it only over a channel you trust.
        </p>

        {!result && (
          <form onSubmit={handleReveal}>
            <Input
              label="Dashboard password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              error={error || undefined}
            />
          </form>
        )}

        {result && entries.length === 0 && (
          <p className="text-sm text-text-muted">This connection has no stored API key or OAuth token.</p>
        )}

        {result && entries.map(([field, value]) => (
          <div key={field} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-text-muted">{FIELD_LABELS[field] || field}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setVisible((v) => ({ ...v, [field]: !v[field] }))}
                  className="flex items-center gap-1 rounded px-2 py-1 text-xs text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[15px]">{visible[field] ? "visibility_off" : "visibility"}</span>
                  {visible[field] ? "Hide" : "Show"}
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy(field, value)}
                  className="flex items-center gap-1 rounded px-2 py-1 text-xs text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[15px]">{copied === field ? "check" : "content_copy"}</span>
                  {copied === field ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <code className="block max-h-32 overflow-y-auto break-all rounded-[10px] bg-surface-2 px-3 py-2 font-mono text-xs text-text-main">
              {visible[field] ? value : `${value.slice(0, 12)}${"•".repeat(24)}`}
            </code>
          </div>
        ))}

        {result && error && <p className="text-xs text-red-500">{error}</p>}
      </div>
    </Modal>
  );
}

ExportCredentialModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  connection: PropTypes.shape({ id: PropTypes.string, name: PropTypes.string }),
  onClose: PropTypes.func.isRequired,
};
