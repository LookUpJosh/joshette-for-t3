/**
 * The phone's calendar as Zeus keeps it: one copy, replaced whole by each upload, in the local data folder only,
 * and a separate key that can upload that copy and do nothing else.
 *
 *   calendar-key.json   the key's hash (never the key), whether it is on, when it was last used
 *   calendar.json       the events: title, days, calendar name. Nothing else about them.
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
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest();

export class CalendarStore {
  private readonly keyPath: string;
  private readonly copyPath: string;
  private key: KeyFile | null = null;
  private copy: CalendarCopy | null = null;

  constructor(dir: string, private readonly now: () => number = Date.now) {
    this.keyPath = path.join(dir, "calendar-key.json");
    this.copyPath = path.join(dir, "calendar.json");
    this.key = this.load<KeyFile>(this.keyPath, (k) => typeof k?.hash === "string" && /^[0-9a-f]{64}$/.test(k.hash) && typeof k.id === "string");
    this.copy = this.load<CalendarCopy>(this.copyPath, (c) => Array.isArray(c?.events) && typeof c.receivedAt === "string" && Number.isFinite(Date.parse(c.receivedAt)));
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
  }

  /** The copy with past events dropped, and how old it is. Null when nothing has ever arrived. */
  read(): { copy: CalendarCopy; freshness: Freshness } | null {
    if (!this.copy) return null;
    const tz = isValidTimeZone(this.copy.timeZone) ? this.copy.timeZone : computerTimeZone();
    const events = dropPast(this.copy.events, this.now(), tz);
    return {
      copy: { ...this.copy, timeZone: tz, events },
      freshness: freshnessOf(Date.parse(this.copy.receivedAt), this.now()),
    };
  }

  status(): CalendarStatus {
    const read = this.read();
    return {
      hasKey: Boolean(this.key), enabled: Boolean(this.key?.enabled),
      keyCreatedAt: this.key?.createdAt ?? null, lastUsedAt: this.key?.lastUsedAt ?? null,
      receivedAt: this.copy?.receivedAt ?? null, freshness: read?.freshness ?? "none",
      eventCount: read?.copy.events.length ?? 0, days: this.copy?.days ?? null, dropped: this.copy?.dropped ?? 0,
      lastProblem: this.key?.lastProblem ?? null,
    };
  }
}
