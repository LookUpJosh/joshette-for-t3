import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** A block of the text as the reader last saw it: what it said, what kind it was, and which one it was in the list. */
export interface Place { text: string; tag: string; index: number; offset: number }

/** The block that is the same one in the new text. Where the same words occur twice, the one nearest the old position. */
export function findBlock(blocks: Array<{ text: string; tag: string }>, was: Pick<Place, "text" | "tag" | "index">): number {
  let best = -1;
  blocks.forEach((b, i) => {
    if (b.text === was.text && b.tag === was.tag && (best < 0 || Math.abs(i - was.index) < Math.abs(best - was.index))) best = i;
  });
  return best;
}

const blockText = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
const blocksOf = (body: Element) => [...body.children].map((el) => ({ el, text: blockText(el), tag: el.tagName }));

/**
 * When a document changes under the reader (Zeus edits it, or an older version is put back), the line they were reading
 * stays where it is on the screen. Blocks above it may grow or shrink; the browser's own anchoring is not in Safari.
 * `body` holds the blocks as its children. `key` changes whenever the text does.
 */
export function useKeepPlace(scroller: RefObject<HTMLElement | null>, body: RefObject<HTMLElement | null>, key: string) {
  const place = useRef<Place | null>(null);

  // What the reader is looking at, noted as they scroll.
  useEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const note = () => {
      const b = body.current;
      if (!b) return;
      const top = list.getBoundingClientRect().top;
      const blocks = blocksOf(b);
      const index = blocks.findIndex(({ el }) => el.getBoundingClientRect().bottom > top + 4);
      place.current = index < 0 || list.scrollTop < 8 ? null
        : { text: blocks[index].text, tag: blocks[index].tag, index, offset: blocks[index].el.getBoundingClientRect().top - top };
    };
    note();
    list.addEventListener("scroll", note, { passive: true });
    return () => list.removeEventListener("scroll", note);
  }, [scroller, body]);

  const last = useRef(key);
  useLayoutEffect(() => {
    if (last.current === key) return;
    last.current = key;
    const list = scroller.current, b = body.current, was = place.current;
    if (!list || !b || !was) return;
    const blocks = blocksOf(b), at = findBlock(blocks, was);
    // Gone from the text: stay at the same distance from the top, as before.
    if (at < 0) return;
    const now = blocks[at].el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTop += now - was.offset;
    place.current = { ...was, index: at };
  }, [key, scroller, body]);
}
