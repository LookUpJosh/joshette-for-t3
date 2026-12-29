import { useEffect, type RefObject } from "react";

/**
 * Scrolls a chat while a highlight is dragged to its top or bottom edge. The bars float over the list, so the
 * browser's own scrolling, which waits for the list's real edge, does not come.
 *
 * A mouse is followed by its pointer. An iPhone's grips report no pointer or touch at all, so there only the
 * highlight itself tells: one of its ends moves. Each such move near an edge scrolls until that end has some room,
 * and no further, so a finger held still cannot make the chat run away.
 */

/** How near the edge of the readable part a mouse counts as at it. */
export const BAND = 44;
/** The same for an iPhone's grip. Deeper, so that it is reached before a finger gets to the Cite button, which
 * floats just above the message box and would be in the way (citeTop in cite.ts). */
const GRIP_BAND = 70;
/** How far from the edge an iPhone's moving end is taken, so the grip has somewhere to go next. */
const ROOM = 130;
/** Pixels a second at the edge, and at most. */
const SLOW = 260, FAST = 1500;

export interface Span { top: number; bottom: number }

/** Pixels a second for a mouse at `y`: down is positive. `moved` is how far it has come since it was pressed. */
export function mouseSpeed(y: number, room: Span, moved: number): number {
  const down = y - (room.bottom - BAND), up = room.top + BAND - y;
  if (down > 0 && moved > 8) return Math.min(FAST, SLOW + down * 10);
  if (up > 0 && moved < -8) return -Math.min(FAST, SLOW + up * 10);
  return 0;
}

export interface Ends { startNode: Node; start: number; endNode: Node; end: number }

const order = (a: Node, i: number, b: Node, j: number): number => {
  const x = document.createRange(), y = document.createRange();
  x.setStart(a, i);
  y.setStart(b, j);
  return x.compareBoundaryPoints(Range.START_TO_START, y);
};

/** The one end that moved between two highlights, and which way through the text. Null for a new highlight. */
export function movedEnd(was: Ends | null, now: Ends): { node: Node; offset: number; way: 1 | -1 } | null {
  if (!was || !was.startNode.isConnected || !was.endNode.isConnected) return null;
  const sameStart = was.startNode === now.startNode && was.start === now.start;
  const sameEnd = was.endNode === now.endNode && was.end === now.end;
  if (sameStart === sameEnd) return null;
  const node = sameStart ? now.endNode : now.startNode, offset = sameStart ? now.end : now.start;
  const way = order(node, offset, sameStart ? was.endNode : was.startNode, sameStart ? was.end : was.start);
  return way ? { node, offset, way: way > 0 ? 1 : -1 } : null;
}

/** Where on screen a place in the text is. */
function boxAt(node: Node, offset: number): Span | null {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  let box: DOMRect | undefined = range.getClientRects()[0];
  // WebKit gives nothing for an empty range in some places; the character or element beside it will do.
  if (!box?.height) {
    const length = node.nodeType === 3 ? node.nodeValue!.length : node.childNodes.length;
    if (!length) return null;
    const from = Math.min(offset, length - 1);
    range.setStart(node, from);
    range.setEnd(node, from + 1);
    const all = range.getClientRects();
    box = all[offset >= length ? all.length - 1 : 0];
  }
  return box?.height ? box : null;
}

/** What of the list can be read: between the bar over its top and the message box. */
function roomOf(list: HTMLElement): Span {
  const box = list.getBoundingClientRect(), view = window.visualViewport, from = view?.offsetTop ?? 0;
  const bar = list.parentElement?.querySelector("[data-composer]")?.getBoundingClientRect().top ?? Infinity;
  return {
    top: Math.max(from, box.top + (parseFloat(getComputedStyle(list).paddingTop) || 0)),
    bottom: Math.min(box.bottom, bar, from + (view?.height ?? window.innerHeight)),
  };
}

/** The highlight in this list, if there is one. */
function markIn(list: HTMLElement | null): Selection | null {
  const s = window.getSelection();
  return list && s && !s.isCollapsed && s.rangeCount && list.contains(s.anchorNode) ? s : null;
}

/** Takes a mouse's highlight to the text nearest the pointer that can be read. */
function reach(list: HTMLElement, x: number, y: number, room: Span): void {
  const selection = markIn(list);
  if (!selection) return;
  const box = list.getBoundingClientRect();
  const at = { x: Math.min(Math.max(x, box.left + 2), box.right - 2), y: Math.min(Math.max(y, room.top + 2), room.bottom - 2) };
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = doc.caretPositionFromPoint?.(at.x, at.y), range = position ? null : doc.caretRangeFromPoint?.(at.x, at.y);
  const node = position?.offsetNode ?? range?.startContainer, offset = position?.offset ?? range?.startOffset;
  // Something may lie over the text there, such as the arrow to the newest message.
  if (node && node !== list && list.contains(node)) selection.extend(node, offset);
}

/** `followingRef`: whether the chat keeps to its end (followLatest.ts). Scrolling up from here ends that. */
export function useSelectScroll(listRef: RefObject<HTMLElement | null>, followingRef: RefObject<boolean>): void {
  useEffect(() => {
    let frame = 0, last = 0, carry = 0;
    /** `marking`: the highlight has changed since the button went down, so this drag is making it. */
    let mouse: { x: number; y: number; from: number; marking: boolean } | null = null;
    /** For an iPhone's grips: the end that moved, and where the list is to bring it. */
    let nudge: { node: Node; offset: number; way: 1 | -1 } | null = null;
    let was: Ends | null = null;

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      carry = 0;
    };
    const step = (now: number) => {
      frame = 0;
      const list = listRef.current;
      if (!list) return;
      const seconds = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const room = roomOf(list);
      let speed = 0;
      if (mouse) speed = mouse.marking && markIn(list) ? mouseSpeed(mouse.y, room, mouse.y - mouse.from) : 0;
      else if (nudge && markIn(list) && nudge.node.isConnected) {
        const box = boxAt(nudge.node, nudge.offset);
        const left = !box ? 0 : nudge.way > 0 ? box.bottom - (room.bottom - ROOM) : room.top + ROOM - box.top;
        if (left > 1) speed = nudge.way * Math.min(FAST, SLOW + left * 4);
      }
      // Whole pixels only: a browser may round a smaller step away to nothing.
      carry += speed * seconds;
      const by = Math.trunc(carry);
      carry -= by;
      const before = list.scrollTop;
      // Said outright: a reply that grows at every step would otherwise hide that the reader is going up.
      if (by < 0) followingRef.current = false;
      if (by) list.scrollTop += by;
      // At the end of the list there is nothing left to do until a grip moves again. A held mouse is still watched:
      // a reply or older messages may arrive there, and a still mouse sends nothing to say so.
      if (!speed || (!mouse && by && list.scrollTop === before)) {
        nudge = null;
        carry = 0;
        return;
      }
      if (mouse) reach(list, mouse.x, mouse.y, room);
      frame = requestAnimationFrame(step);
    };
    const run = () => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };

    const down = (e: PointerEvent) => {
      nudge = null;
      stop();
      const list = listRef.current;
      mouse = e.pointerType === "mouse" && e.button === 0 && list?.contains(e.target as Node) ? { x: e.clientX, y: e.clientY, from: e.clientY, marking: false } : null;
    };
    const move = (e: PointerEvent) => {
      if (!mouse) return;
      // The button was let go where the page was not told.
      if (!(e.buttons & 1)) return up();
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    };
    // Safari's engine takes a drag over the message box for one to the very end of the chat. So at an edge the bars
    // let the mouse through to the chat behind them (quotes.css), and the highlight is kept to what can be read.
    const drag = (e: MouseEvent) => {
      const list = listRef.current;
      if (!mouse?.marking || !list || !markIn(list)) return;
      const room = roomOf(list);
      if (!mouseSpeed(e.clientY, room, e.clientY - mouse.from)) return;
      e.preventDefault();
      document.documentElement.toggleAttribute("data-select-drag", true);
      reach(list, e.clientX, e.clientY, room);
      run();
    };
    const up = () => {
      const held = mouse, list = listRef.current;
      mouse = null;
      stop();
      const edge = document.documentElement.hasAttribute("data-select-drag");
      document.documentElement.removeAttribute("data-select-drag");
      // Safari's engine sets the highlight once more on release, by where the text was before the last scroll.
      if (held && edge && list) frame = requestAnimationFrame(() => { frame = 0; reach(list, held.x, held.y, roomOf(list)); });
    };
    const changed = () => {
      const list = listRef.current, selection = markIn(list);
      if (!list || !selection) {
        was = null;
        nudge = null;
        return;
      }
      const r = selection.getRangeAt(0), now = { startNode: r.startContainer, start: r.startOffset, endNode: r.endContainer, end: r.endOffset };
      const moved = movedEnd(was, now);
      was = now;
      if (mouse) {
        mouse.marking = true;
        // The browser may tell of the highlight only after the last movement, and a still mouse says nothing more.
        if (mouseSpeed(mouse.y, roomOf(list), mouse.y - mouse.from)) {
          document.documentElement.toggleAttribute("data-select-drag", true);
          run();
        }
        return;
      }
      if (!moved || !list.contains(moved.node)) return;
      const box = boxAt(moved.node, moved.offset), room = roomOf(list);
      // A finger can only take an end to somewhere on the screen. One that is elsewhere was not dragged there.
      const view = window.visualViewport, from = view?.offsetTop ?? 0;
      const seen = box && box.bottom > from && box.top < from + (view?.height ?? window.innerHeight);
      const near = seen && (moved.way > 0 ? box.bottom > room.bottom - GRIP_BAND : box.top < room.top + GRIP_BAND);
      nudge = near ? moved : null;
      if (near) run();
    };

    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("mousemove", drag, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    document.addEventListener("selectionchange", changed);
    return () => {
      up();
      stop();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("mousemove", drag, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
      document.removeEventListener("selectionchange", changed);
    };
  }, [listRef, followingRef]);
}
