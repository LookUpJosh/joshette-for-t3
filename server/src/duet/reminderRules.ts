/**
 * Which things matter this morning, and when. Everything here is plain rules over plain data, so the brief never
 * depends on a model for a date: each date a reminder shows comes from a calendar event, an open loop or a saved
 * note, and says which.
 */
import crypto from "node:crypto";
import type { DuetLoop, DuetMemoryItem } from "../types.js";
import { cleanText, type CalendarEvent } from "./calendarEvents.js";
import { computerTimeZone, dayInZone, dayLabel, datesIn, daysBetween, firstDateIn, isWeekend, minutesInZone } from "./dates.js";

export type ReminderKind = "renewal" | "timesheet" | "deadline" | "appointment" | "task" | "note";
export type ReminderSource = "calendar" | "loop" | "note";

/**
 * `lead`: days before the date to start mentioning it. `close`: days before it, or fewer, when it is worth saying once
 * more. `weight`: what missing it costs, to pick among several.
 */
export const KIND_RULES: Record<ReminderKind, { lead: number; close: number; weight: number; noun: string }> = {
  renewal: { lead: 28, close: 7, weight: 5, noun: "renewal" },
  deadline: { lead: 5, close: 1, weight: 4, noun: "deadline" },
  timesheet: { lead: 1, close: 0, weight: 3, noun: "timesheet" },
  task: { lead: 3, close: 1, weight: 3, noun: "task" },
  appointment: { lead: 2, close: 0, weight: 2, noun: "appointment" },
  note: { lead: 7, close: 2, weight: 1, noun: "dated note" },
};

export const MAX_ITEMS = 3;
/** An open loop this far past its date is still worth a word. Older ones are left to the loops list. */
export const OVERDUE_DAYS = 14;

export function classify(text: string): ReminderKind | null {
  if (/\b(time ?sheets?|submit (?:my |your |the )?(?:time|hours)|log (?:my |your )?hours|payroll|expense report)\b/i.test(text)) return "timesheet";
  if (/\b(renew(?:al|s)?|expires?|expiry|expiration|licen[cs]e|subscription|certificate|domain|warranty|passport|membership)\b/i.test(text)) return "renewal";
  if (/\b(appointment|dentist|doctor|check-?up|interview|flight|exam)\b/i.test(text)) return "appointment";
  if (/\b(due|deadline|submit|submission|filing|file (?:my |the )?\w+|taxes|tax|rent|bill|payment|invoice)\b/i.test(text)) return "deadline";
  return null;
}

const hash8 = (value: string) => crypto.createHash("sha1").update(value).digest("hex").slice(0, 8);
const normal = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

export interface Candidate {
  /** Stable for the same thing on the same day. A moved date is a new key. */
  key: string;
  /** The same thing across dates, to tell a moved item from a different one. */
  seriesKey: string;
  kind: ReminderKind;
  title: string;
  dueDate: string;
  source: ReminderSource;
  /** What the date was read from, in words, so the card can say where it came from. */
  sourceLabel: string;
  timeText?: string;
  yearAssumed?: boolean;
}

const timeText = (e: CalendarEvent, tz: string): string | undefined => {
  if (!e.startAt) return undefined;
  const m = minutesInZone(Date.parse(e.startAt), tz), h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export function calendarCandidates(events: CalendarEvent[], today: string, tz: string): Candidate[] {
  const out: Candidate[] = [];
  for (const e of events) {
    const kind = classify(e.title);
    if (!kind || e.startDate < today || isMarker(e)) continue;
    const series = `calendar:${hash8(normal(e.title) + "\u0000" + normal(e.calendar))}`;
    out.push({
      key: `${series}:${e.startDate}`, seriesKey: series, kind, title: e.title, dueDate: e.startDate, source: "calendar",
      sourceLabel: `your calendar${e.calendar ? ` (${e.calendar})` : ""}, ${dayLabel(e.startDate)}`, timeText: timeText(e, tz),
    });
  }
  return out;
}

const dayOf = (text: string, today: string, tz: string): { ymd: string; yearAssumed: boolean } | null => {
  // An exact moment falls on the day it is here, not in Greenwich.
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})$/i.test(text.trim())) {
    const ms = Date.parse(text.trim());
    if (!Number.isNaN(ms)) return { ymd: dayInZone(ms, tz), yearAssumed: false };
  }
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text.trim());
  if (iso) return { ymd: iso[1], yearAssumed: false };
  return firstDateIn(text, today);
};

export function loopCandidates(loops: DuetLoop[], today: string, tz = computerTimeZone()): Candidate[] {
  const out: Candidate[] = [];
  for (const loop of loops) {
    if (loop.status === "done" || !loop.dueAt) continue;
    const due = dayOf(loop.dueAt, today, tz);
    if (!due || daysBetween(today, due.ymd) < -OVERDUE_DAYS) continue;
    out.push({
      key: `loop:${loop.id}:${due.ymd}`, seriesKey: `loop:${loop.id}`, kind: classify(loop.title) ?? "task", title: loop.title.slice(0, 120),
      dueDate: due.ymd, source: "loop", sourceLabel: `your open loop, due ${dayLabel(due.ymd)}`, yearAssumed: due.yearAssumed,
    });
  }
  return out;
}

export function noteCandidates(notes: DuetMemoryItem[], today: string): Candidate[] {
  const out: Candidate[] = [];
  for (const note of notes) {
    const due = firstDateIn(note.content, today);
    if (!due || due.ymd < today) continue;
    const title = note.content.replace(/\s+/g, " ").trim().slice(0, 100);
    out.push({
      key: `note:${note.id}:${due.ymd}`, seriesKey: `note:${note.id}`, kind: classify(note.content) ?? "note", title,
      dueDate: due.ymd, source: "note", sourceLabel: `a saved note, ${dayLabel(due.ymd)}${due.yearAssumed ? " (the note gives no year)" : ""}`, yearAssumed: due.yearAssumed,
    });
  }
  return out;
}

// ---------- Holidays, days off and busy days ----------

export interface DayFact { holiday?: string; dayOff?: string; busy?: string }

const HOLIDAY = /\b(holidays?|bank holidays?|public holidays?)\b/i;
const DAY_OFF = /\b(day off|days off|off work|out of office|ooo|pto|vacation|annual leave|time off|sick day|sick leave|office closed|campus closed|no school|school break|winter break|spring break|leave of absence)\b/i;
export const BUSY_EVENTS = 5;
export const BUSY_MINUTES = 6 * 60;

/** Events that only say what kind of day it is. They are never reminders themselves. */
const isMarker = (e: CalendarEvent) => e.allDay && (HOLIDAY.test(e.calendar) || HOLIDAY.test(e.title) || DAY_OFF.test(e.title));

export function dayFacts(events: CalendarEvent[], date: string, skip?: (e: CalendarEvent) => boolean): DayFact {
  const fact: DayFact = {};
  const spans: Array<[number, number]> = [];
  let timed = 0;
  for (const e of events) {
    if (e.startDate > date || e.endDate < date || skip?.(e)) continue;
    if (e.allDay) {
      if (HOLIDAY.test(e.calendar) || HOLIDAY.test(e.title)) fact.holiday ??= e.title;
      else if (DAY_OFF.test(e.title)) fact.dayOff ??= e.title;
      continue;
    }
    const startAt = Date.parse(e.startAt ?? ""), endAt = Date.parse(e.endAt ?? "");
    if (DAY_OFF.test(e.title) && endAt - startAt >= 8 * 3_600_000) { fact.dayOff ??= e.title; continue; }
    timed++;
    if (e.startDate === e.endDate && Number.isFinite(startAt) && Number.isFinite(endAt)) spans.push([startAt, endAt]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let minutes = 0, reach = -Infinity;
  for (const [a, b] of spans) {
    const from = Math.max(a, reach);
    if (b > from) minutes += (b - from) / 60_000;
    reach = Math.max(reach, b);
  }
  if (timed >= BUSY_EVENTS || minutes >= BUSY_MINUTES) fact.busy = `${timed} events`;
  return fact;
}

export const isBad = (f: DayFact) => Boolean(f.holiday || f.dayOff || f.busy);

export function describeFact(f: DayFact): string {
  return f.holiday ? `a holiday (${f.holiday})` : f.dayOff ? `a day off (${f.dayOff})` : f.busy ? `a busy day (${f.busy})` : "";
}

/**
 * An earlier day to do it: the closest before the date that is not a holiday, day off or busy day, preferring a weekday,
 * and not before today. Null when there is no earlier day.
 */
export function suggestEarlier(due: string, today: string, factsOn: (date: string) => DayFact): string | null {
  if (daysBetween(today, due) <= 0) return null;
  for (const weekdaysOnly of [true, false]) {
    for (let d = daysBetween(today, due) - 1; d >= 0; d--) {
      const date = shift(today, d);
      if (weekdaysOnly && isWeekend(date)) continue;
      if (!isBad(factsOn(date))) return date;
    }
  }
  return today;
}

const shift = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
};

// ---------- Deciding what to say ----------

export type LedgerStatus = "open" | "snoozed" | "done" | "started" | "gone";

export interface LedgerEntry {
  key: string;
  seriesKey: string;
  kind: ReminderKind;
  /** Short, so a gone or moved item can still be named. */
  label: string;
  dueDate: string;
  source: ReminderSource;
  status: LedgerStatus;
  raisedAt?: string;
  raisedCount: number;
  /** "early" until the date is close, then "close", and for a task "today" on the day itself. Each is said once. */
  phase?: "early" | "close" | "today";
  suggested?: string | null;
  snoozeUntil?: string;
  goneAt?: string;
  movedFrom?: string;
  lastAction?: { type: "done" | "later" | "start"; at: string };
}

export type RaiseReason = "new" | "close" | "today" | "changed" | "snooze-over" | "back" | "moved";

export interface Evaluated extends Candidate {
  daysUntil: number;
  /** Days to the day it aims at. */
  targetDays: number;
  fact: DayFact;
  suggested: string | null;
  /** The day the reminder aims at: the earlier day when the date is a bad one. */
  target: string;
  eligible: boolean;
  phase: "early" | "close" | "today";
  reason: RaiseReason | null;
  movedFrom?: string;
}

export function evaluate(c: Candidate, today: string, events: CalendarEvent[] | null, entry: LedgerEntry | undefined): Evaluated {
  const rule = KIND_RULES[c.kind];
  const fact = events ? dayFacts(events, c.dueDate, (e) => c.source === "calendar" && cleanText(e.title, 100) === c.title && e.startDate === c.dueDate) : {};
  const suggested = events && isBad(fact) ? suggestEarlier(c.dueDate, today, (d) => dayFacts(events, d)) : null;
  const target = suggested ?? c.dueDate;
  const daysUntil = daysBetween(today, c.dueDate);
  const phase = isTaskToday({ source: c.source, daysUntil }) ? "today" : daysUntil <= rule.close ? "close" : "early";
  const targetDays = daysBetween(today, target);
  const eligible = targetDays <= rule.lead && daysUntil >= -OVERDUE_DAYS;
  return { ...c, daysUntil, targetDays, fact, suggested, target, eligible, phase, reason: eligible ? reasonFor(entry, phase, suggested, today) : null };
}

function reasonFor(entry: LedgerEntry | undefined, phase: Evaluated["phase"], suggested: string | null, today: string): RaiseReason | null {
  if (!entry) return "new";
  switch (entry.status) {
    case "done":
    case "started":
      return null;
    case "gone":
      return "back";
    case "snoozed":
      return entry.snoozeUntil && today >= entry.snoozeUntil ? "snooze-over" : null;
    case "open":
      if (!entry.raisedAt) return "new";
      if (phase === "today" && entry.phase !== "today") return "today";
      if (phase === "close" && entry.phase === "early") return "close";
      if (suggested && suggested !== (entry.suggested ?? null)) return "changed";
      return null;
  }
}

/** A task due today has a card whatever else there is. */
const isTaskToday = (i: Pick<Evaluated, "source" | "daysUntil">) => i.source === "loop" && i.daysUntil === 0;

/** The few that matter now: soonest for what a miss would cost, one per series. Every task due today, and at most three others. */
export function pick(items: Evaluated[]): Evaluated[] {
  const score = (i: Evaluated) => i.targetDays - KIND_RULES[i.kind].weight * 3;
  const ranked = items.filter((i) => i.reason).sort((a, b) => score(a) - score(b) || a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key));
  const seen = new Set<string>();
  const out: Evaluated[] = [];
  let others = 0;
  for (const item of ranked) {
    if (seen.has(item.seriesKey) || (!isTaskToday(item) && ++others > MAX_ITEMS)) continue;
    seen.add(item.seriesKey);
    out.push(item);
  }
  return out;
}

/** Days to stay quiet after "remind me later": more when the date is far off, never past the date itself. */
export function snoozeDays(daysUntil: number): number {
  const wanted = daysUntil > 14 ? 7 : daysUntil > 3 ? 2 : 1;
  return Math.max(1, Math.min(wanted, daysUntil));
}

// ---------- Words ----------

export function fallbackWhy(i: Evaluated): string {
  const when = i.daysUntil < 0 ? `${-i.daysUntil} day${i.daysUntil === -1 ? "" : "s"} overdue` : i.daysUntil === 0 ? "today" : i.daysUntil === 1 ? "tomorrow" : `in ${i.daysUntil} days`;
  const late = i.daysUntil < 0 && i.kind !== "renewal";
  const base = late ? `${i.kind === "deadline" ? "The deadline" : "It"} was ${i.kind === "deadline" || i.kind === "appointment" ? "" : "due "}${when.replace("overdue", "ago")}.` : i.kind === "renewal" ? `Renewals can take a while to sort out, and this one is ${when}.`
    : i.kind === "timesheet" ? `It is due ${when}.`
    : i.kind === "deadline" ? `The deadline is ${when}.`
    : i.kind === "appointment" ? `It is ${when}.`
    : `It is due ${when}.`;
  return i.suggested ? `${base} ${dayWord(i.fact, i.dueDate)} so it is safer done by ${dayLabel(i.suggested)}.` : base;
}

const dayWord = (fact: DayFact, date: string) => `${dayLabel(date)} is ${describeFact(fact)}`;

export function fallbackNext(i: Evaluated): string {
  switch (i.kind) {
    case "renewal": return "I can draft a note asking about the renewal. I will not send it unless you say yes.";
    case "timesheet": return "Submit it today, and I can remind you again if you want.";
    case "deadline": return "I can draft what is needed so it is ready for you to check.";
    case "appointment": return "I can draft a list of what to bring or ask.";
    default: return "I can suggest a first step.";
  }
}

/**
 * Dates and day counts in a text that none of the item's own dates explains. A model's sentence about a date it was
 * not given is the one thing the card must not carry.
 */
export function untraced(text: string, allowedDays: string[], allowedCounts: number[]): string[] {
  const bad: string[] = [];
  for (const p of datesIn(text)) {
    const ok = allowedDays.some((d) => {
      const [y, m, day] = d.split("-").map(Number);
      return m === p.month && day === p.day && (!p.year || p.year === y);
    });
    if (!ok) bad.push(`${p.month}/${p.day}`);
  }
  for (const m of text.matchAll(/\b(\d{1,3})\s*[- ]?(day|week)s?\b/gi)) {
    const n = Number(m[1]);
    const ok = m[2].toLowerCase() === "day" ? allowedCounts.includes(n) : allowedCounts.some((d) => Math.abs(n * 7 - d) <= 3);
    if (!ok) bad.push(m[0]);
  }
  return bad;
}
