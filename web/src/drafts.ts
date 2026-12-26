import { useCallback, useSyncExternalStore } from "react";

/**
 * What the user has typed but not sent, per chat or session. It outlives the screen it was typed on, and words also
 * outlive a reload. Kept on this device only.
 */
const kept = new Map<string, unknown>();
const watchers = new Set<() => void>();
const STORE = "zeus-drafts";
type OnItsWay = { text: string; id?: string; n?: string };
/**
 * `sending` is all that is on its way, as one text: the live version before this (21.0) reads and writes only that and `text`, and
 * leaves the rest alone. `line` is the same message by message, and counts only while both say the same.
 * `back` is what stands at the start of `text` because it was sent and nobody knows whether it arrived.
 */
type Draft = { text?: string; sending?: string | OnItsWay[]; line?: OnItsWay[]; back?: OnItsWay[]; id?: string };
type Saved = Record<string, Draft>;

const read = (): Saved => {
  try { return JSON.parse(localStorage.getItem(STORE) ?? "{}") as Saved; } catch { return {}; }
};
const write = (key: string, patch: Draft) => {
  try {
    const all = read(), one = { ...all[key], ...patch };
    if (!one.text) delete one.back;
    if (one.text || one.sending?.length) all[key] = one;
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
  const read = () => (kept.has(key) ? kept.get(key) : initial) as T;
  // The third is for drawing without a browser, as the tests do.
  const value = useSyncExternalStore(watch, read, read);
  // `initial` must be a constant.
  return [value, useCallback((next) => setKept(key, initial, next), [key, initial])];
}

const textKey = (key: string) => `text:${key}`;
const joined = (list: OnItsWay[]) => list.map((s) => s.text).join("\n");
/** Words that came back into the box although they may have arrived, with the id they were sent under. */
const unsure = new Map<string, OnItsWay[]>();
const setUnsure = (key: string, list: OnItsWay[]) => {
  const some = list.some((s) => s.id);
  if (some) unsure.set(key, list);
  else if (!unsure.delete(key)) return;
  write(key, { back: some ? list : undefined });
};
const onItsWay = ({ sending, line, id }: Draft): OnItsWay[] =>
  Array.isArray(sending) ? sending : !sending ? [] : line && joined(line) === sending ? line : [{ text: sending, id }];
/** The first look at a draft after a reload. Words that were on their way then come back too: they may not have arrived. */
const wake = (key: string) => {
  if (kept.has(textKey(key))) return;
  const saved = read()[key] ?? {}, sending = onItsWay(saved);
  // A line without `sending`: the older version was here and has put those words into the text itself.
  const back = [...(sending.length ? sending : saved.line ?? []), ...(saved.back ?? [])];
  kept.set(textKey(key), [joined(sending), saved.text].filter(Boolean).join("\n"));
  if (sending.length || saved.line) write(key, { text: kept.get(textKey(key)) as string, sending: undefined, line: undefined, id: undefined });
  if (back.length) setUnsure(key, back);
};
const changed = (key: string) => {
  const text = kept.get(textKey(key)) as string;
  write(key, { text });
  if (!text) setUnsure(key, []);
};

export function useDraft(key: string): [string, (next: string | ((cur: string) => string)) => void] {
  wake(key);
  const [value, set] = useKept(textKey(key), "");
  return [value, useCallback((next) => {
    set(next);
    changed(key);
  }, [key, set])];
}

export const draftNow = (key: string): string => { wake(key); return kept.get(textKey(key)) as string; };
export function setDraft(key: string, text: string): void {
  wake(key);
  if (kept.get(textKey(key)) === text) return;
  setKept(textKey(key), "", text);
  changed(key);
}

let held = 0;
/** Keeps words that are being sent until the server has them. Several can be on their way. Call the result when that is settled, either way. */
export function holdSending(key: string, text: string, id?: string): () => void {
  if (!text) return () => {};
  wake(key);
  const n = `${Date.now()}-${++held}`, now = () => onItsWay(read()[key] ?? {});
  const hold = (line: OnItsWay[]) => write(key, { sending: joined(line) || undefined, line: line.length ? line : undefined, id: undefined });
  hold([...now(), { text, id, n }]);
  return () => hold(now().filter((s) => s.n !== n));
}

/** The id a form goes out under. The same form tried again has the same one, also from a reopened screen or page. */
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

/** The id this very text was sent under before, when it came back and nobody knows whether it arrived. */
export const sentUnder = (key: string, text: string): string | undefined => { wake(key); return unsure.get(key)?.find((s) => s.text === text)?.id; };
/** What came back under this id. */
export const backUnder = (key: string, id: string): string => { wake(key); return unsure.get(key)?.find((s) => s.id === id)?.text ?? ""; };
/** Words in this box may have arrived already. */
export const isUnsure = (key: string): boolean => { wake(key); return unsure.has(key); };

/** Takes words out of the box again that turn out to have arrived after all: their message is in the chat. */
export function dropArrived(key: string, arrived: (id: string) => boolean): boolean {
  wake(key);
  const sent = unsure.get(key);
  if (!sent?.some((s) => s.id && arrived(s.id))) return false;
  if (/^(quotes|files):/.test(key)) {
    // One more quote or file puts all of them in one list, so they are taken out one by one.
    const left = sent.filter((s) => !(s.id && arrived(s.id)));
    let rest: string;
    const all = kept.get(textKey(key)) as string;
    try { rest = withoutItems(all, sent.filter((s) => !left.includes(s)).map((s) => s.text).join("\n")); } catch { return false; }
    setUnsure(key, left);
    if (rest === all) return false;
    setKept(textKey(key), "", rest);
    changed(key);
    return true;
  }
  const before = (kept.get(textKey(key)) as string) ?? "", left: OnItsWay[] = [];
  let now = before, at = 0;
  for (const s of sent) {
    // Changed since: then it is the user's, and stays.
    if (now.slice(at) !== s.text && !now.startsWith(s.text + "\n", at)) break;
    if (s.id && arrived(s.id)) now = now.slice(0, at) + now.slice(at + s.text.length + 1);
    else { left.push(s); at += s.text.length + 1; }
  }
  setUnsure(key, left);
  if (now === before) return false;
  if (left.length) now = now.replace(/\n$/, "");
  setKept(textKey(key), "", now);
  changed(key);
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

/** Words that were not sent go back in front of whatever is in that message box. With the `id` they were sent under, they leave it again if they arrived after all. */
export function giveBack(key: string, text: string, id?: string): void {
  if (!text) return;
  wake(key);
  const all = [text, kept.get(textKey(key)) as string].filter(Boolean).join("\n");
  setKept(textKey(key), "", all);
  changed(key);
  setUnsure(key, [{ text, id }, ...(unsure.get(key) ?? [])]);
}
