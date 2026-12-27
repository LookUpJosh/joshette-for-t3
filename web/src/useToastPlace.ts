import { useLayoutEffect, useRef, useState } from "react";
import type { ToastNotice } from "./api";
import { ANSWER_CONTROLS, coversAny, liftClear } from "./keepClear";

/** The question's card can be seen: at least half of it, with nothing but a toast in front of it. */
function onScreen(id: string, stack: HTMLElement): boolean {
  return [...document.querySelectorAll<HTMLElement>("[data-question]")].some((card) => {
    if (card.dataset.question !== id) return false;
    const r = card.getBoundingClientRect(), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight);
    if (!r.height || bottom - top < r.height / 2) return false;
    const front = document.elementsFromPoint((r.left + r.right) / 2, (top + bottom) / 2).find((e) => !stack.contains(e));
    return Boolean(front && card.contains(front));
  });
}

/**
 * Toasts come up where a new question's choices and its Undo are, and stay about as long as Undo does. An approval
 * card's buttons come up in the same place. So the stack moves up while it would lie over any of them, and a toast
 * about a question whose card is on screen goes away: it says nothing new. Returns the stack's ref and how far up it goes.
 */
export function useToastPlace(toasts: ToastNotice[], drop: (ids: string[]) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  const at = useRef(0);
  useLayoutEffect(() => {
    const put = (to: number) => { at.current = to; setLift(to); };
    if (!toasts.length) return put(0);
    const look = () => {
      const stack = ref.current;
      if (!stack) return;
      const known = toasts.filter((t) => t.questionId && onScreen(t.questionId, stack)).map((t) => t.id);
      if (known.length) return drop(known);
      // Where it is without the move: offsets leave a transform out.
      const box = { left: stack.offsetLeft, top: stack.offsetTop, right: stack.offsetLeft + stack.offsetWidth, bottom: stack.offsetTop + stack.offsetHeight };
      const controls = [...document.querySelectorAll(ANSWER_CONTROLS)].map((e) => e.getBoundingClientRect());
      const here = { ...box, top: box.top - at.current, bottom: box.bottom - at.current };
      // It stays put while its place is clear, so it does not hop about as the chat scrolls.
      if (here.top >= 0 && !coversAny(here, controls)) return;
      put(liftClear(box, controls, 0) ?? 0);
    };
    look();
    // The card may come after its toast, and changes shape when it is tapped. This runs only while a toast is up.
    const timer = window.setInterval(look, 100);
    window.addEventListener("scroll", look, true);
    return () => { window.clearInterval(timer); window.removeEventListener("scroll", look, true); };
  }, [toasts, drop]);
  return { ref, lift };
}
