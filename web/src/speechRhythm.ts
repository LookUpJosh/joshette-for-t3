/**
 * How long Zeus is silent after a piece of a reply, in seconds, counted from its last sound to the first sound of the
 * next piece. One pause for everything made every reply sound read out: a person runs "Yep." into what follows and
 * barely stops at a comma.
 */
export const PAUSE = { clause: 0.14, word: 0.22, sentence: 0.37 };
/** Silence kept in front of a piece: enough for a soft first consonant. */
export const LEAD_KEPT_SEC = 0.02;
/**
 * The silence every piece kept before pauses followed the words. No piece keeps more, and the last piece of a reply
 * keeps exactly this: the mic opens when it always did, so it comes back no later, and no sooner either. Sooner, it
 * heard the end of Zeus's own words where the sound runs late, as on Bluetooth.
 */
export const TAIL_SEC = 0.35;

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

export function pauseAfter(text: string): number {
  const said = text.trim().replace(/["')\]*_]+$/, "");
  if (/[,;:\u2014\u2013-]$/.test(said)) return PAUSE.clause;
  // "Yep." "On it." "Good news."
  if (!/\?$/.test(said) && wordCount(said) <= 2) return PAUSE.word;
  return PAUSE.sentence;
}

/**
 * The silence to keep after the last sound of a piece. `more`: another piece with words is already waiting behind it,
 * and keeps LEAD_KEPT_SEC of its own. Without one this may be the end of the reply, whatever its words look like.
 */
export const tailFor = (text: string, more: boolean) => (more ? Math.min(TAIL_SEC, pauseAfter(text) - LEAD_KEPT_SEC) : TAIL_SEC);
