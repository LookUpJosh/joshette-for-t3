import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** Closer to the end than this counts as being there. */
const AT_END = 40;

export interface ScrollSpot { top: number; height: number; view: number }
const left = (s: ScrollSpot) => s.height - s.top - s.view;

/**
 * Whether the chat keeps showing the newest line after a scroll. Only the reader moving up turns it
 * off. Content that grows, the keyboard and our own scrolling all leave a gap below too, and none of
 * them means the reader wants to stay where they are.
 */
export function stillFollowing(was: boolean, before: ScrollSpot, now: ScrollSpot): boolean {
  if (left(now) <= AT_END) return true;
  // The browser also moves up by itself when the content or the screen changes size, for example when
  // sending empties the message box just as a long reply lands. A reader's own move changes neither.
  const movedUp = now.top < before.top - 1 && now.height === before.height && now.view === before.view;
  return was && !movedUp;
}

const spot = (el: HTMLElement): ScrollSpot => ({ top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight });

/**
 * Keeps the end of a chat in view as it changes, for as long as the reader is there: reply buttons,
 * pictures and cards that arrive late, a taller message box, the keyboard. `key` names the chat; a
 * different one opens at its end. While `elsewhereRef` is set the list ends before the newest message, so its end is not it.
 */
export function useFollowLatest(listRef: RefObject<HTMLElement | null>, key: string, elsewhereRef?: RefObject<boolean>) {
  const followingRef = useRef(true);
  const lastRef = useRef<ScrollSpot>({ top: 0, height: 0, view: 0 });
  /** Set while we take the reader to an older message: what loads above scrolls the list, and that is not theirs. */
  const awayRef = useRef(false);
  const openedRef = useRef(0);
  const timerRef = useRef(0);
  const [away, setAway] = useState(false);

  const note = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const now = spot(el);
    followingRef.current = !awayRef.current && !elsewhereRef?.current && stillFollowing(followingRef.current, lastRef.current, now);
    lastRef.current = now;
    setAway(Boolean(elsewhereRef?.current) || (!followingRef.current && left(now) > 140 && now.height > now.view + 220));
  }, [listRef, elsewhereRef]);

  const toEnd = useCallback((smooth = true) => {
    const el = listRef.current;
    if (!el) return;
    window.clearTimeout(timerRef.current);
    const glide = smooth && !document.hidden && Date.now() - openedRef.current > 1000 &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!glide) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    // A glide can be cut short, or end where the end used to be. Finish the job once it stops.
    let top = -1;
    const finish = () => {
      if (!followingRef.current) return;
      if (el.scrollTop !== top) {
        top = el.scrollTop;
        timerRef.current = window.setTimeout(finish, 150);
      } else if (left(spot(el)) > 1) el.scrollTop = el.scrollHeight;
    };
    timerRef.current = window.setTimeout(finish, 150);
  }, [listRef]);

  /** The reader sent something or asked for the newest, wherever they were. */
  const follow = useCallback(() => {
    awayRef.current = false;
    followingRef.current = true;
    setAway(false);
    toEnd();
  }, [toEnd]);

  /** Stops following until the result is called. */
  const leave = useCallback(() => {
    awayRef.current = true;
    followingRef.current = false;
    return () => { awayRef.current = false; };
  }, []);

  useEffect(() => {
    awayRef.current = false;
    openedRef.current = Date.now();
    followingRef.current = true;
    setAway(false);
    toEnd(false);
  }, [key, toEnd]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    let { height, view } = spot(el);
    const changed = () => {
      const now = spot(el);
      const resized = now.view !== view;
      if (now.height === height && !resized) return;
      height = now.height;
      view = now.view;
      // The box or the keyboard moves at once, so the chat has to as well.
      if (followingRef.current) toEnd(!resized);
      else note();
    };
    const back = () => {
      if (!document.hidden && followingRef.current) toEnd(false);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(changed);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    return () => {
      observer?.disconnect();
      window.clearTimeout(timerRef.current);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", back);
    };
  }, [listRef, note, toEnd]);

  return { followingRef, away, onScroll: note, follow, leave };
}
