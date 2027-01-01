import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Sparkles, X } from "lucide-react";
import type { MakeArtifactType } from "../../../server/src/types";
import { fitToText, returnKeyHint, sendsMessage } from "../messageBox";
import { useEscape } from "../useEscape";

interface Props {
  formats: Record<MakeArtifactType, string>;
  prompt: string;
  onPrompt: (text: string) => void;
  type: MakeArtifactType;
  onType: (type: MakeArtifactType) => void;
  busy: boolean;
  problem: string | null;
  onMake: () => void;
  onHide: () => void;
  /** The bubble opens on a touch screen, where it needs the room of whatever stands above it. */
  onNeedsRoom: () => void;
}

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const onTouch = () => matchMedia("(pointer: coarse)").matches;

/**
 * "Create with Zeus": one row at rest. Typing in it drops a message bubble open, as wide as the card and as tall as
 * the words. It is the same text box in both, so the tap that opens it also places the cursor, and iOS brings its
 * keyboard up.
 */
export const MakeComposer: React.FC<Props> = ({ formats, prompt, onPrompt, type, onType, busy, problem, onMake, onHide, onNeedsRoom }) => {
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  /** How tall the form was before it opened or closed: the motion starts there. */
  const from = useRef<number | null>(null);
  const motion = useRef<Animation | null>(null);

  const turn = (to: boolean) => {
    if (to === open) return;
    from.current = form.current?.offsetHeight ?? null;
    if (to && onTouch()) onNeedsRoom();
    setOpen(to);
  };
  const closedAt = useRef(0);
  const close = () => {
    closedAt.current = Date.now();
    // On a phone the keyboard goes with it. With a real one the cursor stays, and the next letter opens it again.
    if (onTouch()) box.current?.blur();
    turn(false);
  };
  const make = () => {
    if (busy || !prompt.trim()) return;
    // All of it stays in sight while Zeus works.
    turn(true);
    if (onTouch()) box.current?.blur();
    onMake();
  };

  useEscape(open, close);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (open) fitToText(el);
    else { el.style.height = ""; el.scrollTop = el.scrollLeft = 0; }
  }, [prompt, open]);

  useLayoutEffect(() => {
    const el = form.current, start = from.current;
    from.current = null;
    motion.current?.cancel();
    if (!el || start === null || still() || typeof el.animate !== "function") return;
    const end = el.offsetHeight, by = end - start;
    el.dataset.moving = "";
    const run = motion.current = el.animate(
      open
        ? [
          { height: `${start}px`, easing: "cubic-bezier(0.3, 0, 0.3, 1)" },
          { height: `${end + by * 0.12}px`, offset: 0.5, easing: "ease-in-out" },
          { height: `${end - by * 0.04}px`, offset: 0.76, easing: "ease-in-out" },
          { height: `${end}px` },
        ]
        : [{ height: `${start}px` }, { height: `${end}px` }],
      open ? { duration: 440 } : { duration: 190, easing: "cubic-bezier(0.22, 0.8, 0.3, 1)" },
    );
    const over = () => { if (motion.current === run) { motion.current = null; delete el.dataset.moving; } };
    run.onfinish = over;
    run.oncancel = over;
  }, [open]);

  useEffect(() => () => motion.current?.cancel(), []);

  // Made: the bubble has done its work.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && !prompt) turn(false);
    wasBusy.current = busy;
  }, [busy]);

  // While typing, the bubble with its buttons stays above the keyboard and the bottom bar. Only a change of size moves
  // the page, so a scroll of the user's own is left alone.
  useEffect(() => {
    const el = form.current, list = el?.closest<HTMLElement>(".make-scroll");
    if (!open || !el || !list || typeof ResizeObserver === "undefined") return;
    const keep = () => {
      if (!el.contains(document.activeElement)) return;
      const seen = list.getBoundingClientRect(), at = el.getBoundingClientRect();
      const below = at.bottom + 8 - (seen.bottom - parseFloat(getComputedStyle(list).paddingBottom));
      const above = at.top - 8 - seen.top;
      // Where both do not fit, as on a phone held sideways, the buttons and the last words win.
      if (below > 0) list.scrollTop += below;
      else if (above < 0) list.scrollTop += Math.max(above, below);
    };
    const observer = new ResizeObserver(() => {
      if (box.current && !("moving" in el.dataset)) fitToText(box.current);
      keep();
    });
    observer.observe(el);
    observer.observe(list);
    return () => observer.disconnect();
  }, [open]);

  // A tap elsewhere closes it; a scroll does not, nor does anything while Zeus works. What was tapped gets its click
  // first, because closing moves the page under the finger.
  const pressed = useRef(false);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open || busy) return;
    let start: { x: number; y: number } | null = null, timer = 0;
    const down = (e: PointerEvent) => {
      pressed.current = true;
      // Back in the card before the last tap outside was dealt with: it stays open.
      window.clearTimeout(timer);
      window.removeEventListener("click", finish, true);
      start = e.isPrimary && !card.current?.contains(e.target as Node) ? { x: e.clientX, y: e.clientY } : null;
    };
    const finish = () => { window.clearTimeout(timer); timer = window.setTimeout(() => latest.current(), 0); };
    const up = (e: PointerEvent) => {
      pressed.current = false;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10) {
        window.clearTimeout(timer);
        // iOS sends no click for a tap on nothing.
        timer = window.setTimeout(() => latest.current(), 350);
        window.addEventListener("click", finish, { capture: true, once: true });
      }
      start = null;
    };
    const cancel = () => { pressed.current = false; start = null; };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => {
      window.clearTimeout(timer);
      pressed.current = false;
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("click", finish, true);
    };
  }, [open, busy]);

  return (
    <section ref={card} className="make-composer mx-auto max-w-4xl" aria-label="Create with Zeus"
      onBlur={(e) => {
        // The Tab key went on to something else.
        if (open && !busy && !pressed.current && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) turn(false);
      }}>
      <div className="make-composer-head">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-[var(--accent)]" /> Create with Zeus</h2>
        <button type="button" aria-label={open ? "Close the message bubble" : "Hide quick creation"} className="make-icon-button"
          // The second tap of a double tap would hide the card as well.
          onClick={() => { if (open) close(); else if (Date.now() - closedAt.current > 500) onHide(); }}><X className="h-4 w-4" /></button>
      </div>
      <form ref={form} onSubmit={(e) => { e.preventDefault(); make(); }} className="make-composer-form" data-open={open || undefined}>
        <textarea ref={box} rows={1} aria-label="What should Zeus make?" value={prompt} maxLength={4000} enterKeyHint={returnKeyHint()}
          placeholder="Describe what you want to make" className="make-prompt"
          onFocus={() => turn(true)} onClick={() => turn(true)}
          onChange={(e) => { onPrompt(e.target.value); turn(true); }}
          onKeyDown={(e) => {
            // Escape while a word is being composed belongs to the keyboard.
            if (e.key === "Escape" && (e.nativeEvent.isComposing || e.keyCode === 229)) return e.stopPropagation();
            if (sendsMessage(e)) { e.preventDefault(); make(); }
          }} />
        <select aria-label="Output type" value={type} onChange={(e) => onType(e.target.value as MakeArtifactType)} className="make-format">
          {Object.entries(formats).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <button type="submit" disabled={!busy && !prompt.trim()} aria-disabled={busy || undefined} className="make-submit">
          {busy ? "Working..." : "Make it"} <ArrowUpRight className="h-4 w-4" />
        </button>
      </form>
      {problem && <p role="alert" className="mt-2 text-sm text-[var(--err)]">{problem}</p>}
    </section>
  );
};
