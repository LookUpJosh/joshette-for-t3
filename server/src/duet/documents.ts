import type { DocumentSummary, MakeArtifact, MakeArtifactVersion } from "../types.js";

/** Earlier versions kept for each document. The oldest go first. */
export const MAX_VERSIONS = 30;
/** And no document keeps more than this many characters of them, so state.json stays small. */
export const MAX_VERSION_CHARS = 3_000_000;
/** The reader's own edits this close together count as one, so a stream of small saves does not push everything else out. */
export const COALESCE_MS = 2 * 60_000;

type Change = { title?: string; content?: string; summary?: string };

const differs = (art: MakeArtifact, next: Change): boolean =>
  (next.content !== undefined && next.content !== art.content) ||
  (next.title !== undefined && next.title !== art.title) ||
  (next.summary !== undefined && next.summary !== (art.summary ?? ""));

function keep(art: MakeArtifact, at: string, by: MakeArtifactVersion["by"], id: string): void {
  const list = (art.versions ??= []);
  list.unshift({ id, title: art.title, content: art.content, ...(art.summary ? { summary: art.summary } : {}), at, by });
  let chars = list.reduce((sum, v) => sum + v.content.length, 0);
  while (list.length > 1 && (list.length > MAX_VERSIONS || chars > MAX_VERSION_CHARS)) chars -= list.pop()!.content.length;
}

/**
 * Called just before `art` is changed to `next`. Keeps what it looks like now when the change is real.
 * Returns whether anything was kept.
 */
export function recordVersion(art: MakeArtifact, next: Change, by: "zeus" | "user", at: string, id: string, overOther = false): boolean {
  if (!differs(art, next)) return false;
  const last = art.versions?.[0];
  // `overOther`: written over a text the reader had not begun from. That one is not part of their own row of saves.
  if (!overOther && by === "user" && last?.by === "user" && Date.parse(at) - Date.parse(last.at) < COALESCE_MS) return false;
  keep(art, at, by, id);
  return true;
}

/** Puts an earlier version back. What is there now is kept first, so a restore can be undone too. */
export function restoreVersion(art: MakeArtifact, versionId: string, at: string, id: string): boolean {
  const old = art.versions?.find((v) => v.id === versionId);
  if (!old) return false;
  // Copy before keeping: keeping may drop the very version being restored.
  const back = { title: old.title, content: old.content, summary: old.summary };
  keep(art, at, "restore", id);
  art.title = back.title;
  art.content = back.content;
  art.summary = back.summary;
  art.updatedAt = at;
  return true;
}

/** What the phone gets: the document without its old versions, which can be big. */
export function withoutVersions(art: MakeArtifact): MakeArtifact {
  const { versions, ...rest } = art;
  return { ...rest, versionCount: versions?.length ?? 0 };
}

/** What every update carries of a document: enough for a list. */
export function summaryOf(art: MakeArtifact): DocumentSummary {
  const { content: _content, ...rest } = withoutVersions(art);
  return rest;
}

/** The list the history shows: no full texts, just enough to tell them apart. */
export function versionList(art: MakeArtifact): Array<{ id: string; title: string; at: string; by: MakeArtifactVersion["by"]; chars: number; preview: string }> {
  return (art.versions ?? []).map((v) => ({
    id: v.id, title: v.title, at: v.at, by: v.by, chars: v.content.length,
    preview: v.content.replace(/\s+/g, " ").trim().slice(0, 160),
  }));
}
