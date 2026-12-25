/**
 * Numbers that are names, not amounts: IDs, codes, phone numbers, commit hashes. The voice would read 4821 as "four
 * thousand eight hundred twenty-one", which nobody can write down. They are spelled out for the voice only; the chat
 * and everything that compares texts keep the digits. Amounts, years, times and versions are left alone.
 */
const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const spell = (code: string) => [...code].map((c) => (/\d/.test(c) ? DIGITS[Number(c)] : c.toUpperCase())).join(" ");

/** Digits in groups a person can follow: 3 3 4 for ten, else threes and fours. */
function grouped(digits: string): string {
  const cuts = digits.length === 10 ? [3, 3, 4] : [];
  for (let left = digits.length - cuts.reduce((a, b) => a + b, 0); left > 0;) {
    const size = left <= 4 ? left : left === 5 ? 3 : left === 6 || left % 4 ? 3 : 4;
    cuts.push(size);
    left -= size;
  }
  let at = 0;
  return cuts.map((n) => spell(digits.slice(at, (at += n)))).join(", ");
}

/** Not part of a bigger number, a decimal or a version. */
const END = String.raw`(?![\p{L}\p{N}]|[.,:]\d|\s*%)`;
const COUNTED = String.raw`(?!\s+(?:lines|characters|words|files|bytes|dollars|people|items|tests|times|users|rows|hours|minutes|days)\b)`;
const NUMBER = String.raw`(?:\s+(?:number|numbers|no\.|is|was|are|code))*\s*[:#]?\s*#?`;
/** These are followed by a code, however short. */
const CODE = new RegExp(String.raw`\b((?:ID|IDs|PIN|code|passcode|password|extension|ext\.|ending(?: in| with)?|digits)${NUMBER})([A-Z]{0,4}-?\d{3,})${END}${COUNTED}`, "giu");
/** Up to three digits these are fine as they are. */
const LABELLED = new RegExp(String.raw`\b((?:PRs?|pull requests?|issues?|tickets?|flight|room|gate|(?:order|account|confirmation|tracking|reference|case|invoice|serial|routing|member|policy|model|phone)(?=\s+(?:number|no\.|code|#)|\s*#))${NUMBER})([A-Z]{0,4}-?\d{4,}(?:(?:,\s*|,?\s+and\s+|,?\s+or\s+)#?\d{4,}${END})*)${END}`, "giu");
const PHONE = /(?<![\p{L}\p{N}.\-])(?:\+?(\d{1,3})[\s.-]?)?(?:\((\d{3})\)\s?|(\d{3})[\s.-])(\d{3})[\s.-](\d{4})(?![\p{L}\p{N}\-]|[.,]\d)/gu;
const SHORT_PHONE = /\b((?:call|text|dial|phone|number)\b[^.?!\d]{0,24})(\d{3})-(\d{4})(?![\p{L}\p{N}\-])/giu;

export function spellCodes(text: string): string {
  if (!/\d{3}|\d[a-f]|[a-f]\d/i.test(text)) return text;
  const each = (codes: string) => codes.replace(/#?([A-Z]*)-?(\d+)/gi, (_, letters: string, digits: string) => [letters && spell(letters), grouped(digits)].filter(Boolean).join(" "));
  return text
    // Nobody listens to 36 characters. The chat has them all.
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{8}([0-9a-f]{4})\b/gi, (_, end: string) => `ending in ${spell(end)}`)
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])([0-9a-f]{7,40})\b/g, (_, hash: string) => spell(hash.slice(0, 7)))
    .replace(PHONE, (_, country: string | undefined, a: string | undefined, b: string | undefined, c: string, d: string) =>
      [country && spell(country), spell(a ?? b!), spell(c), spell(d)].filter(Boolean).join(", "))
    .replace(SHORT_PHONE, (_, before: string, a: string, b: string) => `${before}${spell(a)}, ${spell(b)}`)
    .replace(CODE, (_, label: string, code: string) => label.replace(/\s*#$/, " ") + each(code))
    .replace(LABELLED, (_, label: string, codes: string) => label.replace(/\s*#$/, " ") + each(codes))
    .replace(new RegExp(String.raw`(?<![\p{L}\p{N}&])#(\d{4,})${END}`, "gu"), (_, digits: string) => `number ${grouped(digits)}`)
    // This long and without commas it is no amount, unless it is a round one.
    .replace(/(?<![\p{L}\p{N}$€£.,\-+])(?!\d*000\b)(\d{7,})(?![\p{L}\p{N}]|[.,]\d|\s*%)/gu, (digits) => grouped(digits));
}
