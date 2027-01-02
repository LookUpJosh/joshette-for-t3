import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Quote, X } from "lucide-react";
import type { DuetQuote } from "../../../server/src/types";
import { citeTop, markedBox, passagesIn, shortenedNote, type Passage } from "../cite";

/** A highlight counts once it has stopped changing for this long. */
const CALM_MS = 150;

/**
 * Appears while part of a message in `listRef` is highlighted. A web page cannot add to the iPhone's own menu, so this
 * keeps clear of it instead. It also makes the system's Copy give plain, clean text.
 */
export const CiteButton: React.FC<{ listRef: React.RefObject<HTMLElement | null>; onCite: (passages: Passage[]) => void }> = ({ listRef, onCite }) => {
  const [found, setFound] = useState<{ passages: Passage[]; top: number; left: number } | null>(null);
  const foundRef = useRef(found);
  foundRef.current = found;
  // From finger down until the tap is over the button stays as it is, even if the phone drops the highlight first.
  const pressed = useRef(false);

  /** The highlight may have changed since the button was last placed. */
  const refresh = () => {
    const passages = passagesIn(listRef.current, window.getSelection());
    if (foundRef.current && passages.length) foundRef.current = { ...foundRef.current, passages };
  };
  const cite = () => {
    refresh();
    const passages = foundRef.current?.passages;
    pressed.current = false;
    if (!passages) return;
    foundRef.current = null;
    setFound(null);
    window.getSelection()?.removeAllRanges();
    onCite(passages);
  };
  const citeRef = useRef(cite);
  citeRef.current = cite;

  useEffect(() => {
    let timer = 0, dragging = false;
    const look = () => {
      const list = listRef.current, selection = window.getSelection();
      if (pressed.current || dragging) return;
      const passages = passagesIn(list, selection);
      if (!list || !passages.length) return setFound(null);
      const box = list.getBoundingClientRect(), view = window.visualViewport, from = view?.offsetTop ?? 0;
      const bar = list.parentElement?.querySelector("[data-composer]")?.getBoundingClientRect().top ?? Infinity;
      setFound({
        passages, left: box.left + box.width / 2,
        top: citeTop(markedBox(list, selection), {
          top: Math.max(from, box.top + (parseFloat(getComputedStyle(list).paddingTop) || 0)),
          bottom: Math.min(from + (view?.height ?? window.innerHeight), bar),
        }),
      });
    };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(look, CALM_MS); };
    // Scrolling moves the highlight, but a chat scrolls all the time without one.
    const moved = () => { if (foundRef.current) later(); };
    const down = (e: PointerEvent) => { if (e.pointerType === "mouse" && e.button === 0) dragging = true; };
    const up = () => {
      dragging = false;
      // A tap's own events come first. Without one, for example after sliding off, the button is let go here.
      if (pressed.current) window.setTimeout(() => { pressed.current = false; look(); }, 400);
      else later();
    };
    const key = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== "KeyQ" || !foundRef.current) return;
      e.preventDefault();
      citeRef.current();
    };
    const copy = (e: ClipboardEvent) => {
      if ((e.target as Element | null)?.closest?.("input, textarea")) return;
      const text = passagesIn(listRef.current, window.getSelection(), false).map((p) => p.text).join("\n\n");
      if (!text || !e.clipboardData) return;
      e.clipboardData.setData("text/plain", text);
      e.preventDefault();
    };
    document.addEventListener("selectionchange", later);
    document.addEventListener("copy", copy);
    window.addEventListener("scroll", moved, { capture: true, passive: true });
    window.addEventListener("resize", moved);
    window.visualViewport?.addEventListener("resize", moved);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", later);
      document.removeEventListener("copy", copy);
      window.removeEventListener("scroll", moved, { capture: true });
      window.removeEventListener("resize", moved);
      window.visualViewport?.removeEventListener("resize", moved);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("keydown", key);
    };
  }, [listRef]);

  return (
    <>
      <span role="status" className="sr-only">{found ? "Text highlighted. Press Alt+Q to cite it." : ""}</span>
      {found && createPortal(
        <button
          type="button"
          data-cite-button
          className="duet-cite"
          style={{ top: found.top, left: found.left }}
          onPointerDown={() => { refresh(); pressed.current = true; }}
          // A mouse press would otherwise clear the highlight.
          onMouseDown={(e) => e.preventDefault()}
          // Before the click an iPhone makes up afterwards, which may never come once the highlight is gone.
          onTouchEnd={(e) => {
            e.preventDefault();
            const { clientX, clientY } = e.changedTouches[0], r = e.currentTarget.getBoundingClientRect();
            if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) cite();
          }}
          onClick={cite}
          aria-keyshortcuts="Alt+Q"
          title="Reply to the highlighted text (Alt+Q)"
        >
          <Quote className="h-4 w-4" />
          Cite
        </button>,
        document.body,
      )}
    </>
  );
};

const who = (q: DuetQuote, other: string) => (q.by === "user" ? "You" : other);

/** The quotes that go with the next message. */
export const QuoteDrafts: React.FC<{ quotes: DuetQuote[]; note: string; other: string; onRemove: (quote: DuetQuote) => void }> = ({ quotes, note, other, onRemove }) => {
  const listRef = useRef<HTMLDivElement>(null), had = useRef(quotes.length);
  // The list scrolls once it is long, and what was just added, or the reason it was not, is at its end.
  useEffect(() => {
    if (listRef.current && (note || quotes.length > had.current)) listRef.current.scrollTop = listRef.current.scrollHeight;
    had.current = quotes.length;
  }, [quotes.length, note]);
  return quotes.length || note ? (
    <div ref={listRef} className="duet-quote-drafts">
      {quotes.map((q, i) => (
        <div key={`${q.messageId} ${q.text}`} className="duet-quote duet-quote-draft">
          <div className="min-w-0 flex-1">
            <div className="duet-quote-who">{who(q, other)}</div>
            <div className="duet-quote-text">{q.text}</div>
            {q.shortened && <div className="duet-quote-note">{shortenedNote}</div>}
          </div>
          <button type="button" className="duet-quote-remove" onClick={() => onRemove(q)} aria-label={`Remove quote ${i + 1}`}>
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <div role="status" className="duet-quote-note px-1 empty:hidden">{note}</div>
    </div>
  ) : null;
};

/** The quotes above a message that was sent with them. Tapping one shows where it came from. */
export const SentQuotes: React.FC<{ quotes?: DuetQuote[]; other: string; onShow?: (quote: DuetQuote) => void }> = ({ quotes, other, onShow }) =>
  quotes?.length ? (
    <div className="duet-sent-quotes">
      {quotes.map((q, i) => {
        const inside = <>
          <span className="duet-quote-who">{who(q, other)}</span>
          <span className="duet-quote-text">{q.text}</span>
          {q.shortened && <span className="duet-quote-note">{shortenedNote}</span>}
        </>;
        return q.messageId && onShow
          ? <button key={i} type="button" className="duet-quote" title="Show the original message" onClick={(e) => { e.stopPropagation(); onShow(q); }}>{inside}</button>
          : <div key={i} className="duet-quote">{inside}</div>;
      })}
    </div>
  ) : null;
