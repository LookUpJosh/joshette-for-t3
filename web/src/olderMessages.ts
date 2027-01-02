import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { DuetMessage } from "../../server/src/types";
import { api } from "./api";

/** From this many on, the server may have moved older messages out of the live list. */
export const FULL = 200;
/** Fetch this far before the top, so the reader seldom meets it. */
const AHEAD_PX = 2000;
/** How many of the newest are drawn at once when a chat opens, and how many more in each step after that. */
const FIRST_ROWS = 24;
const MORE_ROWS = 40;
/** Adding messages above during a flick would cut the flick short. */
const CALM_MS = 140;

/** Told about a message that changed but is not in the live list. */
export const changedElsewhere = new Set<(m: DuetMessage) => void>();

/** One list by time. A live message wins over an older copy of itself. */
export function mergeMessages(older: DuetMessage[], live: DuetMessage[]): DuetMessage[] {
  if (!older.length) return live;
  const now = new Set(live.map((m) => m.id));
  return [...older.filter((m) => !now.has(m.id)), ...live].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

/** Messages that slid off the start of the live list. One removed near its end was withdrawn, not moved. */
export function slidOff(before: DuetMessage[], now: DuetMessage[]): DuetMessage[] {
  if (before === now || before.length < FULL || !now.length) return [];
  const kept = new Set(now.map((m) => m.id));
  return before.filter((m, i) => i < before.length - FULL / 2 && !kept.has(m.id));
}

/** An old stretch of the chat, opened at one message without everything between it and the newest. */
export interface Stretch { messages: DuetMessage[]; more: boolean; newer: boolean }

/** What shows of it. A message kept in the live list, such as an open question, can belong in the middle of it. */
export function stretchRows({ messages }: Stretch, live: DuetMessage[]): DuetMessage[] {
  const first = messages[0]?.createdAt, last = messages.at(-1)?.createdAt;
  return first && last ? mergeMessages(messages, live.filter((m) => m.createdAt >= first && m.createdAt <= last)) : messages;
}

/**
 * Rows of older messages, drawn again only when something they show has changed. Otherwise every key typed and
 * every page added would redraw the whole conversation. Pass `uses` as false for a row that must always be fresh.
 */
export class KeptRows<T> {
  private rows = new WeakMap<DuetMessage, { uses: unknown[]; row: T }>();
  row(msg: DuetMessage, draw: () => T, uses: unknown[] | false): T {
    if (!uses) return draw();
    const old = this.rows.get(msg);
    if (old && old.uses.length === uses.length && old.uses.every((u, i) => u === uses[i])) return old.row;
    const row = draw();
    this.rows.set(msg, { uses, row });
    return row;
  }
}

/**
 * Older messages, fetched as the reader nears the top and let go once they are back at the newest. The line being
 * read keeps its place: Safari does not do that by itself.
 */
export function useOlderMessages(listRef: RefObject<HTMLElement | null>, channelId: string, whole: DuetMessage[], followingRef: RefObject<boolean>, lastRead?: string,
  /** True while an old stretch is open, which ends before the newest message. */
  elsewhereRef?: RefObject<boolean>) {
  // An old card that still waits stays in the live list alone. Shown there, it would stand at the top with nothing
  // above it to scroll to, so it comes in with the messages of its own time.
  const live = useMemo(() => (whole.some((m) => m.apart) ? whole.filter((m) => !m.apart) : whole), [whole]);
  const [older, setOlder] = useState<DuetMessage[]>([]);
  const [more, setMore] = useState(true);
  const [failed, setFailed] = useState(false);
  const [stretch, setStretch] = useState<Stretch | null>(null);
  const [failedBelow, setFailedBelow] = useState(false);
  // The newest rows show at once; the ones above them follow while the reader is already reading.
  const firstRows = () => {
    const read = lastRead ? live.findIndex((m) => m.id === lastRead) : live.length;
    // From where the reader left off, so the "New" line has its place.
    return Math.max(FIRST_ROWS, live.length - read + 8);
  };
  const [rows, setRows] = useState(firstRows);
  const [seen, setSeen] = useState({ channelId, live });
  if (seen.channelId !== channelId) {
    setSeen({ channelId, live });
    setRows(firstRows());
    setOlder([]);
    setMore(true);
    setFailed(false);
    setStretch(null);
    setFailedBelow(false);
  } else if (seen.live !== live) {
    // In the same render, so what the reader looks at never blinks out.
    const gone = followingRef.current ? [] : slidOff(seen.live, live);
    setSeen({ channelId, live });
    if (gone.length) setOlder((o) => [...o, ...gone]);
    // What a phone missed while it slept can be more than was drawn so far. The place the reader left off has to be there.
    if (rows < live.length) setRows(rows >= seen.live.length ? Infinity : Math.max(rows, firstRows()));
  }
  const filling = rows < live.length;
  const apart = useMemo(() => new Set(whole.filter((m) => m.apart).map((m) => m.id)), [whole]);
  const from = (stretch ? stretch.messages : older).find((m) => !apart.has(m.id));
  const messages = useMemo(() => {
    if (stretch) return stretchRows(stretch, whole);
    if (filling) return live.slice(-rows);
    const alone = apart.size ? whole.filter((m) => apart.has(m.id) && (!more || older.some((o) => o.id === m.id) || (from && m.createdAt >= from.createdAt))) : [];
    return mergeMessages(older, alone.length ? [...alone, ...live] : live);
  }, [stretch, older, live, whole, apart, from, more, filling, rows]);
  if (elsewhereRef) elsewhereRef.current = Boolean(stretch);

  const now = {
    channelId, messages, live, stretch,
    first: from?.id ?? "", more: stretch ? stretch.more : more,
    any: older.length > 0, full: Boolean(stretch) || live.length >= FULL,
  };
  const state = useRef(now);
  state.current = now;
  const busy = useRef(false), scrolledAt = useRef(0), letGo = useRef(0);

  /** Change what is above without moving what is on screen. */
  const inPlace = useCallback((change: () => void) => {
    const list = listRef.current;
    if (!list) return change();
    const edge = list.getBoundingClientRect().top;
    const line = [...list.querySelectorAll<HTMLElement>("[data-msg]")].find((el) => el.getBoundingClientRect().bottom > edge);
    const was = line?.getBoundingClientRect().top;
    list.style.overflowAnchor = "none";
    flushSync(change);
    if (line?.isConnected && was !== undefined) list.scrollTop += line.getBoundingClientRect().top - was;
    requestAnimationFrame(() => requestAnimationFrame(() => { list.style.overflowAnchor = ""; }));
  }, [listRef]);

  useEffect(() => {
    if (!filling) return;
    busy.current = true;
    let timer = 0;
    const step = () => {
      if (!followingRef.current && Date.now() - scrolledAt.current < CALM_MS && (listRef.current?.scrollTop ?? 0) > 0) { timer = window.setTimeout(step, 40); return; }
      inPlace(() => setRows((n) => (n + MORE_ROWS >= live.length ? Infinity : n + MORE_ROWS)));
    };
    // A moment between steps for taps and keys.
    timer = window.setTimeout(step, 60);
    return () => { window.clearTimeout(timer); busy.current = false; };
  }, [channelId, filling, rows, live.length, followingRef, inPlace, listRef]);

  const load = useCallback(async () => {
    const at = state.current;
    if (busy.current || !at.more || !at.full) return;
    busy.current = true;
    try {
      const page = await api.olderMessages(at.channelId, at.first || undefined);
      while (Date.now() - scrolledAt.current < CALM_MS && (listRef.current?.scrollTop ?? 0) > 0) await new Promise((r) => setTimeout(r, 40));
      const now = state.current;
      if (now.channelId !== at.channelId || now.first !== at.first || Boolean(now.stretch) !== Boolean(at.stretch)) return;
      inPlace(() => {
        if (now.stretch) setStretch((s) => s && { ...s, messages: [...page.messages, ...s.messages], more: page.more });
        else {
          setOlder((o) => [...page.messages, ...o]);
          setMore(page.more);
        }
        setFailed(false);
      });
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
    }
  }, [inPlace, listRef]);

  /** What comes after an old stretch. Once it reaches the live messages, the two are one list again. */
  const loadBelow = useCallback(async () => {
    const at = state.current, last = at.stretch?.messages.at(-1)?.id;
    if (busy.current || !at.stretch || !last) return;
    busy.current = true;
    try {
      const page = await api.messagesNear(at.channelId, last, true);
      const now = state.current;
      if (now.channelId !== at.channelId || now.stretch?.messages.at(-1)?.id !== last) return;
      const next = { ...now.stretch, messages: [...now.stretch.messages, ...page.messages], newer: page.newer };
      // Nothing above changes, so the scroll is left alone: touching it would cut a flick short.
      flushSync(() => {
        setFailedBelow(false);
        if (next.newer) return setStretch(next);
        setStretch(null);
        // `o`: what slid off the live list meanwhile.
        setOlder((o) => mergeMessages(next.messages, o));
        setMore(next.more);
      });
    } catch {
      setFailedBelow(true);
    } finally {
      busy.current = false;
    }
  }, []);

  /** Fetches whatever the reader is near the edge of. */
  const loadNear = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    if (!followingRef.current && list.scrollTop < AHEAD_PX && !failed && state.current.more) return void load();
    if (state.current.stretch && !failedBelow && list.scrollHeight - list.scrollTop - list.clientHeight < AHEAD_PX) void loadBelow();
  }, [failed, failedBelow, followingRef, listRef, load, loadBelow]);

  // A page added below moves nothing, so no scroll comes to ask for the next one.
  useEffect(() => {
    if (!stretch) return;
    const timer = window.setTimeout(loadNear, 60);
    return () => window.clearTimeout(timer);
  }, [stretch, loadNear]);

  // Someone who scrolled up during that is waiting for what comes before.
  useEffect(() => {
    if (!filling && !followingRef.current && (listRef.current?.scrollTop ?? Infinity) < AHEAD_PX) void load();
  }, [filling, followingRef, listRef, load]);

  /** Whether this message is in the list, after opening the stretch it is in if need be. Throws when Zeus could not be asked. */
  const find = useCallback(async (id: string): Promise<boolean> => {
    const { channelId: open } = state.current;
    const idle = async () => { while (busy.current) await new Promise((r) => setTimeout(r, 40)); return state.current.channelId === open; };
    if (!await idle()) return false;
    const has = (list: DuetMessage[]) => list.some((m) => m.id === id);
    if (has(state.current.messages)) return true;
    if (has(state.current.live)) {
      flushSync(() => setStretch(null));
      return true;
    }
    busy.current = true;
    try {
      const page = await api.messagesNear(open, id);
      if (state.current.channelId !== open || !has(page.messages)) return false;
      flushSync(() => {
        setFailed(false);
        setFailedBelow(false);
        setStretch(page.newer ? page : null);
        // Right before the live messages there is nothing in between.
        setOlder(page.newer ? [] : page.messages);
        setMore(page.newer || page.more);
      });
      return true;
    } finally {
      busy.current = false;
    }
  }, []);

  /** Leaves an old stretch, for the newest messages. */
  const toNewest = useCallback(() => {
    if (!state.current.stretch) return;
    flushSync(() => { setStretch(null); setOlder([]); setMore(true); setFailed(false); setFailedBelow(false); });
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [listRef]);

  const onScroll = useCallback(() => {
    scrolledAt.current = Date.now();
    const list = listRef.current;
    if (!list) return;
    loadNear();
    window.clearTimeout(letGo.current);
    if (!state.current.any) return;
    letGo.current = window.setTimeout(() => {
      if (!followingRef.current) return;
      // Dropping them would take a highlight that reaches into them.
      const mark = window.getSelection();
      if (mark && !mark.isCollapsed && list.contains(mark.anchorNode)) return;
      flushSync(() => { setOlder([]); setMore(true); });
      list.scrollTop = list.scrollHeight;
    }, 1500);
  }, [followingRef, listRef, loadNear]);
  useEffect(() => () => window.clearTimeout(letGo.current), []);

  /** A reaction changed a message that is no longer live. */
  const replace = useCallback((m: DuetMessage) => {
    const swap = (list: DuetMessage[]) => (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : list);
    setOlder(swap);
    setStretch((s) => s && { ...s, messages: swap(s.messages) });
  }, []);

  // The same from another open page.
  useEffect(() => {
    changedElsewhere.add(replace);
    return () => void changedElsewhere.delete(replace);
  }, [replace]);

  return {
    messages, onScroll, replace, find, toNewest,
    olderIds: useMemo(() => new Set((stretch?.messages ?? older).map((m) => m.id)), [stretch, older]),
    /** The newest message is not in the list. */
    elsewhere: Boolean(stretch),
    bottom: !stretch ? null : failedBelow ? "failed" as const : "more" as const,
    retryBelow: () => { setFailedBelow(false); void loadBelow(); },
    top: !now.full ? null : failed ? "failed" as const : now.more ? "more" as const : "start" as const,
    retry: () => { setFailed(false); void load(); },
  };
}
