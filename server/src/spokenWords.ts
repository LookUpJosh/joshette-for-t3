/**
 * Written shorthand that a voice reads letter by letter, or skips: "e.g.", "~5 min", "A -> B", "voice_events".
 * A person reading aloud says the words. Like `spellCodes`, this is for the voice only; the chat keeps the text.
 */
const UNITS: Record<string, string> = { min: "minute", mins: "minute", hr: "hour", hrs: "hour", sec: "second", secs: "second" };

export function sayWords(text: string): string {
  if (!/[.~&_→⇒≈≥≤>\/]|\d\s?(?:min|hr|sec)/i.test(text)) return text;
  return text
    .replace(/\be\.g\.,?(?=\s|$)/gi, "for example,")
    .replace(/\bi\.e\.,?(?=\s|$)/gi, "that is,")
    // Before the next word it is a comma's worth; at the end of the sentence it keeps the full stop.
    .replace(/,?\s*\betc\.(?=\s+[a-z(]|\s*[,;)])/g, " and so on")
    .replace(/,?\s*\betc\.?(?=\s|$)/g, " and so on.")
    .replace(/\bvs\.?(?=\s)/gi, "versus")
    .replace(/\bapprox\.?(?=\s)/gi, "about")
    .replace(/\bw\/o\b/gi, "without")
    .replace(/\bw\/(?=\s?[a-z])/gi, "with ")
    .replace(/\s&\s/g, " and ")
    .replace(/[~≈]\s?(?=\d)/g, "about ")
    .replace(/≥\s?(?=\d)/g, "at least ")
    .replace(/≤\s?(?=\d)/g, "at most ")
    .replace(/\s*(?:→|⇒|->|=>)\s*/g, " to ")
    .replace(/\b(\d+(?:\.\d+)?)\s?(mins?|hrs?|secs?)\b(?=[\s.,;:)?!]|$)/gi, (_, n: string, unit: string) => `${n} ${UNITS[unit.toLowerCase()]}${n === "1" ? "" : "s"}`)
    .replace(/(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();
}
