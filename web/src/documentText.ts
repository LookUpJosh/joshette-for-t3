import { useEffect, useState } from "react";
import type { DocumentSummary, MakeArtifact } from "../../server/src/types";
import { api } from "./api";

/** Texts of documents opened since the app started, newest version of each. The state from Zeus only lists documents. */
const known = new Map<string, MakeArtifact>();

/** Whatever Zeus answers with after a save is the newest text, so nothing has to be fetched for it. */
export function rememberDocument(doc: MakeArtifact): void {
  if (typeof doc?.content !== "string") return;
  known.delete(doc.id);
  known.set(doc.id, doc);
  if (known.size > 30) known.delete(known.keys().next().value!);
}

/**
 * A listed document with its text. While a newer text is on its way, the one on screen stays, with the version it
 * belongs to, so nobody edits a new version with an old text. `doc` is null until there is any text.
 */
export function useDocument(listed: DocumentSummary | null | undefined): { doc: MakeArtifact | null; problem: string | null } {
  const [, redraw] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const id = listed?.id, updatedAt = listed?.updatedAt;
  useEffect(() => {
    setProblem(null);
    if (!id || known.get(id)?.updatedAt === updatedAt) return;
    let live = true, timer = 0;
    const load = () => void api.artifact(id).then(({ artifact }) => {
      rememberDocument(artifact);
      if (!live) return;
      setProblem(null);
      redraw((n) => n + 1);
    }).catch((err: unknown) => {
      if (!live) return;
      setProblem(err instanceof Error ? err.message : String(err));
      timer = window.setTimeout(load, 3000);
    });
    load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [id, updatedAt]);
  const have = id ? known.get(id) : undefined;
  return { doc: have && listed ? { ...have, pinnedToSidebar: listed.pinnedToSidebar } : null, problem };
}
