import React, { useState } from "react";
import type { MakeArtifactType } from "../../../server/src/types";
import { useDocDraft, type DocDraft } from "../docDraft";

export type NewDocument = { title: string; type: MakeArtifactType; content: string };
const asDocument = ({ title, content, type }: DocDraft): NewDocument =>
  ({ title: title.trim() || "Untitled", type: type ?? (/^\s*<(?:!doctype|html)\b/i.test(content) ? "html" : "doc"), content });

/** A document that was deleted elsewhere. An edit of it that was not saved is shown, and not thrown away unseen. */
export const LostEdit: React.FC<{ id: string | undefined; brief?: boolean; onKeep: (doc: NewDocument) => Promise<unknown> }> = ({ id, brief, onKeep }) => {
  const [draft, setDraft] = useDocDraft(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!draft) return brief ? null : <p role="status" className="text-[15px]">This document is gone.</p>;
  const keep = async () => {
    setBusy(true);
    setError(null);
    try {
      await onKeep(asDocument(draft));
      setDraft(null);
    } catch (err) {
      setError(`Not saved. ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alert" className="w-full max-w-xl space-y-2 text-left text-[13.5px] [overflow-wrap:anywhere]" style={{ color: "var(--text-primary)" }}>
      <p>“{draft.title}” was deleted while you had changes that were not saved. Your text:</p>
      <p className={`${brief ? "max-h-32" : "max-h-[45vh]"} overflow-y-auto whitespace-pre-wrap rounded-xl border p-3`} style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)", color: "var(--text-secondary)" }}>{draft.content}</p>
      {error && <p style={{ color: "var(--err)" }}>{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void keep()} className="min-h-10 rounded-full px-4 font-semibold disabled:opacity-50" style={{ background: "var(--accent-solid)", color: "var(--accent-fg)" }}>Make it a new document</button>
        <button type="button" disabled={busy} onClick={() => setDraft(null)} className="min-h-10 rounded-full px-3 font-medium" style={{ color: "var(--text-secondary)" }}>Drop it</button>
      </div>
    </div>
  );
};
