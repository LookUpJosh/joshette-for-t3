// The message box of the version that was live before this one (21.0, f122d46), word for word. Going back to it must lose nothing.
import { useCallback, useSyncExternalStore } from "react";

/**
 * What the user has typed but not sent, per chat or session. It outlives the screen it was typed on, and words also
 * outlive a reload. Kept on this device only.
 */
const kept = new Map<string, unknown>();
const watchers = new Set<() => void>();
const STORE = "zeus-drafts";
type Saved = Record<string, { text?: string; sending?: string }>;

const read = (): Saved => {
  try { return JSON.parse(localStorage.getItem(STORE) ?? "{}") as Saved; } catch { return {}; }
};
const write = (key: string, patch: { text?: string; sending?: string }) => {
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

const watch = (w: () => void) => { watchers.add(w); return () => void watchers.delete(w); };

/** Like useState, but one value per key. The setter belongs to its key, also after the screen has moved on. */
export function useKept<T>(key: string, initial: T): [T, (next: T | ((cur: T) => T)) => void] {
  const value = useSyncExternalStore(watch, () => (kept.has(key) ? kept.get(key) : initial) as T);
  // `initial` must be a constant.
  return [value, useCallback((next) => setKept(key, initial, next), [key, initial])];
}

const textKey = (key: string) => `text:${key}`;
/** The first look at a draft after a reload. Words that were on their way then come back too: they may not have arrived. */
const wake = (key: string) => {
  if (kept.has(textKey(key))) return;
  const { text, sending } = read()[key] ?? {};
  kept.set(textKey(key), [sending, text].filter(Boolean).join("\n"));
  if (sending) write(key, { text: kept.get(textKey(key)) as string, sending: undefined });
};

export function useDraft(key: string): [string, (next: string | ((cur: string) => string)) => void] {
  wake(key);
  const [value, set] = useKept(textKey(key), "");
  return [value, useCallback((next) => {
    set(next);
    write(key, { text: kept.get(textKey(key)) as string });
  }, [key, set])];
}

/** Keeps words that are being sent until the server has them. Call the result when that is settled, either way. */
export function holdSending(key: string, text: string): () => void {
  write(key, { sending: text });
  return () => write(key, { sending: undefined });
}

/** On sign-out: nothing typed stays behind. */
export function forgetDrafts(): void {
  kept.clear();
  try { localStorage.removeItem(STORE); } catch { /* nothing stored */ }
}

/** Words that could not be sent from elsewhere, like a call, go back in front of whatever is in that message box. */
export function giveBack(key: string, text: string): void {
  wake(key);
  const all = [text, kept.get(textKey(key)) as string].filter(Boolean).join("\n");
  setKept(textKey(key), "", all);
  write(key, { text: all });
}
