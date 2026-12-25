export const DEFAULT_PAUSE_MS = 1500;
export const PAUSE_CHOICES = [1200, 1500, 1800, 2200];
/** Extra time for a phrase that sounds unfinished: it ends on "and", "the", a comma, or is only a few words. */
const UNFINISHED_EXTRA_MS = 1500;
/** Safari ends recognition at a breath. The reopened mic needs this long to catch the user carrying on. */
const REOPEN_MS = 600;

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
/** Recognisers repeat the same words with punctuation when they settle. That is not new speech. */
export const saidMore = (before: string, now: string) => words(before) !== words(now);

/** "complete" is a finished phrase that is plainly whole: a question, or a sentence the recogniser itself has closed. */
export type Phrase = "empty" | "standalone" | "unfinished" | "finished" | "complete";
/** A whole question or closed sentence gets this much less than the chosen pause, but never under COMPLETE_MIN_MS. */
const COMPLETE_LESS_MS = 500, COMPLETE_MIN_MS = 900;
/** "Yes" to something Zeus has just asked is an answer, and rarely the start of more. */
const ANSWER_MS = 1000;
/** Silence to allow, counted from the last new word. */
export function silenceFor(phrase: Phrase, pauseMs: number, asked = false) {
  if (phrase === "standalone") return Math.min(asked ? ANSWER_MS : 1250, pauseMs);
  if (phrase === "unfinished") return pauseMs + UNFINISHED_EXTRA_MS;
  if (phrase === "complete") return Math.min(pauseMs, Math.max(COMPLETE_MIN_MS, pauseMs - COMPLETE_LESS_MS));
  return pauseMs;
}
/** "OK cool" or "yes go ahead": a short answer made only of complete short answers needs no extra time. */
export function onlyShortAnswers(phrase: string, known: ReadonlySet<string>): boolean {
  const list = phrase.split(" ");
  return list.some((_, i) => {
    const head = list.slice(0, i + 1).join(" "), rest = list.slice(i + 1).join(" ");
    return known.has(head) && (!rest || onlyShortAnswers(rest, known));
  });
}
/** After "yes" or "thank you" there is rarely more, so the reopened mic gets only a moment. */
const REOPEN_SHORT_MS = 250;
/** The recogniser closed a whole sentence by itself: its own judgement and ours agree, so the wait is short. */
const REOPEN_COMPLETE_MS = 350;
export const remainingAfterReopen = (targetMs: number, elapsedMs: number, phrase: Phrase = "finished") =>
  Math.max(phrase === "standalone" ? REOPEN_SHORT_MS : phrase === "complete" ? REOPEN_COMPLETE_MS : REOPEN_MS, targetMs - elapsedMs);
