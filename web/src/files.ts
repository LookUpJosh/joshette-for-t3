import { useCallback, useMemo } from "react";
import type { DuetAttachment } from "../../server/src/types";
import { api } from "./api";
import { giveBack, holdSending, keptNow, setDraft, setKept, useDraft, useKept, draftNow } from "./drafts";

/** A photo or file waiting in a message box. */
export interface PendingAttachment {
  localId: string;
  name: string;
  type: "image" | "file";
  sizeBytes: number;
  previewUrl?: string;
  uploading: boolean;
  uploaded?: DuetAttachment;
  error?: string;
  /** Kept until it is uploaded, for another try. */
  file?: File;
}

const NONE: PendingAttachment[] = [];
/** Files Zeus has are kept like typed words, so they outlive a reload. The rest only live as long as the page. */
export const filesKey = (key: string) => `files:${key}`;
const liveKey = (key: string) => `uploading:${key}`;
const pack = (list: PendingAttachment[]) => {
  const have = list.flatMap((p) => (p.uploaded ? [p.uploaded] : []));
  return have.length ? JSON.stringify(have) : "";
};
/** The picture itself while this page lives; later it comes from Zeus. */
const previews = new Map<string, string>();
const unpack = (raw: string): PendingAttachment[] => raw.split("\n").flatMap((line) => {
  try {
    const list: unknown = JSON.parse(line);
    return (Array.isArray(list) ? (list as DuetAttachment[]) : []).filter((a) => typeof a?.id === "string").map((a) => ({
      localId: a.id, name: a.name, type: a.type, sizeBytes: a.sizeBytes, uploading: false, uploaded: a,
      ...(a.type === "image" ? { previewUrl: previews.get(a.id) ?? a.url } : {}),
    }));
  } catch { return []; }
});
const now = (key: string) => [...unpack(draftNow(filesKey(key))), ...keptNow(liveKey(key), NONE)];

export function setFiles(key: string, next: (cur: PendingAttachment[]) => PendingAttachment[]): void {
  const list = next(now(key));
  setDraft(filesKey(key), pack(list));
  setKept(liveKey(key), NONE, list.filter((p) => !p.uploaded));
}

export function useFiles(key: string): [PendingAttachment[], (next: (cur: PendingAttachment[]) => PendingAttachment[]) => void] {
  const [raw] = useDraft(filesKey(key)), [live] = useKept(liveKey(key), NONE);
  const list = useMemo(() => [...unpack(raw), ...live], [raw, live]);
  return [list, useCallback((next) => setFiles(key, next), [key])];
}

const running = new Map<string, Promise<DuetAttachment | null>>();
function upload(key: string, item: PendingAttachment): Promise<DuetAttachment | null> {
  const { file, localId, previewUrl } = item;
  const change = (patch: Partial<PendingAttachment>) => setFiles(key, (cur) => cur.map((p) => (p.localId === localId ? { ...p, ...patch } : p)));
  change({ uploading: true, error: undefined });
  const work = api.uploadFile(file!).then((uploaded) => {
    if (previewUrl) previews.set(uploaded.id, previewUrl);
    change({ uploading: false, uploaded, file: undefined });
    return uploaded;
  }, (err) => {
    change({ uploading: false, error: err instanceof Error ? err.message : String(err) });
    return null;
  }).finally(() => running.delete(localId));
  running.set(localId, work);
  return work;
}

/**
 * What a paste holds: its files, and whether words came with them. Then the browser puts the words in the box, so the
 * paste must not be stopped. A file copied on a computer brings its own name along, and that is not something written.
 */
export function pasted(data: DataTransfer | null): { files: File[]; words: boolean } {
  const files = Array.from(data?.items ?? []).flatMap((item) => (item.kind === "file" ? item.getAsFile() ?? [] : []));
  const names = new Set(files.map((f) => f.name));
  const words = (data?.getData("text/plain") ?? "").split(/\r?\n/).some((line) => line.trim() && !names.has(line.trim().split(/[\\/]/).pop()!));
  return { files, words };
}

const MOST = 8;
/** Says so when not all of them fit in one message. */
export function addFiles(key: string, list: FileList | File[]): string | null {
  const all = Array.from(list), room = Math.max(0, MOST - now(key).length), left = all.length - room;
  const fresh = all.slice(0, room).map((file): PendingAttachment => {
    const image = file.type.startsWith("image/");
    return { localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: file.name || (image ? "photo.png" : "file"), type: image ? "image" : "file",
      sizeBytes: file.size, previewUrl: image ? URL.createObjectURL(file) : undefined, uploading: true, file };
  });
  if (fresh.length) setFiles(key, (cur) => [...cur, ...fresh]);
  for (const item of fresh) void upload(key, item);
  return left > 0 ? `A message can hold ${MOST} files, so ${left === 1 ? "one was" : `${left} were`} not added.` : null;
}

export function dropFile(key: string, localId: string): void {
  const gone = now(key).find((p) => p.localId === localId);
  if (gone?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(gone.previewUrl);
  setFiles(key, (cur) => cur.filter((p) => p.localId !== localId));
}

/** Tries again what did not upload. Says what is still missing, or null when all is there. */
export async function readyFiles(key: string): Promise<string | null> {
  await Promise.all(now(key).filter((p) => !p.uploaded).map((p) => running.get(p.localId) ?? upload(key, p)));
  const missing = now(key).filter((p) => !p.uploaded), why = [...new Set(missing.map((p) => p.error).filter(Boolean))].join(" ");
  return missing.length ? `${missing.map((p) => `“${p.name}”`).join(" and ")} could not be uploaded, so nothing was sent.${why ? ` ${why.replace(/[.!]?$/, ".")}` : ""} Try again, or remove ${missing.length === 1 ? "it" : "them"}.` : null;
}

/** The files that would go along now, as they are kept. */
export const filesNow = (key: string): string => pack(now(key));

/** Takes the files out of the box to send them. They come back after a reload unless `settled` is called. */
export function takeFiles(key: string, id?: string): { files: DuetAttachment[]; settled: () => void; giveBack: () => void } {
  const taken = now(key).filter((p) => p.uploaded), settled = holdSending(filesKey(key), pack(taken), id);
  setFiles(key, (cur) => cur.filter((p) => !p.uploaded));
  return { files: taken.map((p) => p.uploaded!), settled, giveBack: () => giveBack(filesKey(key), pack(taken), id) };
}

/** For a call: waits a moment for uploads, and names those that are not ready. They stay in the box. */
export async function takeFilesForCall(key: string, waitMs: number, id?: string) {
  const late = new Promise((resolve) => window.setTimeout(resolve, waitMs));
  await Promise.all(now(key).filter((p) => !p.uploaded).map((p) => Promise.race([running.get(p.localId) ?? (p.file ? upload(key, p) : null), late])));
  const missed = now(key).filter((p) => !p.uploaded).map((p) => p.name);
  return { ...takeFiles(key, id), missed };
}
