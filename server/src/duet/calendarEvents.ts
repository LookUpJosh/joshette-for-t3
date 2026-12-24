/**
 * What an iPhone Shortcut can send, turned into the few facts Zeus keeps about each event: title, when, whether it
 * lasts all day, and which calendar. Notes, attendees and places are never read, even if they arrive.
 *
 * Nothing here logs or throws on bad input. A problem is a returned reason that never repeats event text.
 */
import {
  addDays, dayInZone, daysBetween, isValidTimeZone, minutesInZone, validDay, ymdOf, zonedToMs, computerTimeZone,
} from "./dates.js";

export const CALENDAR_LIMITS = {
  /** Bytes of request body. A month of busy calendars is about 100 KB. */
  bodyBytes: 512 * 1024,
  events: 1000,
  title: 120,
  calendar: 60,
  daysDefault: 45,
  daysMax: 120,
} as const;

export interface CalendarEvent {
  title: string;
  calendar: string;
  allDay: boolean;
  /** First and last day it touches, in the user's time zone. All-day events have no zone: these are the days as written. */
  startDate: string;
  endDate: string;
  /** For events with a time: the instants, in ISO form with Z. */
  startAt?: string;
  endAt?: string;
}

export interface ParsedUpload {
  events: CalendarEvent[];
  /** Events that arrived but could not be read. */
  dropped: number;
  /** How many events came in before any were dropped or removed as past. */
  received: number;
  timeZone: string;
  days: number;
  /** One date text Zeus could not read, cut short. Dates are not event text. */
  sampleBadDate?: string;
}

export type UploadResult = { ok: true; upload: ParsedUpload } | { ok: false; status: number; error: string; code: string };

const fail = (status: number, code: string, error: string): UploadResult => ({ ok: false, status, code, error });

/** Text from bytes: UTF-8 with or without a byte order mark, or UTF-16 with one. Anything else is refused. */
export function decodeBody(bytes: Buffer): { ok: true; text: string } | { ok: false } {
  try {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { ok: true, text: new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(2)) };
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      const swapped = Buffer.from(bytes.subarray(2));
      swapped.swap16();
      return { ok: true, text: new TextDecoder("utf-16le", { fatal: true }).decode(swapped) };
    }
    const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start)) };
  } catch {
    return { ok: false };
  }
}

/**
 * Event text is untrusted. This removes what could change how it is read later: controls, invisible and
 * direction-changing marks, lone surrogates, and backticks (which could open a block in a reply).
 */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value
    .normalize("NFC")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/`/g, "'")
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text;
}

type When = { kind: "instant"; ms: number; written: string; midnight?: boolean } | { kind: "day"; ymd: string; written: string };

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** "Dec 25, 2026 at 9:00 AM", "December 25, 2026, 9:00 AM", with an optional weekday in front. */
const WRITTEN = /^(?:[a-z]+,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i;

/**
 * Reads one date or time. Zone-less wall times belong to `tz`. Anything that is not clearly a date is refused.
 * The same text with a time of 00:00 is "midnight", which is how all-day events often arrive.
 */
function readWhen(value: unknown, tz: string): When | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 1e11 ? value * 1000 : value;
    return ms < 4.1e12 ? { kind: "instant", ms, written: dayInZone(ms, tz) } : null;
  }
  if (typeof value !== "string") return null;
  const text = value.normalize("NFC").replace(/[\u00A0\u202F]/g, " ").trim();
  if (!text || text.length > 48) return null;
  const iso = ISO.exec(text);
  if (iso) {
    const [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    if (!validDay(y, mo, d)) return null;
    if (iso[4] === undefined) return { kind: "day", ymd: ymdOf(y, mo, d), written: text };
    const [h, mi, s] = [Number(iso[4]), Number(iso[5]), Number(iso[6] ?? 0)];
    if (h > 23 || mi > 59 || s > 59) return null;
    const written = ymdOf(y, mo, d);
    const midnight = h === 0 && mi === 0 && s === 0;
    const zone = iso[7];
    if (zone) {
      const sign = zone[0] === "-" ? -1 : 1;
      const digits = zone.replace(/[^0-9]/g, "");
      const offset = zone.toUpperCase() === "Z" ? 0 : sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || 0));
      if (Math.abs(offset) > 14 * 60) return null;
      return { kind: "instant", ms: Date.UTC(y, mo - 1, d, h, mi, s) - offset * 60_000, written, midnight };
    }
    return { kind: "instant", ms: zonedToMs(y, mo, d, h, mi, s, tz), written, midnight };
  }
  const w = WRITTEN.exec(text);
  if (w) {
    const month = MONTHS.indexOf(w[1].slice(0, 3).toLowerCase()) + 1;
    const [d, y] = [Number(w[2]), Number(w[3])];
    if (!month || !validDay(y, month, d)) return null;
    if (w[4] === undefined) return { kind: "day", ymd: ymdOf(y, month, d), written: text };
    let h = Number(w[4]);
    const mi = Number(w[5]), s = Number(w[6] ?? 0), ampm = w[7]?.toLowerCase().replace(/\./g, "");
    if (ampm) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (ampm === "pm" ? 12 : 0);
    }
    if (h > 23 || mi > 59 || s > 59) return null;
    return { kind: "instant", ms: zonedToMs(y, month, d, h, mi, s, tz), written: ymdOf(y, month, d), midnight: h === 0 && mi === 0 && s === 0 };
  }
  return null;
}

const YES = /^(yes|y|true|1|all.?day)$/i;
const NO = /^(no|n|false|0|)$/i;

interface RawEvent { title: unknown; start: unknown; end: unknown; allDay: unknown; calendar: unknown }

/** Field names Shortcuts users are likely to type, compared without case or punctuation. */
const ALIASES: Record<keyof RawEvent, string[]> = {
  title: ["title", "name", "summary", "subject", "event"],
  start: ["start", "startdate", "starts", "from", "begin", "begins"],
  end: ["end", "enddate", "ends", "to", "until", "finish"],
  allDay: ["allday", "isallday", "alldayevent", "allday?"],
  calendar: ["calendar", "calendarname", "cal"],
};

function fromObject(obj: Record<string, unknown>): RawEvent {
  const byName = new Map<string, unknown>();
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__") continue;
    byName.set(k.toLowerCase().replace(/[^a-z0-9?]/g, ""), v);
  }
  const pick = (field: keyof RawEvent) => {
    for (const name of ALIASES[field]) if (byName.has(name)) return byName.get(name);
    return undefined;
  };
  // A Shortcut can send a date as {"date": "..."} or as text; only the text counts.
  return { title: pick("title"), start: pick("start"), end: pick("end"), allDay: pick("allDay"), calendar: pick("calendar") };
}

/** `start | end | allDay | calendar | title`, one event a line. The title is last, so it may hold " | " itself. */
function fromLines(text: string): RawEvent[] {
  const records: string[] = [];
  for (const line of text.split(/\r\n|\r|\n|\u2028|\u2029/)) {
    if (!line.trim()) continue;
    // A title with a line break in it carries on onto the next line, which does not start with a date.
    if (records.length && !/^\s*(\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9}\.?\s+\d{1,2},)/.test(line) && !/ \| /.test(line)) records[records.length - 1] += " " + line.trim();
    else records.push(line);
  }
  const out: RawEvent[] = [];
  for (const rec of records) {
    const parts = rec.split(/\s\|\s/);
    if (parts.length < 4) { out.push({ title: undefined, start: undefined, end: undefined, allDay: undefined, calendar: undefined }); continue; }
    const hasFlag = parts.length >= 5 && (YES.test(parts[2].trim()) || NO.test(parts[2].trim()));
    out.push(hasFlag
      ? { start: parts[0], end: parts[1], allDay: parts[2], calendar: parts[3], title: parts.slice(4).join(" | ") }
      : { start: parts[0], end: parts[1], allDay: undefined, calendar: parts[2], title: parts.slice(3).join(" | ") });
  }
  return out;
}

function toEvent(raw: RawEvent, tz: string): { event: CalendarEvent } | { bad: string } {
  const startWhen = readWhen(raw.start, tz);
  if (!startWhen) return { bad: typeof raw.start === "string" ? cleanText(raw.start, 40) : "(no start)" };
  const endWhen = raw.end === undefined || raw.end === "" || raw.end === null ? null : readWhen(raw.end, tz);
  if (raw.end !== undefined && raw.end !== "" && raw.end !== null && !endWhen) return { bad: typeof raw.end === "string" ? cleanText(raw.end, 40) : "(no end)" };
  const title = cleanText(raw.title, CALENDAR_LIMITS.title) || "(no title)";
  const calendar = cleanText(raw.calendar, CALENDAR_LIMITS.calendar);

  const flag = typeof raw.allDay === "string" ? raw.allDay.trim() : raw.allDay;
  const said = flag === true || flag === 1 || (typeof flag === "string" && YES.test(flag)) ? true
    : flag === false || flag === 0 || (typeof flag === "string" && NO.test(flag) && flag !== "") ? false : undefined;
  const atMidnight = (w: When | null): w is Extract<When, { kind: "instant" }> => w?.kind === "instant" && w.midnight === true;
  // Not told: dates without a time, or a stretch of nearly a day or more that starts at midnight, are all-day.
  const inferred = (startWhen.kind === "day" && (!endWhen || endWhen.kind === "day"))
    || (atMidnight(startWhen) && endWhen?.kind === "instant" && endWhen.ms - startWhen.ms >= 23 * 3_600_000);
  const allDay = said ?? inferred;

  if (allDay) {
    // An all-day event has no zone. Its days are the ones written, so a phone in another zone cannot move it.
    const startDate = startWhen.kind === "day" ? startWhen.ymd : startWhen.written;
    let endDate = startDate;
    if (endWhen) {
      endDate = endWhen.kind === "day" ? endWhen.ymd : endWhen.written;
      // Midnight at the end belongs to the next day, so the event's last day is the one before it.
      if (atMidnight(endWhen) && endDate > startDate) endDate = addDays(endDate, -1);
    }
    if (endDate < startDate) endDate = startDate;
    return { event: { title, calendar, allDay: true, startDate, endDate } };
  }

  const startMs = startWhen.kind === "instant" ? startWhen.ms : zonedToMs(...(startWhen.ymd.split("-").map(Number) as [number, number, number]), 0, 0, 0, tz);
  let endMs = endWhen ? (endWhen.kind === "instant" ? endWhen.ms : zonedToMs(...(endWhen.ymd.split("-").map(Number) as [number, number, number]), 0, 0, 0, tz)) : startMs;
  if (endMs < startMs) endMs = startMs;
  const startDate = dayInZone(startMs, tz);
  // An event that ends exactly at midnight does not touch the next day.
  const endDate = dayInZone(endMs > startMs ? endMs - 1 : endMs, tz);
  return { event: { title, calendar, allDay: false, startDate, endDate, startAt: new Date(startMs).toISOString(), endAt: new Date(endMs).toISOString() } };
}

/** Drops events that ended before today in the user's zone. */
export function dropPast(events: CalendarEvent[], nowMs: number, tz: string): CalendarEvent[] {
  const today = dayInZone(nowMs, tz);
  return events.filter((e) => e.endDate >= today);
}

export interface ParseOptions { nowMs: number; fallbackZone?: string }

/**
 * Reads a whole upload. It refuses one with no event left, because a Shortcut that could not read the calendar
 * looks just like that, and an empty copy must never pass for a free calendar.
 */
export function parseUpload(bytes: Buffer, options: ParseOptions): UploadResult {
  const decoded = decodeBody(bytes);
  if (!decoded.ok) return fail(400, "encoding", "The text could not be read. Send it as UTF-8 text.");
  const text = decoded.text.replace(/^\uFEFF/, "").trim();
  if (!text) return fail(422, "empty", "Nothing was sent, so Zeus kept its last copy of your calendar.");

  let tz = options.fallbackZone && isValidTimeZone(options.fallbackZone) ? options.fallbackZone : computerTimeZone();
  let days: number = CALENDAR_LIMITS.daysDefault;
  let rows: RawEvent[];
  if (text[0] === "{" || text[0] === "[") {
    let json: unknown;
    try { json = JSON.parse(text); } catch { return fail(400, "json", "That is not valid JSON."); }
    let list: unknown = json;
    if (json && typeof json === "object" && !Array.isArray(json)) {
      const body = json as Record<string, unknown>;
      if (isValidTimeZone(body.timeZone)) tz = body.timeZone;
      if (typeof body.days === "number" && Number.isFinite(body.days)) days = Math.min(CALENDAR_LIMITS.daysMax, Math.max(1, Math.round(body.days)));
      list = body.events;
      // A Shortcut that put the list in as text sends it as a string.
      if (typeof list === "string") {
        const inner = list.trim();
        try { list = JSON.parse(inner); } catch { list = decodeLines(inner); }
      }
    }
    if (!Array.isArray(list)) return fail(400, "shape", "Expected a list of events.");
    if (list.length > CALENDAR_LIMITS.events) return fail(413, "count", `Too many events: at most ${CALENDAR_LIMITS.events}. Ask for a shorter stretch of days.`);
    rows = list.map((item) => item && typeof item === "object" && !Array.isArray(item)
      ? fromObject(item as Record<string, unknown>)
      : { title: undefined, start: undefined, end: undefined, allDay: undefined, calendar: undefined });
  } else {
    rows = decodeLines(text);
    if (rows.length > CALENDAR_LIMITS.events) return fail(413, "count", `Too many events: at most ${CALENDAR_LIMITS.events}. Ask for a shorter stretch of days.`);
  }
  if (rows.length === 0) return fail(422, "empty", "No events came through, so Zeus kept its last copy of your calendar.");

  const seen = new Set<string>();
  const events: CalendarEvent[] = [];
  let dropped = 0;
  let sampleBadDate: string | undefined;
  for (const raw of rows) {
    const made = toEvent(raw, tz);
    if ("bad" in made) {
      dropped++;
      sampleBadDate ??= made.bad;
      continue;
    }
    const e = made.event;
    const key = `${e.calendar}\u0000${e.title}\u0000${e.startAt ?? e.startDate}\u0000${e.endAt ?? e.endDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(e);
  }
  const received = rows.length;
  if (dropped > 0 && dropped * 2 > received) {
    return fail(422, "unreadable", `Most dates could not be read${sampleBadDate ? ` (for example "${sampleBadDate}")` : ""}. Use Format Date with ISO 8601 in the Shortcut.`);
  }
  const live = dropPast(events, options.nowMs, tz);
  if (live.length === 0) {
    return fail(422, "none-ahead", "No event today or later came through, so Zeus kept its last copy. Check the Shortcut's date filter.");
  }
  // Furthest first would hide that this is a window; keep them in time order.
  live.sort((a, b) => a.startDate.localeCompare(b.startDate) || (a.startAt ?? "").localeCompare(b.startAt ?? "") || a.title.localeCompare(b.title));
  return { ok: true, upload: { events: live, dropped, received, timeZone: tz, days, ...(sampleBadDate ? { sampleBadDate } : {}) } };
}

function decodeLines(text: string): RawEvent[] {
  return fromLines(text);
}

/** Days from the first day of an event to its last, as a count of calendar days it touches. */
export const spanDays = (e: CalendarEvent) => daysBetween(e.startDate, e.endDate) + 1;
export const startMinute = (e: CalendarEvent, tz: string) => (e.startAt ? minutesInZone(Date.parse(e.startAt), tz) : 0);
