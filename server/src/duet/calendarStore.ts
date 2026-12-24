/**
 * The calendar as Zeus keeps it, in the local data folder only. Two sources can feed it, each with its own copy that
 * the next read replaces whole. Google Calendar (read through a small hidden session) is the main one; the iPhone
 * upload is optional and has a separate key that can upload that copy and do nothing else.
 *
 *   calendar-google.json  Google's copy and its settings: title, days, calendar name. Nothing else about an event.
 *   calendar-key.json     the phone key's hash (never the key), whether it is on, when it was last used
 *   calendar.json         the phone's copy, in the same form
 *
 * Reading merges the copies that are not too old and lists an event once even when both sources have it.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dropPast, type CalendarEvent, type ParsedUpload } from "./calendarEvents.js";
import { computerTimeZone, isValidTimeZone } from "./dates.js";

const HOUR = 3_600_000;
/** Within this the copy counts as today's. Past it, it is the day before's. */
export const FRESH_HOURS = 12;
/** Past this the copy is too old to say anything about what is coming. */
export const STALE_HOURS = 36;

export type Freshness = "fresh" | "aging" | "stale";

export function freshnessOf(receivedAtMs: number, nowMs: number): Freshness {
  const age = nowMs - receivedAtMs;
  return age <= FRESH_HOURS * HOUR ? "fresh" : age <= STALE_HOURS * HOUR ? "aging" : "stale";
}

export interface CalendarCopy {
  receivedAt: string;
  timeZone: string;
  days: number;
  /** Events that arrived with a date Zeus could not read. */
  dropped: number;
  events: CalendarEvent[];
  /** Google only: how many calendars were read. */
  calendars?: number;
}

export type SourceName = "google" | "phone";

/** Google's settings and what happened at its last read. A problem is plain words and never holds event text. */
export interface GoogleState {
  version: 1;
  enabled: boolean;
  /** The T3 account that has the Google connector. */
  account: string;
  /** The one hidden session reused for every read. */
  threadId: string | null;
  lastAttemptAt: string | null;
  lastProblem: { at: string; code: string; message: string } | null;
  /** How the last read was checked: against the connector's own replies, or only that its calls ran. */
  checked: "replies" | "calls" | null;
  copy: CalendarCopy | null;
}

export const DEFAULT_GOOGLE_ACCOUNT = "claudeAgent";

export interface SourceView {
  receivedAt: string | null;
  freshness: Freshness | "none";
  eventCount: number;
}

interface KeyFile {
  version: 1;
  /** Short and public: tells one key from the next in the status, nothing more. */
  id: string;
  hash: string;
  createdAt: string;
  enabled: boolean;
  lastUsedAt?: string;
  lastProblem?: { at: string; code: string; message: string };
}

export interface CalendarStatus {
  hasKey: boolean;
  enabled: boolean;
  keyCreatedAt: string | null;
  lastUsedAt: string | null;
  /** When the copy arrived, by Zeus's clock. */
  receivedAt: string | null;
  freshness: Freshness | "none";
  eventCount: number;
  days: number | null;
  dropped: number;
  /** The last upload that was turned away, and why. Cleared by the next one that is kept. */
  lastProblem: { at: string; code: string; message: string } | null;
  google: GoogleStatus;
  /** What the brief will use: both sources together. */
  merged: SourceView;
}

export interface GoogleStatus extends SourceView {
  enabled: boolean;
  account: string;
  lastAttemptAt: string | null;
  lastProblem: { at: string; code: string; message: string } | null;
  checked: "replies" | "calls" | null;
  calendars: number | null;
  days: number | null;
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest();

export class CalendarStore {
  private readonly keyPath: string;
  private readonly copyPath: string;
  private key: KeyFile | null = null;
  private copy: CalendarCopy | null = null;
  private readonly googlePath: string;
  private google: GoogleState;

  constructor(dir: string, private readonly now: () => number = Date.now) {
    this.keyPath = path.join(dir, "calendar-key.json");
    this.copyPath = path.join(dir, "calendar.json");
    this.googlePath = path.join(dir, "calendar-google.json");
    this.key = this.load<KeyFile>(this.keyPath, (k) => typeof k?.hash === "string" && /^[0-9a-f]{64}$/.test(k.hash) && typeof k.id === "string");
    this.copy = this.load<CalendarCopy>(this.copyPath, validCopy);
    const saved = this.load<GoogleState>(this.googlePath, (g) => g?.version === 1 && typeof g.account === "string");
    this.google = {
      version: 1, enabled: true, account: DEFAULT_GOOGLE_ACCOUNT, threadId: null, lastAttemptAt: null, lastProblem: null, checked: null, copy: null,
      ...(saved ?? {}),
    };
    if (this.google.copy && !validCopy(this.google.copy)) this.google.copy = null;
  }

  // ----- Google -----

  googleSettings(): { enabled: boolean; account: string; threadId: string | null } {
    const { enabled, account, threadId } = this.google;
    return { enabled, account, threadId };
  }

  /** Turns Google on or off, or picks the account. A different account starts a new hidden session. */
  setGoogle(change: { enabled?: boolean; account?: string }): void {
    if (change.account !== undefined) {
      const account = change.account.trim();
      if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(account)) throw new Error("That is not an account name Zeus can use.");
      if (account !== this.google.account) this.google = { ...this.google, account, threadId: null };
    }
    if (change.enabled !== undefined) this.google = { ...this.google, enabled: change.enabled };
    this.saveGoogle();
  }

  setGoogleThread(threadId: string | null): void {
    this.google = { ...this.google, threadId };
    this.saveGoogle();
  }

  /** Replaces Google's copy. Only what the parser kept is stored. */
  acceptGoogle(upload: ParsedUpload, meta: { calendars: number; checked: "replies" | "calls" }): CalendarCopy {
    const at = new Date(this.now()).toISOString();
    const copy: CalendarCopy = {
      receivedAt: at, timeZone: upload.timeZone, days: upload.days, dropped: upload.dropped, events: upload.events, calendars: meta.calendars,
    };
    this.google = { ...this.google, copy, lastAttemptAt: at, lastProblem: null, checked: meta.checked };
    this.saveGoogle();
    return copy;
  }

  /** A read that did not give a usable copy. The old copy stays, and keeps ageing. */
  rejectGoogle(code: string, message: string): void {
    const at = new Date(this.now()).toISOString();
    this.google = { ...this.google, lastAttemptAt: at, lastProblem: { at, code, message: message.slice(0, 240) } };
    this.saveGoogle();
  }

  private saveGoogle(): void {
    this.write(this.googlePath, this.google);
  }

  private load<T>(file: string, valid: (value: T) => boolean): T | null {
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8")) as T;
      return valid(value) ? value : null;
    } catch {
      return null;
    }
  }

  private write(file: string, value: unknown): void {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  /** Makes a new key, replacing any old one at once, and returns it. This is the only time it exists in the clear. */
  createKey(): string {
    const key = `zck_${crypto.randomBytes(32).toString("base64url")}`;
    this.key = {
      version: 1, id: crypto.randomBytes(3).toString("hex"), hash: sha256(key).toString("hex"),
      createdAt: new Date(this.now()).toISOString(), enabled: true,
    };
    this.write(this.keyPath, this.key);
    return key;
  }

  setEnabled(enabled: boolean): void {
    if (!this.key) throw new Error("There is no key yet. Make one first.");
    this.key = { ...this.key, enabled };
    this.write(this.keyPath, this.key);
  }

  /** "bad" for no key or a wrong one: a caller learns nothing more. "off" only for the right key, turned off. */
  verify(candidate: string): "ok" | "off" | "bad" {
    if (!this.key || typeof candidate !== "string" || candidate.length < 20 || candidate.length > 200) return "bad";
    if (!crypto.timingSafeEqual(sha256(candidate), Buffer.from(this.key.hash, "hex"))) return "bad";
    return this.key.enabled ? "ok" : "off";
  }

  /** Replaces the copy. Only what the parser kept is stored. */
  accept(upload: ParsedUpload): CalendarCopy {
    const copy: CalendarCopy = {
      receivedAt: new Date(this.now()).toISOString(), timeZone: upload.timeZone, days: upload.days,
      dropped: upload.dropped, events: upload.events,
    };
    this.write(this.copyPath, copy);
    this.copy = copy;
    if (this.key) {
      const { lastProblem: _gone, ...rest } = this.key;
      this.key = { ...rest, lastUsedAt: copy.receivedAt };
      this.write(this.keyPath, this.key);
    }
    return copy;
  }

  /** Remembers that an upload was turned away. The old copy stays, and keeps ageing. */
  reject(code: string, message: string): void {
    if (!this.key) return;
    this.key = { ...this.key, lastUsedAt: new Date(this.now()).toISOString(), lastProblem: { at: new Date(this.now()).toISOString(), code, message: message.slice(0, 200) } };
    this.write(this.keyPath, this.key);
  }

  /** Forgets every event. The key stays. */
  clear(): void {
    this.copy = null;
    fs.rmSync(this.copyPath, { force: true });
    if (this.google.copy) {
      this.google = { ...this.google, copy: null, checked: null };
      this.saveGoogle();
    }
  }

  /** One source's copy with past events dropped, and how old it is. */
  private viewOf(copy: CalendarCopy | null): { copy: CalendarCopy; freshness: Freshness } | null {
    if (!copy) return null;
    const tz = isValidTimeZone(copy.timeZone) ? copy.timeZone : computerTimeZone();
    return {
      copy: { ...copy, timeZone: tz, events: dropPast(copy.events, this.now(), tz) },
      freshness: freshnessOf(Date.parse(copy.receivedAt), this.now()),
    };
  }

  /**
   * What the brief uses: every copy that is not too old, or all of them when each is, with an event that both sources
   * hold listed once. Google's copy goes first, so its wording of a shared event is the one kept. Null when nothing has
   * ever arrived. How fresh it is says how fresh the best source is.
   */
  read(): { copy: CalendarCopy; freshness: Freshness } | null {
    const views = [this.viewOf(this.google.enabled ? this.google.copy : null), this.viewOf(this.copy)].filter((v): v is NonNullable<typeof v> => v !== null);
    if (views.length === 0) return null;
    const usable = views.filter((v) => v.freshness !== "stale");
    const used = usable.length ? usable : views;
    const newest = used.reduce((a, b) => (Date.parse(b.copy.receivedAt) > Date.parse(a.copy.receivedAt) ? b : a));
    const seen = new Set<string>();
    const events: CalendarEvent[] = [];
    for (const v of used) {
      for (const e of v.copy.events) {
        const key = `${e.title.trim().toLowerCase().replace(/\s+/g, " ")}\u0000${e.startAt ?? e.startDate}\u0000${e.endAt ?? e.endDate}\u0000${e.allDay}`;
        if (seen.has(key)) continue;
        seen.add(key);
        events.push(e);
      }
    }
    events.sort((a, b) => a.startDate.localeCompare(b.startDate) || (a.startAt ?? "").localeCompare(b.startAt ?? "") || a.title.localeCompare(b.title));
    return {
      copy: { ...newest.copy, events, dropped: used.reduce((n, v) => n + v.copy.dropped, 0) },
      freshness: used.some((v) => v.freshness === "fresh") ? "fresh" : used.some((v) => v.freshness === "aging") ? "aging" : "stale",
    };
  }

  status(): CalendarStatus {
    const phone = this.viewOf(this.copy);
    const google = this.viewOf(this.google.copy);
    const merged = this.read();
    return {
      hasKey: Boolean(this.key), enabled: Boolean(this.key?.enabled),
      keyCreatedAt: this.key?.createdAt ?? null, lastUsedAt: this.key?.lastUsedAt ?? null,
      receivedAt: this.copy?.receivedAt ?? null, freshness: phone?.freshness ?? "none",
      eventCount: phone?.copy.events.length ?? 0, days: this.copy?.days ?? null, dropped: this.copy?.dropped ?? 0,
      lastProblem: this.key?.lastProblem ?? null,
      google: {
        enabled: this.google.enabled, account: this.google.account, lastAttemptAt: this.google.lastAttemptAt,
        lastProblem: this.google.lastProblem, checked: this.google.checked, calendars: this.google.copy?.calendars ?? null,
        days: this.google.copy?.days ?? null,
        receivedAt: this.google.copy?.receivedAt ?? null, freshness: google?.freshness ?? "none", eventCount: google?.copy.events.length ?? 0,
      },
      merged: { receivedAt: merged?.copy.receivedAt ?? null, freshness: merged?.freshness ?? "none", eventCount: merged?.copy.events.length ?? 0 },
    };
  }
}

function validCopy(c: CalendarCopy | null | undefined): c is CalendarCopy {
  return Array.isArray(c?.events) && typeof c.receivedAt === "string" && Number.isFinite(Date.parse(c.receivedAt));
}
