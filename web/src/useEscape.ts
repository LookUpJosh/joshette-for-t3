import { useEffect, useRef } from "react";

const open: Array<{ current: () => void }> = [];

/** Escape closes the thing that opened last, and only that. */
export function useEscape(on: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!on) return;
    open.push(latest);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || open.at(-1) !== latest) return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const i = open.lastIndexOf(latest);
      if (i >= 0) open.splice(i, 1);
    };
  }, [on]);
}
