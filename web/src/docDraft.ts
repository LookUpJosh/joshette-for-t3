import { useCallback, useMemo } from "react";
import type { MakeArtifactType } from "../../server/src/types";
import { useDraft } from "./drafts";

/** An edit of a document that is not saved yet. `base` is the version it began from; null means the user's own last save. */
export interface DocDraft { title: string; content: string; base: string | null; type?: MakeArtifactType }

export function readDocDraft(raw: string): DocDraft | null {
  try {
    const d = JSON.parse(raw) as DocDraft;
    return typeof d?.title === "string" && typeof d.content === "string" ? d : null;
  } catch {
    return null;
  }
}

/** The unsaved edit of one document, the same one wherever it is open. It outlives the screen and a reload. */
export function useDocDraft(id: string | undefined): [DocDraft | null, (next: DocDraft | null | ((cur: DocDraft | null) => DocDraft | null)) => void] {
  const [raw, setRaw] = useDraft(`doc:${id ?? "none"}`);
  const set = useCallback((next: DocDraft | null | ((cur: DocDraft | null) => DocDraft | null)) => setRaw((cur) => {
    const to = typeof next === "function" ? next(readDocDraft(cur)) : next;
    return to ? JSON.stringify(to) : "";
  }), [setRaw]);
  return [useMemo(() => readDocDraft(raw), [raw]), set];
}
