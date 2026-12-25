import { addDays, validDay, weekdayOf, ymdOf } from "./dates.js";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * "tomorrow" means another day tomorrow, so a due date in words is kept as the day it meant when it was written.
 * What follows the word, like a time, stays. Anything else is kept as it is.
 */
export function settleDueDate(text: string, today: string): string {
  const said = countedDay(text.trim(), today);
  if (said) return said;
  const m = /^(?:(?:on|by|this)\s+)?(today|tonight|tomorrow|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b[\s,]*(.*)$/i.exec(text.trim());
  if (!m) return text.trim();
  const word = m[1].toLowerCase();
  const rest = m[2].trim().replace(/^['\u2019]s\b\s*/, "");
  if (DAYS.includes(word)) {
    // Weeks begin on Monday, so a Sunday is the last day of its week.
    const next = /^(?:of |in )?next week\b[\s,]*(.*)$/i.exec(rest);
    if (next) return [addDays(today, 7 - ((weekdayOf(today) + 6) % 7) + ((DAYS.indexOf(word) + 6) % 7)), next[1]].filter(Boolean).join(" ");
    if (/^(?:after|before|or|and|to|through)\b|\bweeks?\b/i.test(rest)) return text.trim();
  }
  const ahead = word === "tomorrow" ? 1 : DAYS.includes(word) ? (DAYS.indexOf(word) - weekdayOf(today) + 7) % 7 : 0;
  // "Friday the 8th" or "Friday, Jan 8" already says which one.
  if (DAYS.includes(word) && /\d(?:st|nd|rd|th)\b|\d{4}-|\/\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(rest)) return text.trim();
  return [addDays(today, ahead), word === "tonight" && !rest ? "tonight" : rest].filter(Boolean).join(" ");
}

const NUMBERS = ["a", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** "in 3 days", "next Friday", "Jan 8": the day it means, with a time after it if there is one. */
function countedDay(text: string, today: string): string | null {
  const with_ = (day: string, rest = "") => [day, rest.replace(/^[\s,]+(?:at\s+)?/i, "").trim()].filter(Boolean).join(" ");
  const TIME = "((?:[\\s,]+(?:at\\s+)?(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?|noon|midnight|morning|afternoon|evening))?)";
  let m = new RegExp(`^in (\\d{1,3}|${NUMBERS.join("|")}) (day|week)s?${TIME}$`, "i").exec(text);
  if (m) {
    const n = /^\d/.test(m[1]) ? Number(m[1]) : Math.max(1, NUMBERS.indexOf(m[1].toLowerCase()));
    return with_(addDays(today, n * (m[2].toLowerCase() === "week" ? 7 : 1)), m[3]);
  }
  m = new RegExp(`^(?:on |by )?next (${DAYS.join("|")})${TIME}$`, "i").exec(text);
  if (m) return with_(addDays(today, 7 - ((weekdayOf(today) + 6) % 7) + ((DAYS.indexOf(m[1].toLowerCase()) + 6) % 7)), m[2]);
  m = new RegExp(`^(?:on |by )?(?:(${MONTHS})\\.? (\\d{1,2})(?:st|nd|rd|th)?|(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTHS}))(?:,? (\\d{4}))?${TIME}$`, "i").exec(text);
  if (m) {
    const month = "janfebmaraprmayjunjulaugsepoctnovdec".indexOf((m[1] ?? m[4]).slice(0, 3).toLowerCase()) / 3 + 1, day = Number(m[2] ?? m[3]);
    const year = m[5] ? Number(m[5]) : Number(today.slice(0, 4));
    if (!validDay(year, month, day)) return null;
    // Without a year it is the next one to come.
    const found = ymdOf(year, month, day);
    return with_(!m[5] && found < today && validDay(year + 1, month, day) ? ymdOf(year + 1, month, day) : found, m[6]);
  }
  return null;
}

/** A day that is not in the calendar, like February 30. Words nobody can place are not meant here. */
export function impossibleDay(text: string): boolean {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(text.trim());
  return m !== null && !validDay(Number(m[1]), Number(m[2]), Number(m[3]));
}
