import { addDays, weekdayOf } from "./dates.js";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * "tomorrow" means another day tomorrow, so a due date in words is kept as the day it meant when it was written.
 * What follows the word, like a time, stays. Anything else is kept as it is.
 */
export function settleDueDate(text: string, today: string): string {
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
