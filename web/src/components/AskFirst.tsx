import React, { useState } from "react";

/** Asks before something that cannot be taken back. What fails is said here, and the question stays. */
export const AskFirst: React.FC<{
  /** For a screen reader, with the name of the thing. */
  label: string;
  ask: string;
  yes?: string;
  doing?: string;
  onYes: () => Promise<unknown>;
  onKeep: () => void;
  keep?: string;
}> = ({ label, ask, yes = "Delete", doing = "Deleting…", onYes, onKeep, keep = "Keep it" }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await onYes();
      onKeep();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alertdialog" aria-label={label} className="flex w-full flex-wrap items-center gap-2 pt-1 text-left">
      <span className="text-[13px] [overflow-wrap:anywhere]" style={{ color: "var(--text-primary)" }}>{ask}</span>
      <button type="button" disabled={busy} onClick={() => void go()} className="min-h-10 rounded-full px-3.5 text-[13px] font-semibold text-white disabled:opacity-60" style={{ background: "var(--err)" }}>{busy ? doing : yes}</button>
      <button type="button" autoFocus disabled={busy} onClick={onKeep} className="min-h-10 rounded-full px-3 text-[13px] font-medium" style={{ color: "var(--text-secondary)" }}>{keep}</button>
      {error && <p role="alert" className="w-full text-[13px]" style={{ color: "var(--err)" }}>{error}</p>}
    </div>
  );
};
