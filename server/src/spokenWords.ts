/**
 * Written shorthand that a voice reads letter by letter, or skips: "e.g.", "~5 min", "A -> B", "voice_events".
 * A person reading aloud says the words. Like `spellCodes`, this is for the voice only; the chat keeps the text.
 * Small letters only: in capitals these are names ("VS Code", "SEC filing", "MIN_VALUE").
 */
const UNITS: Record<string, string> = { min: "minute", mins: "minute", hr: "hour", hrs: "hour", sec: "second", secs: "second" };

export function sayWords(text: string): string {
  if (!/[.~&_→⇒≈≥≤>\/]|\d\s?(?:min|hr|sec)|\bvs\b/.test(text)) return text;
  return text
    .replace(/\b[Ee]\.g\.,?(?=\s|$)/g, (m) => (m[0] === "E" ? "For example," : "for example,"))
    .replace(/\b[Ii]\.e\.,?(?=\s|$)/g, (m) => (m[0] === "I" ? "That is," : "that is,"))
    // Before the next word it is a comma's worth; at the end of the sentence it keeps the full stop.
    .replace(/,?\s*\betc\.(?=\s+[a-z(]|\s*[,;)])/g, " and so on")
    .replace(/,?\s*\betc\.?(?=\s|$)/g, " and so on.")
    .replace(/(?<=\s)vs\.?(?=\s)(?!\s+code\b)/g, "versus")
    .replace(/\b[Aa]pprox\.(?=\s)|\bapprox(?=\s)/g, (m) => (m[0] === "A" ? "About" : "about"))
    .replace(/(?<![\p{L}\p{N}\/])w\/o\b/gu, "without")
    .replace(/(?<![\p{L}\p{N}\/])w\/\s+(?=[a-z])/gu, "with ")
    .replace(/\s&\s/g, " and ")
    .replace(/[~≈]\s?(?=\d)/g, "about ")
    .replace(/≥\s?(?=\d)/g, "at least ")
    .replace(/≤\s?(?=\d)/g, "at most ")
    .replace(/\s*(?:→|⇒|->|=>)\s*/g, " to ")
    .replace(/\b(\d+(?:\.\d+)?)\s?(mins?|hrs?|secs?)\b(?=[\s.,;:)?!]|$)/g, (_, n: string, unit: string) => `${n} ${UNITS[unit]}${n === "1" ? "" : "s"}`)
    // MAX_RETRIES is a name the user may have to type; voice_events is two words.
    .replace(/(?<![\p{L}\p{N}_])[\p{Ll}\p{N}]+(?:_[\p{Ll}\p{N}]+)+(?![\p{L}\p{N}_])/gu, (name) => name.replaceAll("_", " "))
    .replace(/\s{2,}/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();
}

/** "6 -> 5" before the markdown is taken out, which would leave "6 - 5": only with a space on each side, between two words or numbers, so no link is touched. */
export const sayArrows = (text: string): string => text.replace(/(?<=[\p{L}\p{N}])\s+(?:->|=>)\s+(?=[\p{L}\p{N}])/gu, " to ");
