/**
 * Calendar-day arithmetic for reminders. A day is a "YYYY-MM-DD" string, which has no time zone of its own;
 * only turning an instant into a day (or a wall-clock time into an instant) needs one.
 */

export const DAY_MS = 86_400_000;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function isYmd(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = YMD.exec(value);
  if (!m) return false;
  return validDay(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function validDay(y: number, mo: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d) || y < 1970 || y > 2200 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
export const ymdOf = (y: number, mo: number, d: number) => `${pad(y, 4)}-${pad(mo)}-${pad(d)}`;

const utcOf = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

export function addDays(ymd: string, n: number): string {
  const t = new Date(utcOf(ymd) + n * DAY_MS);
  return ymdOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Whole days from `a` to `b`: positive when `b` is later. */
export function daysBetween(a: string, b: string): number {
  return Math.round((utcOf(b) - utcOf(a)) / DAY_MS);
}

/** 0 is Sunday. */
export function weekdayOf(ymd: string): number {
  return new Date(utcOf(ymd)).getUTCDay();
}

export const isWeekend = (ymd: string) => weekdayOf(ymd) === 0 || weekdayOf(ymd) === 6;

/** "Fri Dec 25", always the same words whatever the computer's language. */
export function dayLabel(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${DAY_NAMES[weekdayOf(ymd)]} ${MONTH_NAMES[m - 1]} ${d}`;
}

export function longDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${DAY_NAMES[weekdayOf(ymd)]}, ${MONTH_FULL[m - 1]} ${d}, ${y}`;
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const computerTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(tz, f);
  }
  const out: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") out[p.type] = Number(p.value);
  return { y: out.year, mo: out.month, d: out.day, h: out.hour === 24 ? 0 : out.hour, mi: out.minute, s: out.second };
}

/** The calendar day an instant falls on in a time zone. */
export function dayInZone(ms: number, tz: string): string {
  const p = parts(ms, tz);
  return ymdOf(p.y, p.mo, p.d);
}

/** Minutes after midnight in that zone. */
export function minutesInZone(ms: number, tz: string): number {
  const p = parts(ms, tz);
  return p.h * 60 + p.mi;
}

const offsetAt = (ms: number, tz: string) => {
  const p = parts(Math.floor(ms / 1000) * 1000, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
};

/** The instant at which a clock in `tz` shows this wall time. Across a clock change, the later reading wins. */
export function zonedToMs(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = guess - offsetAt(guess, tz);
  ms = guess - offsetAt(ms, tz);
  return ms;
}

const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthNo = (name: string) => MONTH_NAMES.findIndex((m) => name.toLowerCase().startsWith(m.toLowerCase())) + 1;

export interface DatePhrase {
  /** Where the date is in the text. */
  index: number;
  /** Without a year, the day is only known as month and day. */
  year?: number;
  month: number;
  day: number;
}

/** Every unambiguous written date in a text: 2027-01-15, "January 15, 2027", "Jan 15", "15 January". */
export function datesIn(text: string): DatePhrase[] {
  const found: DatePhrase[] = [];
  const taken: Array<[number, number]> = [];
  const take = (m: RegExpExecArray, p: Omit<DatePhrase, "index">) => {
    if (!validDay(p.year ?? 2024, p.month, p.day)) return;
    found.push({ index: m.index, ...p });
    taken.push([m.index, m.index + m[0].length]);
  };
  const free = (m: RegExpExecArray) => !taken.some(([a, b]) => m.index < b && m.index + m[0].length > a);
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) take(m, { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) });
  for (const m of text.matchAll(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, "gi"))) {
    if (free(m)) take(m, { year: m[3] ? Number(m[3]) : undefined, month: monthNo(m[1]), day: Number(m[2]) });
  }
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b(?:,?\\s+(\\d{4}))?`, "gi"))) {
    if (free(m)) take(m, { year: m[3] ? Number(m[3]) : undefined, month: monthNo(m[2]), day: Number(m[1]) });
  }
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g)) {
    if (!free(m)) continue;
    const a = Number(m[1]), b = Number(m[2]);
    const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : undefined;
    // Month first is how it is written in the US; either reading is checked by the caller when both make sense.
    take(m, { year, month: a, day: b });
    if (a !== b && validDay(year ?? 2024, b, a)) found.push({ index: m.index, year, month: b, day: a });
  }
  return found.sort((x, y) => x.index - y.index);
}

/** The first such date as a full day. Without a year it is the next time that day comes round, today included. */
export function firstDateIn(text: string, today: string): { ymd: string; yearAssumed: boolean } | null {
  const [first] = datesIn(text);
  if (!first) return null;
  if (first.year) return { ymd: ymdOf(first.year, first.month, first.day), yearAssumed: false };
  const y = Number(today.slice(0, 4));
  for (const year of [y, y + 1]) {
    if (validDay(year, first.month, first.day) && ymdOf(year, first.month, first.day) >= today) {
      return { ymd: ymdOf(year, first.month, first.day), yearAssumed: true };
    }
  }
  return null;
}
