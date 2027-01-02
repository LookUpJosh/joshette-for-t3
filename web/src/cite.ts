import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { DuetQuote } from "../../server/src/types";
import { MAX_QUOTES, MAX_QUOTE_CHARS, cutQuote } from "../../server/src/duet/quotes";
import { filesKey, filesNow, takeFilesForCall } from "./files";
import { backUnder, draftNow, dropArrived, giveBack, holdSending, isUnsure, sentUnder, setDraft, useDraft } from "./drafts";

/**
 * Highlighting part of a message, then copying or citing it. Whatever can be cited sits in an element with
 * `data-cite` (the message's id) and `data-cite-by` ("user" or "assistant").
 */

export interface Passage { messageId: string; by: DuetQuote["by"]; text: string }

const SKIP = "button, svg, style, script, .sr-only, [aria-hidden='true']";
const SPACED = /^(P|H[1-6]|UL|OL|PRE|BLOCKQUOTE|TABLE|HR)$/;
const BLOCK = /^(DIV|LI|TR|SECTION|DL|DT|DD)$/;

/** The number the page shows in front of a list item. The browser draws it, so it is in no text. */
function numberOf(li: HTMLLIElement): string {
  const list = li.parentElement;
  if (!(list instanceof HTMLOListElement)) return "";
  return `${list.start + [...list.children].filter((e) => e.tagName === "LI").indexOf(li)}. `;
}

/** From the first highlighted word to the last. A triple click ends at the start of the next item and takes none of its words. */
function wordsIn(part: Range): Range | null {
  const root = part.commonAncestorContainer, words = document.createRange();
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let any = false;
  for (let n = root.nodeType === 3 ? root : texts.nextNode(); n; n = texts.nextNode()) {
    if (!part.intersectsNode(n) || n.parentElement?.closest(SKIP)) continue;
    const from = n === part.startContainer ? part.startOffset : 0, to = n === part.endContainer ? part.endOffset : n.nodeValue!.length;
    if (!n.nodeValue!.slice(from, to).trim()) continue;
    if (!any) words.setStart(n, from);
    words.setEnd(n, to);
    any = true;
  }
  return any ? words : null;
}

/** Whether the highlight takes in the first word of this item. From the middle on, its number is not part of it. */
function fromStart(li: Element, words: Range): boolean {
  const before = document.createRange();
  before.selectNodeContents(li);
  before.setEnd(words.startContainer, words.startOffset);
  return !before.toString().trim();
}

/** The numbers to show: of the items in the piece, and of those around it. Without `lone`, a single item has none. */
function numbersFor(words: Range, lone: boolean): (li: HTMLLIElement) => string {
  const at = words.commonAncestorContainer, only = lone ? null : (at instanceof Element ? at : at.parentElement)?.closest("li");
  return (li) => (only && li.contains(only)) || !words.intersectsNode(li) || (li.contains(words.startContainer) && !fromStart(li, words)) ? "" : numberOf(li);
}

/** The words of a piece of a message as they read on screen: paragraphs apart, cells split by tabs, no buttons. */
function wordsOf(root: Node, keepSpaces: boolean, number = ""): string {
  let out = "", breaks = 0;
  const add = (text: string, exact: boolean) => {
    let t = exact ? text : text.replace(/[ \t\r\n\f]+/g, " ");
    if (!exact && (!out || breaks || /\s$/.test(out))) t = t.replace(/^ /, "");
    if (!t) return;
    if (breaks && out) {
      out = out.replace(/ +$/, "");
      out += "\n".repeat(Math.max(0, breaks - /\n*$/.exec(out)![0].length));
    }
    breaks = 0;
    out += number + t;
    number = "";
  };
  const walk = (node: Node, exact: boolean) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { add(child.nodeValue ?? "", exact); continue; }
      if (child.nodeType !== 1) continue;
      const el = child as Element, tag = el.tagName;
      if (el.matches(SKIP)) continue;
      if (tag === "BR") { out = out.replace(/ +$/, "") + "\n"; continue; }
      if (tag === "TD" || tag === "TH") {
        if (el.previousElementSibling) { breaks = 0; out = out.replace(/ +$/, "") + "\t"; }
        add(wordsOf(el, false).replace(/\s+/g, " "), true);
        continue;
      }
      const gap = SPACED.test(tag) ? 2 : BLOCK.test(tag) ? 1 : 0;
      breaks = Math.max(breaks, gap);
      // It waits for the item's first word, so an item without words leaves no bare number.
      if (tag === "LI") number += (el as HTMLElement).dataset.number ?? "";
      walk(el, exact || tag === "PRE" || el.classList.contains("whitespace-pre-wrap"));
      if (tag === "LI") number = "";
      breaks = Math.max(breaks, gap);
    }
  };
  walk(root, keepSpaces);
  return out.trimEnd();
}

/** The highlighted part of each message in the list, wherever the highlight itself begins and ends. */
function partsIn(list: Element | null, selection: Selection | null): Array<{ el: HTMLElement; part: Range }> {
  if (!list || !selection || selection.isCollapsed || !selection.rangeCount) return [];
  const range = selection.getRangeAt(0), out: Array<{ el: HTMLElement; part: Range }> = [];
  if (!range.intersectsNode(list)) return [];
  for (const el of list.querySelectorAll<HTMLElement>("[data-cite]")) {
    if (!range.intersectsNode(el)) continue;
    const part = document.createRange();
    part.selectNodeContents(el);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    if (!part.collapsed) out.push({ el, part });
  }
  return out;
}

/** Where the highlighted words are. A highlight dragged past a message reaches further than they do. */
export function markedBox(list: Element | null, selection: Selection | null): { top: number; bottom: number } {
  const boxes = partsIn(list, selection).map(({ part }) => part.getBoundingClientRect()).filter((b) => b.height);
  return { top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)) };
}

/**
 * What is highlighted in this list, message by message. The buttons and labels between messages are left out.
 * `lone`: a highlight inside a single numbered item gets its number too. A quote of step 3 should say so; a copied command should not.
 */
export function passagesIn(list: Element | null, selection: Selection | null, lone = true): Passage[] {
  const out: Passage[] = [];
  for (const { el, part } of partsIn(list, selection)) {
    const at = part.commonAncestorContainer, within = at instanceof Element ? at : at.parentElement;
    if (within?.closest(SKIP)) continue;
    const words = wordsIn(part);
    if (!words) continue;
    // A copied list no longer knows where it began, so each item's number is noted on the copy.
    const piece = part.cloneContents(), number = numbersFor(words, lone);
    const items = [...(within?.querySelectorAll("li") ?? [])].filter((li) => part.intersectsNode(li));
    piece.querySelectorAll("li").forEach((li, i) => { if (items[i]) li.dataset.number = number(items[i]); });
    let around = "";
    for (let li = within?.closest("li"); li && el.contains(li); li = li.parentElement?.closest("li")) around = number(li) + around;
    const text = wordsOf(piece, Boolean(within?.closest("pre, .whitespace-pre-wrap")), around);
    if (!text.trim()) continue;
    const messageId = el.dataset.cite!, last = out.at(-1);
    // A reply's text and its cards are one message.
    if (last && messageId && last.messageId === messageId) last.text += `\n\n${text}`;
    else out.push({ messageId, by: el.dataset.citeBy === "user" ? "user" : "assistant", text });
  }
  return out;
}

export const CITE_HEIGHT = 44;
/** The round grip at each end of an iPhone selection, and the phone's own menu, which prefers to sit above it. */
const GRIP = 28, MENU = 64;

/** Just above the message box, or under the top controls when the end of the highlight, with its grip, is down there. */
export function citeTop(marked: { top: number; bottom: number }, room: { top: number; bottom: number }): number {
  const low = room.bottom - CITE_HEIGHT - 8, high = room.top + 8;
  const covers = marked.bottom + GRIP > low && marked.top - GRIP < low + CITE_HEIGHT;
  const free = marked.top - GRIP - MENU > high + CITE_HEIGHT;
  return Math.max(8, covers && free ? high : low);
}

/** One list per line: a list that was being sent when the page closed is put back as a line of its own. */
export const readQuotesDraft = (raw: string): DuetQuote[] => raw.split("\n").flatMap((line) => {
  try {
    const list: unknown = JSON.parse(line);
    return Array.isArray(list) ? list.filter((q): q is DuetQuote => typeof q?.text === "string") : [];
  } catch { return []; }
});
const draftKey = (key: string) => `quotes:${key}`;
const pack = (quotes: DuetQuote[]) => (quotes.length ? JSON.stringify(quotes) : "");
const isSame = (a: DuetQuote, b: DuetQuote) => a.messageId === b.messageId && a.text === b.text;
/** Quotes that are on their way, for a page that closes meanwhile. Call the result once that is settled. */
export const holdQuotes = (key: string, quotes: DuetQuote[], id?: string) => holdSending(draftKey(key), pack(quotes), id);
/** Whether the next message starts with fresh context. It is part of the message, so it is kept with the words. */
export const freshKey = (key: string) => `fresh:${key}`;
const parts = (key: string) => [key, draftKey(key), filesKey(key), freshKey(key)];
/** Words, quotes and files that came back although Zeus had them. Says whether any left the box. */
export const dropArrivedDraft = (key: string, arrived: (id: string) => boolean): boolean => parts(key).map((k) => dropArrived(k, arrived)).some(Boolean);
export const nothingAttached = (key: string): boolean => !filesNow(key) && !readQuotesDraft(draftNow(draftKey(key))).length;
export const mayHaveArrived = (key: string): boolean => parts(key).some(isUnsure);
/** The id of an earlier try, when exactly this message came back from it. Under that id it cannot arrive twice. */
export function triedBefore(key: string, text: string): string | undefined {
  const quotes = pack(readQuotesDraft(draftNow(draftKey(key))).slice(0, MAX_QUOTES)), files = filesNow(key);
  const id = text ? sentUnder(key, text) : sentUnder(filesKey(key), files) ?? sentUnder(draftKey(key), quotes);
  return id && backUnder(key, id) === text && Boolean(backUnder(freshKey(key), id)) === Boolean(draftNow(freshKey(key))) && backUnder(draftKey(key), id) === quotes && backUnder(filesKey(key), id) === files ? id : undefined;
}

/** What waits in a message box that is not on screen, for the next thing said in a call. */
export async function takeForCall(key: string, waitMs: number, id?: string) {
  const files = await takeFilesForCall(key, waitMs, id), quotes = readQuotesDraft(draftNow(draftKey(key)));
  const cited = quotes.slice(0, MAX_QUOTES);
  if (cited.length) setDraft(draftKey(key), pack(quotes.slice(MAX_QUOTES)));
  if (!files.files.length && !cited.length && !files.missed.length) return null;
  return {
    attachments: files.files, quotes: cited, missed: files.missed,
    settle: (ok: boolean) => {
      files.settled();
      if (ok) return;
      giveBack(draftKey(key), pack(cited), id);
      files.giveBack();
    },
  };
}

/** The quotes waiting above the message box of one chat or session. They are kept like the text typed in it. */
export function useQuotes(boxRef: RefObject<HTMLTextAreaElement | null>, key: string) {
  const [raw, setRaw] = useDraft(draftKey(key));
  const quotes = useMemo(() => readQuotesDraft(raw), [raw]);
  const setQuotes = useCallback((next: (cur: DuetQuote[]) => DuetQuote[]) => setRaw((cur) => pack(next(readQuotesDraft(cur)))), [setRaw]);
  const [full, setFull] = useState(false);
  const now = useRef(quotes);
  now.current = quotes;
  useEffect(() => setFull(false), [key]);

  const cite = useCallback((passages: Passage[]) => {
    const fresh = passages.map((p): DuetQuote => ({ ...cutQuote(p.text), by: p.by, messageId: p.messageId || undefined }))
      .filter((q) => !now.current.some((o) => isSame(o, q)));
    const room = Math.max(0, MAX_QUOTES - now.current.length);
    const all = now.current = [...now.current, ...fresh.slice(0, room)];
    setQuotes(() => all);
    setFull(fresh.length > room);
    // Within the tap itself: an iPhone opens its keyboard only then.
    const box = boxRef.current;
    box?.focus({ preventScroll: true });
    box?.setSelectionRange(box.value.length, box.value.length);
  }, [boxRef, setQuotes]);

  /** Hands over what fits in one message; the rest waits for the next. `giveBack` undoes that when it was not sent. */
  const take = useCallback(() => {
    const taken = now.current.slice(0, MAX_QUOTES), rest = now.current.slice(MAX_QUOTES);
    now.current = rest;
    setQuotes(() => rest);
    setFull(false);
    return taken;
  }, [setQuotes]);
  const giveBackTo = useCallback((taken: DuetQuote[], id?: string) => {
    if (!taken.length) return;
    if (now.current.some((q) => taken.some((o) => isSame(o, q)))) setQuotes((cur) => cur.filter((q) => !taken.some((o) => isSame(o, q))));
    giveBack(draftKey(key), pack(taken), id);
  }, [setQuotes, key]);
  const remove = useCallback((quote: DuetQuote) => { setFull(false); setQuotes((cur) => cur.filter((q) => !isSame(q, quote))); }, [setQuotes]);
  const note = quotes.length > MAX_QUOTES ? `A message can hold ${MAX_QUOTES} quotes. The rest stay here for the next one.`
    : full ? `A message can hold ${MAX_QUOTES} quotes. Remove one to add another.` : "";
  return { quotes, note, cite, take, giveBack: giveBackTo, remove };
}

export const shortenedNote = `Shortened to the first ${MAX_QUOTE_CHARS.toLocaleString("en-US")} characters`;

const marksIn = (el: Element | null | undefined, selection = window.getSelection()): Selection | null =>
  el && selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(el) ? selection : null;

/** `live`: still being written, so its pictures are not there yet. It belongs to these words and waits with them. */
export interface Words { content: string; detail?: string; live: boolean }

/**
 * The words a bubble shows. Redrawing highlighted text clears the highlight, so while the part that would change is
 * highlighted the bubble keeps what it had, and catches up once the highlight is gone. `ref` holds the drawn text;
 * `grows` says that new words only ever come after the old ones.
 */
export function useSteadyWords(ref: RefObject<HTMLElement | null>, next: Words, grows: boolean): Words {
  const shown = useRef(next);
  const [, redraw] = useState(0);
  const same = next.content === shown.current.content && next.detail === shown.current.detail && next.live === shown.current.live;
  let held = false;
  if (!same) {
    const marked = marksIn(ref.current);
    const added = grows && !next.detail && !shown.current.detail && next.content.startsWith(shown.current.content);
    // Markdown that grows changes only its last block.
    held = Boolean(marked && !(added && ref.current?.lastElementChild && !marksIn(ref.current.lastElementChild, marked)));
    if (!held) shown.current = next;
  }
  useEffect(() => {
    if (!held) return;
    const look = () => { if (!marksIn(ref.current)) redraw((n) => n + 1); };
    document.addEventListener("selectionchange", look);
    look();
    return () => document.removeEventListener("selectionchange", look);
  }, [held, ref]);
  return shown.current;
}

/** Brings a message to the top of what can be read and lights it up for a moment. */
export function showMessage(list: HTMLElement, el: HTMLElement): void {
  const pad = parseFloat(getComputedStyle(list).paddingTop) || 0;
  list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - pad - 8;
  el.animate?.([{ outlineColor: "var(--accent)" }, { outlineColor: "var(--accent)", offset: 0.6 }, { outlineColor: "transparent" }].map((f) =>
    ({ ...f, outlineStyle: "solid", outlineWidth: "2px", outlineOffset: "3px" })), 1800);
}

const HOLD_MS = 2500;
/** Pictures and cards above a message just shown keep growing for a moment. Keeps it where it is until then, or a touch. */
export function holdInPlace(list: HTMLElement, el: HTMLElement): void {
  const away = () => el.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const inside = list.firstElementChild, at = away(), events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
  if (!inside || typeof ResizeObserver === "undefined") return;
  let height = list.scrollHeight;
  const watch = new ResizeObserver(() => {
    height = list.scrollHeight;
    if (el.isConnected) list.scrollTop += away() - at;
  });
  // Something else took the chat elsewhere, such as sending a message or the button to the newest.
  const moved = () => { if (list.scrollHeight === height && Math.abs(away() - at) > 2) stop(); };
  const stop = () => {
    window.clearTimeout(timer);
    watch.disconnect();
    list.removeEventListener("scroll", moved);
    for (const e of events) list.removeEventListener(e, stop);
  };
  const timer = window.setTimeout(stop, HOLD_MS);
  watch.observe(inside);
  list.addEventListener("scroll", moved, { passive: true });
  for (const e of events) list.addEventListener(e, stop, { passive: true });
}
