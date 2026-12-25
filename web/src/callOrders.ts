/**
 * Two things said in a call that are for the call itself, not for Zeus to answer: "hold on" and "hang up". Only when
 * they are all that was said: "hold on to the receipts" and "how do I hang up a picture" go to Zeus as always.
 */
const LEAD = /^(?:(?:okay|ok|alright|all right|well|um|uh|oh|hey|zeus|actually|sorry|no|yeah|yes|cool|great|perfect|awesome|got it|sounds good|thanks|thank you|thanks a lot|thank you so much|that's all|that's it|that is all|that'll be all|i'm good|i'm done|we're done)\s+)*/;
const UNIT = "(?:second|sec|moment|minute|min|bit)";
const WAIT = new RegExp(`^(?:(?:please |just |now |zeus )*(?:hold on|hang on|hold up|wait|wait up|one ${UNIT}|(?:just )?a ${UNIT}|(?:give|gimme) me (?:a|one|just a) ${UNIT}|gimme a ${UNIT}|for a ${UNIT}|wait a ${UNIT}|let me think(?: about (?:it|that|this))?|i'm thinking|i need a ${UNIT}(?: to think)?|to think)(?: please| zeus)*\\s*)+$`);
const BYE = "(?:goodbye|good bye|bye|bye bye|good night|goodnight|talk to you (?:later|soon|tomorrow)|talk (?:later|soon)|see you(?: (?:later|soon|tomorrow))?|see ya)";
const END = new RegExp(`^(?:(?:please |just |now |let's |you can |can you |could you |go ahead and |i'm going to |i'm gonna |i'll )*(?:hang up|end (?:the|this) call|end call|hang up the (?:call|phone))|${BYE})(?: (?:now|please|zeus|then|for now|thanks|thank you|${BYE}))*$`);

export function callOrder(said: string): "wait" | "end" | null {
  const text = said.toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}'\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (!text || text.length > 80) return null;
  const rest = text.replace(LEAD, "") || text;
  return WAIT.test(rest) ? "wait" : END.test(rest) ? "end" : null;
}

/** After "hold on" the mic stays open this long without a word. */
export const HOLD_MS = 120_000;
