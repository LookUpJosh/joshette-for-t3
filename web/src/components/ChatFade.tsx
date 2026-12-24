import React, { useLayoutEffect, useRef } from "react";
import { holesPath, type Hole } from "../fadeHoles";

/** Bars that hold the floating controls. Never the chat itself, which changes all the time. */
const BARS = "[data-chat-bar], .duet-nav";
const CONTROLS = ".duet-glass, .duet-lens, .duet-composer-pill";

/**
 * Fades the chat at the top or bottom of the screen, but not under the floating controls. See-through glass shows
 * whatever is behind it, so a fade that ran on underneath would cloud or darken the buttons too.
 */
export const ChatFade: React.FC<{ edge: "top" | "bottom"; inCall?: boolean }> = ({ edge, inCall }) => {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current!;
    const root = el.closest("main") ?? document.body;
    let frame = 0, last = "";
    let bars: Element[] = [];
    const measure = () => {
      frame = 0;
      watch();
      const area = el.getBoundingClientRect();
      const holes: Hole[] = [];
      for (const bar of bars) for (const control of bar.querySelectorAll<HTMLElement>(CONTROLS)) {
        // The outer glass counts, not what sits inside it, such as an open menu.
        if (control.parentElement?.closest(CONTROLS)) continue;
        const style = getComputedStyle(control);
        if (style.visibility === "hidden") continue;
        const b = control.getBoundingClientRect();
        holes.push({ x: b.left - area.left, y: b.top - area.top, w: b.width, h: b.height, r: parseFloat(style.borderTopLeftRadius) || 0 });
        sizes.observe(control);
      }
      const path = holesPath(area.width, area.height, holes);
      if (path !== last) el.style.setProperty("--holes", last = path);
    };
    const soon = () => { frame ||= requestAnimationFrame(measure); };
    const sizes = new ResizeObserver(soon);
    // Not every attribute: the moving marks redraw theirs 30 times a second.
    const changes = new MutationObserver(soon);
    const watch = () => {
      const now = [...root.querySelectorAll(BARS)];
      if (now.length === bars.length && now.every((bar, i) => bar === bars[i])) return;
      changes.disconnect();
      sizes.disconnect();
      bars = now;
      sizes.observe(el);
      for (const bar of bars) changes.observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-hidden", "data-call"] });
    };
    measure();
    window.addEventListener("resize", soon);
    // A button that fades out keeps its place until the fade ends.
    root.addEventListener("transitionend", soon);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", soon);
      root.removeEventListener("transitionend", soon);
    };
  }, []);

  return <div ref={ref} aria-hidden data-call={inCall || undefined}
    className={`duet-${edge}-fade pointer-events-none absolute inset-x-0 ${edge === "top" ? "top-0 z-20" : "inset-y-0 -z-10"}`}>
    {edge === "top" && Array.from({ length: 10 }, (_, i) => <i key={i} />)}
  </div>;
};
