/** Words that end in a point without ending a sentence. */
const SHORT = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "approx", "dept", "est", "incl"]);

/** Whether the point at `i` belongs to a short form or a list number, so that speech must not pause there. */
export function pointInside(text: string, i: number): boolean {
  if (text[i] !== ".") return false;
  const before = text.slice(Math.max(0, i - 24), i), after = text.slice(i + 1);
  if (/(?:^|\n|[.!?:]\s)[ \t]*(?:[-*][ \t]+)?\d{1,3}$/.test(i > 24 ? "x" + before : before)) return true;
  const word = /(?:^|[^A-Za-z.])([A-Za-z](?:[A-Za-z.]*[A-Za-z])?)$/.exec(before)?.[1].toLowerCase();
  if (!word) return false;
  if (word === "no") return /^\s*\d/.test(after);
  // "At 9 a.m. The shop opens" does end there.
  if (word === "a.m" || word === "p.m") return !/^\s+["'(]?[A-Z]/.test(after);
  return SHORT.has(word) || /^(?:[a-z]\.)+[a-z]$/.test(word);
}
