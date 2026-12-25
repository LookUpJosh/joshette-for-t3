import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { DuetMessage } from "../../server/src/types";
import { api } from "./api";
import { onComeBack, present } from "./presence";

/**
 * The "New" line: where the reader left off. It is placed once, when a chat opens, before the first message from
 * Zeus that came after the last one they had on screen, and then stays put however much arrives.
 */

/** The message the line goes before, or null when Zeus has said nothing since `lastRead`. */
export function findNewLine(messages: DuetMessage[], lastRead: string | undefined): string | null {
  if (!lastRead || !messages.length) return null;
  // A saved one that has slid out of the list is older than everything in it.
  const from = messages.findIndex((m) => m.id === lastRead) + 1;
  const first = messages.slice(from).find((m) => m.role === "assistant" && (m.content?.trim() || m.cards?.length || m.attachments?.length));
  return first?.id ?? null;
}

/** What the chat looked like when it opened. */
export interface OpenedChat { channelId: string; lineId: string | null; known: Set<string> }

export const openChat = (channelId: string, live: DuetMessage[], lastRead: string | undefined): OpenedChat =>
  ({ channelId, lineId: findNewLine(live, lastRead), known: new Set(live.map((m) => m.id)) });

/** Sending something clears the line: a message from the reader that was not there when the chat opened. */
export const lineCleared = (opened: OpenedChat, messages: DuetMessage[]): boolean =>
  messages.some((m) => m.role === "user" && !opened.known.has(m.id));

export interface LineMeasure {
  /** Distance from the top of the scrolling content to the line. */
  lineTop: number;
  height: number;
  view: number;
  /** Room at the top (the buttons) and the bottom (the message box) that text never sits in. */
  padTop: number;
  padBottom: number;
}

/**
 * Where to scroll so the line sits near the top, or null when everything after it fits on one screen and the chat
 * should open at its end as always.
 */
export function lineScrollTop({ lineTop, height, view, padTop, padBottom }: LineMeasure): number | null {
  const room = view - padTop - padBottom;
  if (height - padBottom - lineTop <= room) return null;
  return Math.max(0, Math.min(lineTop - padTop - 12, height - view));
}

/** The newest message that was really on screen: the last one whose bottom edge is in view, or the last at all at the end. */
export function lastSeenId(rows: { id: string; bottom: number; streaming?: boolean }[], visibleBottom: number, atEnd: boolean): string | null {
  const done = rows.filter((r) => !r.streaming);
  if (atEnd) return done.at(-1)?.id ?? null;
  // Up to the first one not yet seen. The rows are in the order the messages came, which is not always the order on
  // screen: what the summary shows stands above older messages.
  const unseen = done.findIndex((r) => r.bottom > visibleBottom + 2);
  return (unseen < 0 ? done.at(-1) : done[unseen - 1])?.id ?? null;
}

/** Coming back after this long counts as opening the chat again. */
const AWAY_MS = 60_000;
/** Coming back to the app after a while is opening it again. */
export function onReturn(back: () => void): () => void {
  let hiddenAt = 0;
  const onVisible = () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!hiddenAt || Date.now() - hiddenAt < AWAY_MS) return;
    hiddenAt = 0;
    back();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => document.removeEventListener("visibilitychange", onVisible);
}
/** Pictures and cards above the line keep growing for a moment. Until then the line is put back where it belongs. */
const SETTLE_MS = 2500;
const REPORT_MS = 600;

/**
 * Keeps the line for the open chat, scrolls to it when there is a lot to read, and saves how far the reader got.
 * `live` is the chat's own messages, `marker` what the server has saved for it.
 */
export function useNewLine(
  listRef: RefObject<HTMLElement | null>,
  followingRef: RefObject<boolean>,
  channelId: string,
  live: DuetMessage[],
  marker: string | undefined,
  /** True while the chat is being opened at a message the reader asked for, so the line must not take them elsewhere. */
  jumpingRef?: RefObject<boolean>,
) {
  const [opened, setOpened] = useState(() => openChat(channelId, live, marker));
  const latest = useRef({ live, marker, channelId });
  latest.current = { live, marker, channelId };
  if (opened.channelId !== channelId) setOpened(openChat(channelId, live, marker));
  const [cleared, setCleared] = useState<OpenedChat | null>(null);
  if (!cleared && opened.lineId && lineCleared(opened, live)) setCleared(opened);
  const lineId = opened.lineId && cleared !== opened ? opened.lineId : null;

  useEffect(() => onReturn(() => {
    const now = latest.current;
    setOpened(openChat(now.channelId, now.live, now.marker));
    setCleared(null);
  }), []);

  // With a lot to read, the line goes near the top. Runs after useFollowLatest's own jump to the end.
  useEffect(() => {
    const list = listRef.current;
    if (!list || !opened.lineId) return;
    const place = (): boolean => {
      const line = list.querySelector<HTMLElement>("[data-new-line]");
      if (!line || jumpingRef?.current) return false;
      const box = list.getBoundingClientRect(), style = getComputedStyle(list);
      const top = lineScrollTop({
        lineTop: line.getBoundingClientRect().top - box.top + list.scrollTop,
        height: list.scrollHeight, view: list.clientHeight,
        padTop: parseFloat(style.paddingTop) || 0, padBottom: parseFloat(style.paddingBottom) || 0,
      });
      if (top === null) return false;
      followingRef.current = false;
      list.scrollTop = top;
      return true;
    };
    if (!place()) return;
    let settled = false;
    const stop = () => { settled = true; };
    const timer = window.setTimeout(stop, SETTLE_MS);
    const keep = () => { if (jumpingRef?.current) stop(); if (!settled) place(); };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(keep);
    if (list.firstElementChild) observer?.observe(list.firstElementChild);
    const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    for (const e of events) list.addEventListener(e, stop, { passive: true });
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
      for (const e of events) list.removeEventListener(e, stop);
    };
  }, [opened, listRef, followingRef, jumpingRef]);

  // Save how far the reader has got, without moving the line.
  const reported = useRef({ channelId: "", id: "" });
  // Zeus had saved what was reported and now has something else: a reply took the place of a message that was
  // seen, or another device is further on. What is on screen here is told again; Zeus ignores what is not newer.
  const confirmed = useRef(false);
  if (reported.current.channelId === channelId && marker === reported.current.id) confirmed.current = true;
  else if (confirmed.current) {
    confirmed.current = false;
    reported.current = { channelId: "", id: "" };
  }
  const timer = useRef(0);
  const report = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const list = listRef.current;
      // A screen nobody is at has shown nothing to anybody: see presence.ts.
      if (!list || document.hidden || !present()) return;
      const box = list.getBoundingClientRect();
      const visibleBottom = box.bottom - (parseFloat(getComputedStyle(list).paddingBottom) || 0) + 12;
      const byId = new Map(latest.current.live.map((m) => [m.id, m]));
      const rows = [...list.querySelectorAll<HTMLElement>("[data-msg]")].flatMap((el) => {
        const id = el.dataset.msg!, m = byId.get(id);
        return m ? [{ id, bottom: el.getBoundingClientRect().bottom, streaming: m.streaming }] : [];
      });
      const place = new Map(latest.current.live.map((m, i) => [m.id, i]));
      rows.sort((a, b) => place.get(a.id)! - place.get(b.id)!);
      const id = lastSeenId(rows, visibleBottom, Boolean(followingRef.current));
      const was = reported.current;
      if (!id || (was.channelId === latest.current.channelId && was.id === id)) return;
      // Only forward: the server ignores anything not newer, but there is no need to ask.
      const order = latest.current.live.findIndex((m) => m.id === id), before = latest.current.live.findIndex((m) => m.id === was.id);
      if (was.channelId === latest.current.channelId && order <= before) return;
      reported.current = { channelId: latest.current.channelId, id };
      void api.markChannelRead(latest.current.channelId, id).catch(() => { reported.current = was; });
    }, REPORT_MS);
  }, [listRef, followingRef]);

  useEffect(() => {
    const list = listRef.current;
    list?.addEventListener("scroll", report, { passive: true });
    document.addEventListener("visibilitychange", report);
    // Back at the screen: what is on it counts as read at once.
    const stop = onComeBack(report);
    return () => {
      stop();
      list?.removeEventListener("scroll", report);
      document.removeEventListener("visibilitychange", report);
      window.clearTimeout(timer.current);
    };
  }, [listRef, report]);
  // New messages, a new chat, or the line placed: look again.
  useEffect(report, [report, channelId, live.length, live.at(-1)?.id, live.at(-1)?.streaming, opened, marker]);

  return { lineId };
}
