import { useEffect, useLayoutEffect, type KeyboardEvent, type RefObject } from "react";

/** On a phone or tablet Return starts a new line and the Send button sends. With a mouse, Enter sends. */
const touch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export const returnKeyHint = (): "enter" | "send" => (touch() ? "enter" : "send");

type Key = Pick<KeyboardEvent, "key" | "shiftKey" | "metaKey" | "ctrlKey"> & { nativeEvent: { isComposing?: boolean } };

/** Whether this key press sends the message. Ctrl/Cmd+Enter always does, Shift+Enter never. */
export function sendsMessage(e: Key, onTouch = touch()): boolean {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return false;
  return e.metaKey || e.ctrlKey || !onTouch;
}

/** Makes a box as tall as its text. The CSS limit of the box stops it. */
export function fitToText(box: HTMLTextAreaElement): void {
  const at = box.scrollTop;
  box.style.height = "auto";
  if (box.value) box.style.height = `${box.scrollHeight}px`;
  // Measuring resets the inner scroll. Stay with the cursor when typing at the end.
  box.scrollTop = box.selectionEnd === box.value.length ? box.scrollHeight : at;
}

/**
 * Keeps the message box as tall as its text: one line when empty, then a line at a time up to the
 * CSS limit on `.duet-composer-input`, after which it scrolls inside. The chat moves up with it.
 */
export function useGrowingBox(boxRef: RefObject<HTMLTextAreaElement | null>, value: string, chat: {
  scrollRef: RefObject<HTMLElement | null>;
  nearBottomRef: RefObject<boolean>;
  /** The composer, when it floats over the chat. Its height is shared as `--composer-height`. */
  overlayRef?: RefObject<HTMLElement | null>;
}) {
  const { scrollRef, nearBottomRef, overlayRef } = chat;

  const fit = () => {
    if (boxRef.current) fitToText(boxRef.current);
  };

  useLayoutEffect(fit, [value]);

  useEffect(() => {
    const box = boxRef.current;
    const composer = overlayRef?.current ?? box;
    if (!box || !composer || typeof ResizeObserver === "undefined") return;
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth !== width) {
        width = box.clientWidth;
        fit();
      }
      if (overlayRef) composer.parentElement?.style.setProperty("--composer-height", `${composer.offsetHeight}px`);
      const list = scrollRef.current;
      if (list && nearBottomRef.current) list.scrollTop = list.scrollHeight;
    });
    observer.observe(box);
    // With its padding: that is what changes when the phone's keyboard closes and the bottom bar returns.
    if (composer !== box) observer.observe(composer, { box: "border-box" });
    return () => observer.disconnect();
  }, []);
}
