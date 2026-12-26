/** Words that end in a point without ending a sentence. */
const SHORT = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "fig", "approx", "dept", "est", "incl",
  "p", "pp", "ch", "sec", "vol", "inc", "ltd", "co", "corp", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec"]);

/** Whether the point at `i` belongs to a short form or a list number, so that speech must not pause there. */
export function pointInside(text: string, i: number): boolean {
  if (text[i] !== ".") return false;
  const before = text.slice(Math.max(0, i - 24), i), after = text.slice(i + 1);
  if (/(?:^|\n|[.!?:]\s)[ \t]*(?:[-*][ \t]+)?\d{1,3}$/.test(i > 24 ? "x" + before : before)) return true;
  const said = /(?:^|[^A-Za-z.])([A-Za-z](?:[A-Za-z.]*[A-Za-z])?)$/.exec(before)?.[1], word = said?.toLowerCase();
  if (!said || !word) return false;
  // "J. K. Rowling", but "Take plan B. Then".
  if (/^[A-HJ-Z]$/.test(said)) return !/\b(?:plan|option|part|type|version|class|vitamin|point|step|answer|group|team|grade) [A-Z]$/i.test(before);
  // While the text still comes in, a number may follow.
  if (word === "no") return /^\s*(?:\d|$)/.test(after);
  // "At 9 a.m. The shop opens" does end there.
  if (word === "a.m" || word === "p.m") return !/^\s+["'(]?[A-Z]/.test(after);
  return SHORT.has(word) || /^(?:[a-z]\.)+[a-z]$/.test(word);
}
