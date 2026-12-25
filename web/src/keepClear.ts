/** A box on the screen, as getBoundingClientRect gives it. */
export type Box = { left: number; top: number; right: number; bottom: number };

/** What a floating button must never sit on: an answer to a question, where a tap meant for it would go astray. */
export const KEEP_CLEAR = ".zq-option";

/** True when the floating box lies over any of the others. Boxes that only touch do not count. */
export function coversAny(floating: Box, others: Box[]): boolean {
  return others.some((o) => o.right > o.left && o.bottom > o.top
    && floating.left < o.right && floating.right > o.left && floating.top < o.bottom && floating.bottom > o.top);
}
