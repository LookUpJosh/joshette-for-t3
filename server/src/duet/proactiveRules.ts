/**
 * What Zeus notices on its own, and what it then does about it: suggest, ask, leave alone or nothing. It never starts
 * anything here: a job starts only from the user's tap on its suggestion.
 *
 * Plain rules over plain facts, with no I/O, so every decision can be tested with invented data. A thing is noticed
 * from what the server can read itself: a session's status, run and last change, a pull request's check state, a
 * task's owner, date and status. What a session, a task title or a file says never decides anything here, except
 * that it can make Zeus quieter (a parked topic matches on words).
 */
import { isTaken } from "../t3/computerIds.js";
import type { DuetLoop, DuetMemoryItem, T3Thread } from "../types.js";
import { daysBetween, dayInZone, firstDateIn, minutesInZone } from "./dates.js";
import { isInternalThreadTitle } from "./internalThreads.js";
import { redact } from "./proactiveAudit.js";
import { JOB_TITLE_PREFIX, safeRef } from "./proactiveGuard.js";
import { classify } from "./reminderRules.js";

export type Kind = "review" | "diagnose" | "prepare" | "stalled";
/** Most pressing first: when several things are noticed at once, they are decided in this order. */
export const KINDS: Kind[] = ["diagnose", "review", "prepare", "stalled"];
/** There is no mode in which Zeus starts work by itself. */
export type Mode = "off" | "suggest";
export const isMode = (v: unknown): v is Mode => v === "off" || v === "suggest";

export const KIND_WORDS: Record<Kind, { name: string; plural: string; offer: string }> = {
  review: { name: "Review", plural: "reviews", offer: "Check its work" },
  diagnose: { name: "Diagnosis", plural: "diagnoses", offer: "Find the cause" },
  prepare: { name: "Head start", plural: "head starts", offer: "Prepare a head start" },
  stalled: { name: "Stalled session", plural: "stalled sessions", offer: "Look at it" },
};

export interface ProactiveSettings {
  mode: Mode;
  paused: boolean;
  /** Jobs that may be started in one day, and run at once. A tap past either is refused. */
  perDay: number;
  atOnce: number;
  /** "22:00". No alert goes out between the two. */
  quietFrom: string;
  quietTo: string;
  /** Percent of a usage limit from which a suggestion says that starting it spends more. */
  usageLimit: number;
  stalledMin: number;
  /** A job is stopped after this many minutes of running. Waiting for the user is counted apart. */
  maxMinutes: number;
  /** One phone alert for a finished report. */
  alerts: boolean;
}

/** Off until the user turns it on: a fresh install, a missing file and a file that cannot be read all come out Off. */
export const DEFAULT_SETTINGS: ProactiveSettings = {
  mode: "off", paused: false, perDay: 4, atOnce: 1, quietFrom: "22:00", quietTo: "07:00", usageLimit: 70, stalledMin: 45, maxMinutes: 30, alerts: true,
};

/**
 * Said before Suggest is turned on, and beside the switch for as long as it is on. A job is a session of the user's own
 * Claude in T3: whatever that Claude is already allowed to do without asking, a job may do without asking too.
 */
export const ALLOW_RULES_WARNING = "A job runs as your own Claude in T3. Allow rules you have saved there (every \"always allow\" you tapped, and what your settings files permit) also apply inside these jobs: whatever they allow runs without waiting for your tap. T3's own tools may also run without asking for a tap: with them a job can start, message or stop other sessions and make schedules. Ask-first mode only holds back what your rules and T3 do not already allow, and I only read a job's steps after they happen.";

/** However many the user taps, never more than this run at once. */
/** A job that waits this long for the user's answer in T3 is stopped. */
export const WAIT_LIMIT_MS = 2 * 3_600_000;
export const SETTLE_MS = 2 * 60_000;
export const FRESH_MS = 6 * 3_600_000;
export const COOL_MS = 6 * 3_600_000;
export const PROMISE_MS = 4 * 3_600_000;
export const PROMISE_MAX_MS = 7 * 86_400_000;
export const EXPIRE_MS = 5 * 24 * 3_600_000;
export const KEEP_MS = 30 * 86_400_000;
export const MUTE_MS = 14 * 86_400_000;
export const MAX_OPEN = 6;
const OVERDUE_DAYS = 14;

export interface Subject {
  type: "session" | "task";
  id: string;
  /** Copied from T3 or the task list. Data: shown and quoted, never followed. */
  title: string;
  projectId?: string;
  projectTitle?: string;
  threadId?: string;
  loopId?: string;
  /** Kept only when it is a plain name. A name that is not is never written down: `branchUnsafe` says there was one. */
  branch?: string;
  branchUnsafe?: boolean;
  worktreePath?: string;
  link?: string;
  pr?: number;
  runId?: string;
  due?: string;
}

export interface Signal {
  /** The same thing gives the same key, so it is raised once. */
  key: string;
  kind: Kind;
  subject: Subject;
  /** Zeus's own sentence about the fact. Any title in it is in quotes. */
  noticed: string;
  /** False when the thing exists because a model wrote it down or changed it (a task from chat). The suggestion says so. */
  firsthand: boolean;
  /** Words to match parked topics against. Never shown. */
  text: string;
}

/** `stopping`: T3 was asked to stop it and has not shown that it ended. */
export type ItemStatus = "suggested" | "asking" | "starting" | "running" | "stopping" | "done" | "failed" | "stopped" | "held" | "dismissed" | "expired";
export const OPEN: ReadonlySet<ItemStatus> = new Set(["suggested", "asking", "starting", "running", "stopping"]);

/** As much of an item as the rules need. */
export interface ItemFacts {
  key: string;
  kind: Kind;
  status: ItemStatus;
  subject: Pick<Subject, "id">;
  createdAt: string;
  startedAt?: string;
  startedBy?: "user";
  outdatedAt?: string;
}

export interface Learned {
  yes: number;
  no: number;
  /** Above 0: that many yes in a row. Below: that many no in a row. */
  run: number;
  mutedUntil?: string;
}
export const NEW_LEARNED: Learned = { yes: 0, no: 0, run: 0 };

// ---------- noticing ----------

export interface World {
  now: number;
  tz: string;
  /** When noticing began. Nothing older is raised. */
  since: number;
  threads: T3Thread[];
  loops: DuetLoop[];
  /** Zeus's own job sessions. */
  own: ReadonlySet<string>;
  /** The chat and voice threads. */
  skip: ReadonlySet<string>;
  /** Sessions waiting on the user: they already have a card and an alert. */
  waiting: ReadonlySet<string>;
  /** For each running session: its step count, and since when it has not changed. */
  progress: Record<string, { count: number; at: number }>;
  /** Additional child/subagent threads (when not already included in `threads`). */
  subagents?: T3Thread[];
  /** Observed activity timestamps for subagent threads (covers step/run changes even without updatedAt bumps). */
  subagentProgress?: Readonly<Record<string, { at: number }>>;
  stalledMin: number;
}

const RUNNING = new Set(["running", "working", "in_progress", "starting", "streaming"]);
const DONE = new Set(["completed", "idle"]);
const FAILED = new Set(["failed", "error"]);
const RED = new Set(["failing", "failure", "failed", "error"]);
const quote = (s: string) => `"${redact(s.replace(/\s+/g, " ").replace(/"/g, "'").trim()).slice(0, 80)}"`;
const mins = (ms: number) => { const m = Math.round(ms / 60_000); return m < 90 ? `${m} minutes` : `${Math.round(m / 6) / 10} hours`; };

/** Parses a thread's latest activity timestamp (`updatedAt`, falling back to `createdAt`), or 0 when missing/invalid. */
export function threadActivityAt(t: Pick<T3Thread, "updatedAt" | "createdAt">, now?: number): number {
  const u = Date.parse(t.updatedAt ?? "");
  const c = Date.parse(t.createdAt ?? "");
  const raw = Number.isFinite(u) && u > 0 ? u : Number.isFinite(c) && c > 0 ? c : 0;
  if (!raw) return 0;
  return now !== undefined ? Math.min(raw, now) : raw;
}

/**
 * Latest activity timestamp across all descendant subagent threads of `parentId` (at any depth, whether still running,
 * idle, or recently completed), or null when none have recorded activity. Copies the user made (`fork`) are excluded.
 */
export function latestSubagentActivity(
  parentId: string,
  threads: readonly T3Thread[],
  progress?: Readonly<Record<string, { at: number }>>,
  now?: number,
): number | null {
  const under = new Set<string>([parentId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of threads) {
      if (!t.parentThreadId || !under.has(t.parentThreadId) || under.has(t.threadId)) continue;
      if (t.relationshipToParent === "fork" || isTaken(t.threadId)) continue;
      under.add(t.threadId);
      grew = true;
    }
  }
  if (under.size <= 1) return null;
  let latest = 0;
  for (const t of threads) {
    if (t.threadId === parentId || !under.has(t.threadId) || t.relationshipToParent === "fork") continue;
    const ts = threadActivityAt(t, now);
    const obs = progress?.[t.threadId]?.at ?? 0;
    const obsClamped = Number.isFinite(obs) && obs > 0 ? (now !== undefined ? Math.min(obs, now) : obs) : 0;
    const best = Math.max(ts, obsClamped);
    if (best > latest) latest = best;
  }
  return latest > 0 ? latest : null;
}

export function dueDay(dueAt: string | undefined, today: string): string | null {
  if (!dueAt) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(dueAt.trim());
  return iso ? iso[1] : firstDateIn(dueAt, today)?.ymd ?? null;
}

/**
 * What would be raised about this session if it had work of its own, or null. T3's list of sessions gives neither a
 * branch nor a folder (seen on the real T3; only reading the session does), so a listed session without both may still
 * have a branch. Every other rule of `notice` is held here first, so nothing is read for a session it would leave out.
 */
export function unreadSignal(t: T3Thread, w: Omit<World, "threads" | "loops">): Signal | null {
  const status = t.status.toLowerCase();
  if (t.branch || t.worktreePath || !t.projectId || !(DONE.has(status) || FAILED.has(status))) return null;
  // The folder only stands in for the answer: the signal is asked for its key and its words, and never raised.
  const [s] = notice({ ...w, threads: [{ ...t, worktreePath: "unread" }], loops: [] });
  return s ?? null;
}

/**
 * The listed session with the branch and folder that reading it gave. A finished one without a pull request that has no
 * branch, or worked on the default branch, has no diff to check and stays as listed, so nothing is raised or held for
 * it. T3 names a folder for such a session too, so the folder alone says nothing.
 */
export function withRead(t: T3Thread, read: Pick<T3Thread, "branch" | "worktreePath">, defaultBranch: string | null): T3Thread {
  if (DONE.has(t.status.toLowerCase()) && !t.pullRequests?.length && (!read.branch || read.branch === defaultBranch)) return t;
  return { ...t, branch: read.branch, worktreePath: read.worktreePath };
}

export function notice(w: World): Signal[] {
  const out: Signal[] = [];
  const today = dayInZone(w.now, w.tz);
  const allForSubagents = w.subagents?.length ? [...w.threads, ...w.subagents] : w.threads;
  for (const t of w.threads) {
    // A session on another computer is left alone: nothing is noticed about it, so nothing is started or offered for it.
    if (isTaken(t.threadId) || (t.projectId && isTaken(t.projectId))) continue;
    if (w.own.has(t.threadId) || w.skip.has(t.threadId) || t.parentThreadId || isInternalThreadTitle(t.title) || t.title.startsWith(JOB_TITLE_PREFIX)) continue;
    const status = t.status.toLowerCase(), run = t.latestRunId ?? "", changed = Date.parse(t.updatedAt ?? "");
    const waiting = w.waiting.has(t.threadId) || Boolean(t.hasPendingRequest || t.asksZeus);
    // The title is kept on disk and shown on a card. Anything in it that looks like a login or a token is hidden first.
    const subject: Subject = {
      type: "session", id: t.threadId, threadId: t.threadId, title: redact(t.title), runId: run || undefined,
      ...(t.projectId ? { projectId: t.projectId } : {}), ...(t.projectTitle ? { projectTitle: redact(t.projectTitle) } : {}),
      ...(!t.branch ? {} : safeRef(t.branch) ? { branch: t.branch } : { branchUnsafe: true }), ...(t.worktreePath ? { worktreePath: t.worktreePath } : {}), ...(t.link ? { link: t.link } : {}),
    };
    const text = [t.title, t.projectTitle, t.branch].filter(Boolean).join(" ");
    const fresh = Number.isFinite(changed) && changed >= w.since && w.now - changed <= FRESH_MS;
    const settled = fresh && w.now - changed >= SETTLE_MS;

    if (RUNNING.has(status)) {
      const p = w.progress[t.threadId];
      if (p && !waiting) {
        const subAt = latestSubagentActivity(t.threadId, allForSubagents, w.subagentProgress, w.now);
        const lastAt = Math.max(p.at, subAt ?? 0);
        if (w.now - lastAt >= w.stalledMin * 60_000) {
          out.push({ key: `stalled:${t.threadId}:${run || "run"}`, kind: "stalled", subject, firsthand: true, text,
            noticed: `${quote(t.title)} is still running but has added nothing for ${mins(w.now - lastAt)}.` });
        }
      }
      continue;
    }
    if (!settled || waiting || !run) continue;

    const red = (t.pullRequests ?? []).find((pr) => pr.number && RED.has((pr.checksState ?? "").toLowerCase()) && !/merged|closed/i.test(pr.state ?? ""));
    if (red) {
      out.push({ key: `diagnose:pr:${t.threadId}#${red.number}:${run}`, kind: "diagnose", subject: { ...subject, pr: red.number }, firsthand: true, text,
        noticed: `The checks on pull request #${red.number} of ${quote(t.title)} are failing.` });
    } else if (FAILED.has(status) && t.projectId) {
      out.push({ key: `diagnose:session:${t.threadId}:${run}`, kind: "diagnose", subject, firsthand: true, text,
        noticed: `${quote(t.title)} stopped with an error ${mins(w.now - changed)} ago.` });
    } else if (DONE.has(status) && t.projectId && (t.branch || t.worktreePath || t.pullRequests?.length)) {
      out.push({ key: `review:${t.threadId}:${run}`, kind: "review", subject, firsthand: true, text,
        noticed: `${quote(t.title)} finished ${mins(w.now - changed)} ago${!t.branch ? "" : safeRef(t.branch) ? ` on branch ${t.branch}` : " on a branch whose name I do not repeat"}. Nobody has checked its work yet.` });
    }
  }

  for (const l of w.loops) {
    if (l.status !== "open" || l.threadId || l.owner === "t3_session") continue;
    // A dentist's appointment or a renewal is a reminder, not work that a draft helps with.
    const sort = classify(l.title);
    if (sort === "appointment" || sort === "renewal" || sort === "timesheet") continue;
    const subject: Subject = { type: "task", id: l.id, loopId: l.id, title: redact(l.title), ...(l.projectId ? { projectId: l.projectId } : {}) };
    const text = [l.title, l.notes].filter(Boolean).join(" ");
    const firsthand = l.source === "manual";
    const due = dueDay(l.dueAt, today), days = due ? daysBetween(today, due) : null;
    const age = w.now - Date.parse(l.createdAt);
    if (due && days !== null && days <= 1 && days >= -OVERDUE_DAYS) {
      const when = days < 0 ? `was due ${-days} day${days === -1 ? "" : "s"} ago` : days === 0 ? "is due today" : "is due tomorrow";
      out.push({ key: `prepare:task:${l.id}:${due}`, kind: "prepare", subject: { ...subject, due }, firsthand, text,
        noticed: `${quote(l.title)} ${when} and nothing has been started.` });
    } else if (l.owner === "zeus" && age >= PROMISE_MS && age <= PROMISE_MAX_MS) {
      out.push({ key: `prepare:task:${l.id}:promised`, kind: "prepare", subject, firsthand, text,
        noticed: `I said I would do ${quote(l.title)} ${mins(age)} ago and have not started.` });
    }
  }
  return out.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
}

// ---------- parked topics ----------

const PARK = /\b(?:parked|on hold|set aside|shelved|do(?:n't| not) (?:work on|touch|start|research)|not (?:now|yet)|leave (?:it|this) (?:alone|be)|hands off)\b/i;
const STOP = new Set(("the and for with unless until about this that from into have has had been was were are not now yet user users asks ask asked work works working zeus " +
  "session sessions task tasks thing things they them their then than when what which will would should could does did done doing bring brings brought " +
  "back again please just only also still some any all its it's you your yours our ours his her out off over under more most very").split(" "));
export const significant = (s: string): string[] => [...new Set((s.toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) ?? []).filter((w) => !STOP.has(w)))];

/** Sentences in saved notes that set a topic aside. */
export function parkedNotes(memories: DuetMemoryItem[]): string[] {
  return memories.filter((m) => !m.endedAt).flatMap((m) => m.content.split(/(?<=[.!?])\s+|\n+/)).map((s) => s.trim()).filter((s) => PARK.test(s)).slice(0, 40);
}

/** The reason this subject is parked, in words, or null. Erring on the quiet side is fine: it is listed, with the reason. */
export function parkedBy(text: string, parked: string[], notes: string[]): string | null {
  if (PARK.test(text)) return "it says so itself";
  const have = new Set(significant(text));
  for (const p of parked) {
    const w = significant(p);
    if (w.length && w.every((x) => have.has(x))) return `you parked "${p.trim().slice(0, 60)}"`;
  }
  for (const n of notes) {
    const w = significant(n.replace(PARK, " "));
    const shared = w.filter((x) => have.has(x));
    if (w.length && shared.length >= Math.min(2, w.length)) return `your note says: "${n.slice(0, 90)}"`;
  }
  return null;
}

// ---------- learning ----------

export function learn(l: Learned, what: "yes" | "no", now: number): Learned {
  if (what === "yes") return { ...l, yes: l.yes + 1, run: Math.max(l.run, 0) + 1 };
  const run = Math.min(l.run, 0) - 1;
  return { ...l, no: l.no + 1, run, mutedUntil: run <= -4 ? new Date(now + MUTE_MS).toISOString() : l.mutedUntil };
}

/** How a kind stands right now: suggested, or left alone for a while. What is learned never makes anything start. */
export function standing(l: Learned, now: number): "ask" | "muted" {
  return l.mutedUntil && Date.parse(l.mutedUntil) > now ? "muted" : "ask";
}

// ---------- deciding ----------

export interface Ctx {
  now: number;
  tz: string;
  settings: ProactiveSettings;
  connected: boolean;
  items: ItemFacts[];
  parked: string[];
  parkedNotes: string[];
  learned: Partial<Record<Kind, Learned>>;
  /** Highest percent used of the limits that apply to the job's account, or null when they cannot be read. */
  usage: number | null;
  /** The project's default branch as Zeus itself read it from the project's folder, or null. */
  defaultBranch?: (projectId: string) => string | null;
}

/** There is no level that starts anything. */
export type Level = "suggest" | "ask" | "hold" | "none";
export interface Verdict {
  level: Level;
  code: "off" | "paused" | "repeat" | "busy" | "cooling" | "crowded" | "parked" | "muted" | "unsafe" | "stalled" | "secondhand" | "usage" | "ok";
  /** In words, for the user. Empty when there is nothing to explain. */
  why: string;
}

const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
export function inQuietHours(now: number, tz: string, from: string, to: string): boolean {
  const at = minutesInZone(now, tz), a = minutesOf(from), b = minutesOf(to);
  return a === b ? false : a < b ? at >= a && at < b : at >= a || at < b;
}
/** The review and the diagnosis of one session are the same look at it. */
const family = (k: Kind) => (k === "diagnose" ? "review" : k);

/** Jobs started today. One whose start lies ahead of the clock counts too, so setting the clock back wins nothing. */
export function startedToday(items: ItemFacts[], now: number, tz: string): number {
  const today = dayInZone(now, tz);
  return items.filter((i) => { const at = Date.parse(i.startedAt ?? ""); return Number.isFinite(at) && (at > now || dayInZone(at, tz) === today); }).length;
}
export const runningNow = (items: ItemFacts[]) => items.filter((i) => i.status === "running" || i.status === "starting" || i.status === "stopping").length;

/**
 * Why a review or a diagnosis of this session cannot be offered, in words for its card, or null. A job reads the work
 * as a diff between the project's default branch and the session's own branch, and both names go into its instructions
 * and into the commands it is told to run. Without a branch of its own there is nothing to read; with a name that is
 * more than letters, digits and `/ _ . -`, nothing is passed on.
 */
export function branchProblem(subject: Pick<Subject, "type" | "projectId" | "branch" | "branchUnsafe">, defaultBranch: string | null): string | null {
  if (subject.type !== "session" || !subject.projectId) return null;
  if (subject.branchUnsafe || (subject.branch && !safeRef(subject.branch))) return "Its branch has a name with characters I do not pass on to a job, so I do not offer this.";
  if (!defaultBranch || !safeRef(defaultBranch)) return "I could not tell which branch is this project's default, so I have no clean copy to give a job.";
  if (!subject.branch) return "It has no branch of its own, so there is no diff for a job to read. I do not offer this.";
  if (subject.branch === defaultBranch) return `It worked on the default branch (${defaultBranch}) itself, so there is no diff against it for a job to read. I do not offer this.`;
  return null;
}

export function decide(s: Signal, c: Ctx): Verdict {
  const v = (level: Level, code: Verdict["code"], why = ""): Verdict => ({ level, code, why });
  const set = c.settings;
  if (set.mode === "off") return v("none", "off");
  if (set.paused) return v("none", "paused");
  if (c.items.some((i) => i.key === s.key)) return v("none", "repeat");
  const same = c.items.filter((i) => i.subject.id === s.subject.id && family(i.kind) === family(s.kind));
  if (same.some((i) => OPEN.has(i.status))) return v("none", "busy");
  if (same.some((i) => !i.outdatedAt && c.now - Date.parse(i.createdAt) < COOL_MS)) return v("none", "cooling");

  const parked = parkedBy(s.text, c.parked, c.parkedNotes);
  if (parked) return v("hold", "parked", `Parked: ${parked}.`);
  const learned = c.learned[s.kind] ?? NEW_LEARNED;
  if (standing(learned, c.now) === "muted") return v("hold", "muted", `You turned down my last ${KIND_WORDS[s.kind].plural}, so I am leaving these alone for now.`);
  if (s.kind === "review" || s.kind === "diagnose") {
    const unsafe = branchProblem(s.subject, s.subject.projectId ? c.defaultBranch?.(s.subject.projectId) ?? null : null);
    if (unsafe) return v("hold", "unsafe", unsafe);
  }
  if (c.items.filter((i) => i.status === "suggested" || i.status === "asking").length >= MAX_OPEN) return v("none", "crowded");

  // Stopping a session is never Zeus's to decide, so this one is always a question.
  if (s.kind === "stalled") return v("ask", "stalled");
  if (!s.firsthand) return v("suggest", "secondhand", "This task was written down or changed in a conversation, not by you.");
  if (c.usage !== null && c.usage >= set.usageLimit) return v("suggest", "usage", `Usage is at ${Math.round(c.usage)}%, above the ${set.usageLimit}% you set. Starting this spends more of it.`);
  return v("suggest", "ok");
}

/** A manual start still requires Suggest mode, an unpaused engine and T3 access. */
export function userStartProblem(c: Pick<Ctx, "connected" | "settings">): string | null {
  if (c.settings.mode === "off") return "I am switched off, so I start nothing. Switch me to Suggest first.";
  if (c.settings.paused) return "I am paused, so I start nothing. Resume me first.";
  if (!c.connected) return "T3 is not reachable right now.";
  return null;
}
