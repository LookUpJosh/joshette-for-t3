/** A box on the screen, as getBoundingClientRect gives it. */
export type Box = { left: number; top: number; right: number; bottom: number };

/** What a floating button must never sit on: an answer to a question, where a tap meant for it would go astray. */
export const KEEP_CLEAR = ".zq-option";

/** True when the floating box lies over any of the others. Boxes that only touch do not count. */
export function coversAny(floating: Box, others: Box[]): boolean {
  return others.some((o) => o.right > o.left && o.bottom > o.top
    && floating.left < o.right && floating.right > o.left && floating.top < o.bottom && floating.bottom > o.top);
}

/** Everything a question card can be answered, undone or left with, and the buttons of an approval card that waits. */
export const ANSWER_CONTROLS = "[data-question] :is(button, a, textarea, summary), [data-approval] button";

/**
 * How far a box must move up to lie over none of the others: 0 when it is clear where it is. Null when there is no
 * clear place left below `ceiling`.
 */
export function liftClear(box: Box, others: Box[], ceiling: number, gap = 8): number | null {
  let lift = 0;
  for (;;) {
    const now = { ...box, top: box.top - lift, bottom: box.bottom - lift };
    if (now.top < ceiling) return null;
    const under = others.filter((o) => coversAny(now, [o]));
    if (!under.length) return lift;
    lift = box.bottom - Math.min(...under.map((o) => o.top)) + gap;
  }
}
