/**
 * How long Zeus is silent after a piece of a reply, in seconds, counted from its last sound to the first sound of the
 * next piece. One pause for everything made every reply sound read out: a person runs "Yep." into what follows,
 * barely stops at a comma, and waits a little after a question.
 */
export const PAUSE = { clause: 0.14, word: 0.22, sentence: 0.4, question: 0.46, end: 0.08 };
/** Silence kept in front of a piece: enough for a soft first consonant. */
export const LEAD_KEPT_SEC = 0.02;

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** `last`: nothing follows in this reply, so the silence would only keep the user waiting to answer. */
export function pauseAfter(text: string, last: boolean): number {
  if (last) return PAUSE.end;
  const said = text.trim().replace(/["')\]*_]+$/, "");
  if (/[,;:—–-]$/.test(said)) return PAUSE.clause;
  if (/\?$/.test(said)) return PAUSE.question;
  // "Yep." "On it." "Good news."
  if (wordCount(said) <= 2) return PAUSE.word;
  return PAUSE.sentence;
}

/** The silence to keep after the last sound of a piece, given that the next one keeps LEAD_KEPT_SEC of its own. */
export const tailFor = (text: string, last: boolean) => Math.max(0, pauseAfter(text, last) - (last ? 0 : LEAD_KEPT_SEC));
