import React, { useState } from "react";
import { Eye, EyeOff, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { DuetEmblem } from "./DuetEmblem";

interface Props {
  onUnlock: (token: string) => Promise<void>;
  initialError?: string | null;
}

export const AuthGate: React.FC<Props> = ({ onUnlock, initialError }) => {
  const [token, setToken] = useState("");
  const [show, setShow] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  React.useEffect(() => {
    if (initialError) setError(initialError);
  }, [initialError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = token.trim();
    if (!cleaned || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onUnlock(cleaned);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="flex min-h-[var(--screen-height)] w-screen flex-col items-center justify-center p-5"
      style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
    >
      <div
        className="w-full max-w-md rounded-3xl border p-7 shadow-xl"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
          boxShadow: "0 20px 50px rgba(30, 20, 38, 0.08)",
        }}
      >
        <div className="flex flex-col items-center text-center">
          <div
            className="flex h-16 w-16 items-center justify-center rounded-2xl border shadow-sm"
            style={{
              background: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <DuetEmblem size={44} />
          </div>
          <h1 className="font-serif-duet mt-4 text-2xl font-semibold tracking-tight">
            Unlock Zeus for T3
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
            Scan a QR code, enter an 8-character pairing code (dash optional), or paste your workspace
            access token.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-3.5">
          <div>
            <label
              htmlFor="zeus-token-input"
              className="mb-1.5 flex items-center gap-1.5 text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              <KeyRound className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
              Pairing Code or Access Token
            </label>
            <div
              className="flex items-center rounded-2xl border px-3 py-1 transition"
              style={{
                background: "var(--bg-canvas)",
                borderColor: error ? "var(--err)" : "var(--border-strong)",
              }}
            >
              <input
                id="zeus-token-input"
                type={show ? "text" : "password"}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                placeholder="e.g. K7M4-P9Q2 (or K7M4P9Q2)"
                className="duet-composer-input font-mono-duet w-full bg-transparent py-2 text-sm"
                style={{ color: "var(--text-primary)" }}
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                className="ml-2 rounded-lg p-1.5 opacity-65 transition hover:opacity-100"
                style={{ color: "var(--text-secondary)" }}
                aria-label={show ? "Hide code" : "Show code"}
              >
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              className="rounded-xl border px-3 py-2 text-xs"
              style={{
                background: "var(--err-soft)",
                borderColor: "var(--err)",
                color: "var(--err)",
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !token.trim()}
            className="flex w-full items-center justify-center gap-2 rounded-2xl py-2.5 text-sm font-medium transition active:scale-[0.99] disabled:opacity-50"
            style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
            {submitting ? "Verifying…" : "Unlock Workspace"}
          </button>
        </form>

        <div
          className="mt-5 rounded-2xl border px-3.5 py-2.5 text-[11px] leading-relaxed"
          style={{
            background: "var(--bg-subtle)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-muted)",
          }}
        >
          Tip: Run <code className="font-mono-duet">npm run pair</code> on your host machine (or tap{" "}
          <strong>Pair Phone</strong> in Settings) for a 5-minute single-use QR code &amp; short code.
        </div>
      </div>
    </div>
  );
};
