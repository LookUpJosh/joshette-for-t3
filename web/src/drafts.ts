import { useCallback, useSyncExternalStore } from "react";

/**
 * What the user has typed but not sent, per chat or session. It outlives the screen it was typed on, and words also
 * outlive a reload. Kept on this device only.
 */
const kept = new Map<string, unknown>();
const watchers = new Set<() => void>();
const STORE = "zeus-drafts";
/** `unsure`: words in the box that may have arrived, with the id they went under. It is kept too, or they would go out again after a reload. */
type Draft = { text?: string; sending?: string; id?: string; unsure?: { id: string; text: string } };
type Saved = Record<string, Draft>;

const read = (): Saved => {
  try { return JSON.parse(localStorage.getItem(STORE) ?? "{}") as Saved; } catch { return {}; }
};
const write = (key: string, patch: Draft) => {
  try {
    const all = read(), one = { ...all[key], ...patch };
    if (one.text || one.sending) all[key] = one;
    else delete all[key];
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch { /* no storage: the words still outlive the screen */ }
};

export function setKept<T>(key: string, initial: T, next: T | ((cur: T) => T)): void {
  const cur = (kept.has(key) ? kept.get(key) : initial) as T;
  kept.set(key, typeof next === "function" ? (next as (c: T) => T)(cur) : next);
  for (const w of watchers) w();
}

export const keptNow = <T>(key: string, initial: T): T => (kept.has(key) ? kept.get(key) : initial) as T;

const watch = (w: () => void) => { watchers.add(w); return () => void watchers.delete(w); };

/** Like useState, but one value per key. The setter belongs to its key, also after the screen has moved on. */
export function useKept<T>(key: string, initial: T): [T, (next: T | ((cur: T) => T)) => void] {
  const now = () => (kept.has(key) ? kept.get(key) : initial) as T;
  const value = useSyncExternalStore(watch, now, now);
  // `initial` must be a constant.
  return [value, useCallback((next) => setKept(key, initial, next), [key, initial])];
}

const textKey = (key: string) => `text:${key}`;
/** Words that came back because the page closed before Zeus said it had them, with the id they were sent under. */
const unsure = new Map<string, { id: string; text: string }>();
/** The first look at a draft after a reload. Words that were on their way then come back too: they may not have arrived. */
const wake = (key: string) => {
  if (kept.has(textKey(key))) return;
  const { text, sending, id, unsure: open } = read()[key] ?? {};
  kept.set(textKey(key), [sending, text].filter(Boolean).join("\n"));
  const may = sending ? (id ? { id, text: sending } : undefined) : open;
  if (may) unsure.set(key, may);
  if (sending) write(key, { text: kept.get(textKey(key)) as string, sending: undefined, id: undefined, unsure: may });
};

export function useDraft(key: string): [string, (next: string | ((cur: string) => string)) => void] {
  wake(key);
  const [value, set] = useKept(textKey(key), "");
  return [value, useCallback((next) => {
    set(next);
    write(key, { text: kept.get(textKey(key)) as string });
  }, [key, set])];
}

export const draftNow = (key: string): string => { wake(key); return kept.get(textKey(key)) as string; };
export function setDraft(key: string, text: string): void {
  wake(key);
  if (kept.get(textKey(key)) === text) return;
  setKept(textKey(key), "", text);
  write(key, { text });
}

/** Keeps words that are being sent until the server has them. Call the result when that is settled, either way. */
export function holdSending(key: string, text: string, id?: string): () => void {
  unsure.delete(key);
  write(key, { sending: text, id, unsure: undefined });
  return () => write(key, { sending: undefined, id: undefined });
}

/** Words given back although the message may have arrived, with the id it went under. */
export function markUnsure(key: string, id: string, text: string): void {
  if (!text) return;
  unsure.set(key, { id, text });
  write(key, { unsure: { id, text } });
}

/** The id a message goes out under. The same message tried again has the same one, also from a reopened screen or page. */
export function tryId(key: string, what: string): { id: string; again: boolean } {
  const last = lastTry(key);
  if (last?.what === what) return { id: last.id, again: true };
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  setDraft(`try:${key}`, JSON.stringify({ what, id }));
  return { id, again: false };
}
export function lastTry(key: string): { what: string; id: string } | null {
  try { return JSON.parse(draftNow(`try:${key}`)) as { what: string; id: string }; } catch { return null; }
}
export function tryDone(key: string, id?: string): void {
  if (!id || lastTry(key)?.id === id) setDraft(`try:${key}`, "");
}

/**
 * One field of a form that is sent to `form`, words or a choice. It outlives the screen and a reload, all fields
 * alike: words that come back with another choice would mean something else. A changed form is a new one, so what goes
 * out next has its own id.
 */
export function useField<T extends string>(form: string, field: string, initial: T): [T, (next: T | ((cur: T) => T)) => void] {
  const [raw, setRaw] = useDraft(`field:${form}:${field}`);
  const read = (r: string) => (r ? r.slice(1) : initial) as T;
  return [read(raw), useCallback((next) => {
    tryDone(`form:${form}`);
    setRaw((cur) => {
      const to = typeof next === "function" ? next(read(cur)) : next;
      return to === initial ? "" : `=${to}`;
    });
  }, [form, setRaw, initial])];
}
/** After sending: empties a field, unless it was changed meanwhile. */
export const unless = <T extends string>(sent: T, to: T) => (cur: T): T => (cur === sent ? to : cur);

/** Quotes or files, one list per line, without those in `sent`. The box may hold them in one list with newer ones. */
const withoutItems = (now: string, sent: string): string => {
  const items = (raw: string) => raw.split("\n").filter(Boolean).flatMap((line) => JSON.parse(line) as unknown[]);
  const gone = items(sent).map((x) => JSON.stringify(x)), left = items(now).filter((x) => !gone.includes(JSON.stringify(x)));
  return left.length ? JSON.stringify(left) : "";
};

/** Takes words out of the box again that turn out to have arrived after all: their message is in the chat. */
export function dropArrived(key: string, arrived: (id: string) => boolean): boolean {
  wake(key);
  const sent = unsure.get(key);
  if (!sent || !arrived(sent.id)) return false;
  unsure.delete(key);
  const now = (kept.get(textKey(key)) as string) ?? "";
  let rest = now.slice(sent.text.length + 1);
  if (/^(quotes|files):/.test(key)) {
    try { rest = withoutItems(now, sent.text); } catch { rest = now; }
  } else if (now !== sent.text && !now.startsWith(sent.text + "\n")) rest = now;
  write(key, { unsure: undefined });
  // Changed since: then it is the user's, and stays.
  if (rest === now) return false;
  setKept(textKey(key), "", rest);
  write(key, { text: rest });
  return true;
}

/** The keys that begin with `prefix` and have words waiting. */
export const draftKeys = (prefix: string): string[] => Object.entries(read()).filter(([key, d]) => key.startsWith(prefix) && d.text).map(([key]) => key.slice(prefix.length));

/** What stays in the box when `sent` leaves it: words typed while a photo was still uploading. */
export const withoutSent = (now: string, sent: string): string =>
  now.trim().startsWith(sent) ? now.trim().slice(sent.length).trimStart() : now;

/** On sign-out: nothing typed stays behind. */
export function forgetDrafts(): void {
  kept.clear();
  unsure.clear();
  try { localStorage.removeItem(STORE); } catch { /* nothing stored */ }
}

/** Words that could not be sent from elsewhere, like a call, go back in front of whatever is in that message box. */
export function giveBack(key: string, text: string): void {
  wake(key);
  const all = [text, kept.get(textKey(key)) as string].filter(Boolean).join("\n");
  setKept(textKey(key), "", all);
  write(key, { text: all });
}
