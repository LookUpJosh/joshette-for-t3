/**
 * Questions the user has answered, so that one that comes again says so. It is never left out:
 * the checks found that what a session says around it can change what the answer is worth. See docs/answered-questions.md.
 */

/** The questions of one card, and when the user answered them. The answer is in the session: what they typed is not kept here. */
export interface AnsweredQuestion { asked: string[]; at: string }

/** An older answer is no longer worth a word. */
export const ANSWER_SHOWN_MS = 7 * 24 * 3_600_000;
const PER_SESSION = 8, SESSIONS = 200;

const plain = (text: string) => text.replaceAll("’", "'").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();

/** Words of a question that say nothing about what it is about. */
const EMPTY = new Set(("a an the of for to in on at by with and as is are was were be been do does did have has had can could will would should shall may might " +
  "i me my we us our you your yours please just quick quickly question which what who whom whose where when how why if whether tell let know say confirm " +
  "want like prefer need there so then also currently moment").split(" "));
/** These point at something said elsewhere. The same words can then ask about something else. */
const POINTS = /\b(?:it|its|this|that|these|those|they|them|one|ones|both|either|neither|same|other|others|former|latter|first|second|third|last|next|option|options|above|below|following|here|version|now|again|still|instead|another|new)\b/i;
const stem = (w: string) => {
  if (/\d/.test(w)) return w;
  const cut = w.replace(/'s$/, "").replace(/(?:ing|ed|es|s|e)$/, "");
  return cut.length < 2 ? w : cut.replace(/([^aeiouls])\1$/, "$1");
};
const wordsOf = (text: string) => (plain(text).replace(/\b(\w+)n't\b/gi, "$1 not").toLowerCase().match(/[\p{L}\p{N}]+(?:[.'-][\p{L}\p{N}]+)*/gu) ?? []);
const about = (text: string) => wordsOf(text).filter((w) => !EMPTY.has(w)).map(stem);

/** How it asks: for a thing, a place, a time, a wish, or how something is. */
function kindOf(text: string): string {
  const s = plain(text).toLowerCase().replace(/^(?:(?:just to (?:confirm|check|be sure)|ok|okay|so|and|also|just|please|quick question|one question|question)[,:]? )+/, "")
    .replace(/^(?:(?:can|could|would|will) you )?(?:please )?(?:tell me|let me know|confirm|say|do you know|i(?: still| just| only)? need to know)[,:]? /, "");
  const wh = s.match(/^(?:(?:in|on|at|for|with|to|by|from) )?(which|what|who|whom|whose|where|when|why|how)\b(?: (time|day|date|many|much|often|long|far|big))?/);
  if (wh) return wh[2] ? (/time|day|date/.test(wh[2]) ? "when" : "how " + wh[2]) : wh[1] === "which" ? "what" : wh[1];
  if (/^(?:(?:do|would) you (?:want|like|prefer)|should|shall|may|(?:do )?(?:you )?want)\b/.test(s)) return "wish";
  if (/^(?:is|are|do|does)\b/.test(s)) return "is";
  return s.split(" ")[0];
}

/** Whether two sentences ask the same thing, in the same or nearly the same words. */
export function sameQuestion(before: string, now: string): boolean {
  if (POINTS.test(now) || kindOf(before) !== kindOf(now)) return false;
  const old = about(before), fresh = about(now);
  const had = new Set(old), has = new Set(fresh);
  if (!has.size || [...has].some((w) => !had.has(w))) return false;
  const choice = /\b(?:or|vs|versus)\b/i;
  const gone = [...had].filter((w) => !has.has(w));
  if (choice.test(before) || choice.test(now)) { if (gone.length) return false; }
  // Only a small word may be missing, never a number or a "not".
  else if (has.size / had.size < 0.75 || gone.some((w) => /\d/.test(w) || /^(?:not|no|never)$/.test(w))) return false;
  // A name that is missing now can be the whole difference: "for Anna" and "for everybody".
  if (gone.some((w) => new RegExp(`\\s["'(]?${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(plain(before)) && (plain(before).match(/(?<=\s["'(]?)\p{Lu}[\p{L}\p{N}]*/gu) ?? []).some((n) => stem(n.toLowerCase()) === w))) return false;
  // "Merge staging and delete main" has the same words as the other way round.
  if (old.filter((w) => has.has(w)).join(" ") !== fresh.join(" ")) return false;
  return true;
}

/** When the user answered it, if everything asked now was asked on one card before. */
export function answeredBefore(asked: string[], known: AnsweredQuestion[] | undefined, now: number): string | null {
  if (!asked.length) return null;
  return (known ?? []).findLast((k) => now - Date.parse(k.at) < ANSWER_SHOWN_MS && asked.every((q) => k.asked.some((old) => sameQuestion(old, q))))?.at ?? null;
}

/** Adds one, newest last, and keeps the record small. */
export function remember(all: Record<string, AnsweredQuestion[]>, threadId: string, asked: string[]): void {
  if (!asked.length) return;
  const list = all[threadId] ?? [];
  delete all[threadId];
  all[threadId] = [...list, { asked, at: new Date().toISOString() }].slice(-PER_SESSION);
  const ids = Object.keys(all);
  for (const id of ids.slice(0, Math.max(0, ids.length - SESSIONS))) delete all[id];
}
