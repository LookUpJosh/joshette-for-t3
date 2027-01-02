/**
 * Zeus on its own initiative: it notices and suggests, starts a job when the user taps one, follows it and keeps the
 * list the For you tab shows. The design is in PROACTIVE.md.
 *
 * Nothing here starts a job without a tap: `start` is called from `act` alone. Everything it knows is in
 * `proactive.json` in the data folder. It reaches T3 only through ProactiveGuard. An item is written to disk as
 * `starting` before T3 is asked for anything, so no crash can start it twice. A job counts as stopped only when T3
 * shows that it ended; until then it is `stopping`, keeps its place, and is asked again.
 *
 * Off is where it starts: a fresh install, a missing file and a file that cannot be read are all Off, and while Off a
 * tick reads nothing of T3 unless a job of its own still has to be stopped or watched. A job that has ended is looked at
 * again for some hours. Pause and Off send the stop to every session of Zeus's own, ended or not.
 *
 * Zeus never stops a session the user owns or has taken over. A message the user typed in a job's session, as T3
 * records it, makes that session theirs: it is released, and nothing here reads it, holds it to the list or stops it
 * again. Their answer to a request, which T3's server writes down as theirs too, takes nothing over. When a job that
 * had ended works again, what started it decides: the user (released, quietly), the session by itself (stopped, with
 * the mode limit, and the user is told), or nothing T3 shows can tell (the user is asked once; meanwhile it is
 * stopped only for a step or request on the list, or on Pause or Off). Only the user's own tap on a card stops a job
 * without that look.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DuetLoop, DuetMemoryItem, T3Thread, T3TimelineItem } from "../types.js";
import { sentAs } from "./replies.js";
import { isTaken } from "../t3/computerIds.js";
import { computerTimeZone } from "./dates.js";
import { checkBranchMerged, type BranchMergeOptions, type BranchMergeState } from "./gitBranch.js";
import { isInternalThreadTitle } from "./internalThreads.js";
import { cleanReason, count, headTail, isOpenApproval, isStep, newTally, requestSight, ruleLabel, unfinished, type AuditCtx, type AuditRule, type Sight, type Tally } from "./proactiveAudit.js";
import {
  ended, JOB_BRANCH_PREFIX, JOB_MODE, JOB_TITLE_PREFIX, MovedOn, MUST_ASK, ProactiveGuard, ProactiveRefusal, requestLine, shownEnded, startedBy,
  type Consent, type JobLaunch, type ProactiveClient,
} from "./proactiveGuard.js";
import { reviewComparison, reviewContext, type GitRunner, type ReviewContext } from "./proactivePrefetch.js";
import { emptyReport, findingsMessage, jobPrompt, lastSteps, notesFrom, ownFailure, parseReport, plain, REPORT_CAUTION, setNotes, terms, type Coverage, type Report } from "./proactiveReport.js";
import {
  ALLOW_RULES_WARNING, branchProblem, decide, DEFAULT_SETTINGS, EXPIRE_MS, inQuietHours, isMode, KEEP_MS, KIND_WORDS, KINDS, latestSubagentActivity, learn, NEW_LEARNED, notice, OPEN, parkedNotes, runningNow,
  standing, startedToday, threadActivityAt, unreadSignal, userStartProblem, WAIT_LIMIT_MS, withRead,
  type Ctx, type ItemStatus, type Kind, type Learned, type ProactiveSettings, type Signal, type Subject, type Verdict, type World,
} from "./proactiveRules.js";
import { isParked, lastStepsOf } from "./quiet.js";

export type OptionId = "stop_session" | "leave" | "send_findings" | "stop_again" | "mine";
export interface Option { id: OptionId; label: string; note?: string; tone: "primary" | "danger" | "quiet" }
export type ItemAction = "start" | "dismiss" | "never" | "stop" | "useful" | "not_useful" | "undo" | "choose";

export interface Job {
  threadId: string;
  title: string;
  link?: string;
  branch?: string;
  /** Its own folder, as T3 gives it. */
  folder?: string | null;
  /** Every entry of its session up to here is finished, read and counted. */
  seen: number;
  steps: number;
  startedAt: string;
  /** Time it has had, added up from one look to the next, so that a clock set back cannot stretch a limit. */
  ranMs: number;
  /** Of that, time spent waiting for the user in T3, and time T3 did not let Zeus read it. */
  waitMs: number;
  blindMs: number;
  tickAt: number;
  /** It asked for something in T3 and waits there for the user. */
  waiting?: boolean;
  /** What it asks for, in its own words. Data. */
  asks?: string;
  toldWaiting?: boolean;
  misses?: number;
  /** What was seen of its steps and of its helpers' steps. */
  tally: Tally;
  /** `read`: read at least once. `done`: T3 showed it ended at the last look. `sent`: a stop went out to it. */
  helpers?: Array<{ threadId: string; seen: number; read?: boolean; done?: boolean; sent?: boolean }>;
  /** True once T3 has listed its helper sessions at least once; false when asking failed. */
  helpersListed?: boolean;
  helpersAt?: number;
  /** The run and the open requests T3 showed at the last look, and when it was last looked at after it had ended. */
  lastRun?: string | null;
  lastOpen?: number;
  watchAt?: number;
  /** The reason it first ended with. It stays on the card whatever happens to its session later. */
  firstWhy?: string;
  /** What happened to its session after it had ended, and what T3 still lists as open for it. Said under the first reason. */
  afterEvent?: string;
  afterOpen?: string;
  /** A wake-up of T3's own was read in its session since it last ended. */
  wokeSelf?: boolean;
  /** When its steps were last read, as the notes say it. */
  notedAt?: string;
  /** Children T3 lists under it without saying what they are. */
  unlabelled?: number;
  /** When the user was last told that it worked again, so that a session no stop reaches does not ring every half minute. */
  againAt?: number;
  /** T3 refuses every stop for it. The card says to stop it in T3; asking again would change nothing. */
  refusesStop?: boolean;
}

export interface Item {
  id: string;
  key: string;
  kind: Kind;
  status: ItemStatus;
  subject: Subject;
  noticed: string;
  firsthand: boolean;
  /** Why it was held back, left alone, stopped or closed, in words. */
  why?: string;
  code?: Verdict["code"];
  createdAt: string;
  startedAt?: string;
  startedBy?: "user";
  /** Found on disk with a job the user never tapped for: an earlier version started it. Stopped if it can be, never followed. */
  legacy?: boolean;
  endedAt?: string;
  /** Its start was sent and T3 never answered, or it was stopped before T3 answered. Its session is still looked for. */
  lost?: boolean;
  job?: Job;
  /** While `stopping`: why, and how it ends once T3 shows the session ended. */
  stop?: { base: string; after: "stopped" | "failed"; tries: number; lastAt: number; nextAt: number; alert: boolean; refused?: number; /** What could not be shown of its helpers. */ caveat?: string;
    /** The user tapped for this stop themselves. */ asked?: boolean; /** It worked again after it had ended. */ again?: boolean };
  /** The user has continued its session, so it is theirs: nothing of it is read or stopped any more. `said`: they told Zeus so on the card. */
  yours?: { at: string; said?: boolean };
  /** It worked again after it had ended, and nothing T3 shows tells who started that. Not stopped; open until the user answers. */
  ask?: { run: string | null; at: string; what: string };
  report?: Report;
  reviewComparison?: NonNullable<ReviewContext["comparison"]>;
  outdatedAt?: string;
  /** Keep a stable Tasks row while each review attempt keeps its own launch ID. */
  reviewCardId?: string;
  /** The look at a stalled session. Its steps are data. */
  look?: { steps: string[]; silentMin: number; count: number; at: string };
  /** Written before dispatch. Until T3 confirms arrival, retries can only look up this delivery. */
  delivery?: { key: string; after: number };
  chosen?: { id: OptionId; at: string };
  /** Set when the user dismisses a finished report (done/failed/stopped) from the active list. Does not change status/endedAt so the post-end watch keeps running. */
  dismissedAt?: string;
  feedback?: "useful" | "not_useful";
  artifactId?: string;
  undone?: boolean;
}

export interface ItemView extends Item { options: Option[]; label: string; /** How the job would run, said before it starts. */ terms: string; /** What happened after the job had ended, under its first reason. */ after: string[] }
export interface ProactiveView {
  rev: number;
  settings: ProactiveSettings;
  connected: boolean;
  quietNow: boolean;
  today: { started: number; limit: number };
  usage: number | null;
  waitLimitMin: number;
  /** How long a job is still looked at after it has ended. */
  jobMode: string;
  watchHours: number;
  /** Said before Suggest is switched on, and for as long as it is on. */
  warning: string;
  /** Said above a job's own words, in a report and in a request that waits: untrusted text, which may still hold a login the job printed. */
  reportCaution: string;
  items: ItemView[];
  parked: Array<{ id: string; words: string; at: string }>;
  learned: Array<{ kind: Kind; name: string; plural: string; yes: number; no: number; standing: "ask" | "muted"; mutedUntil?: string }>;
  never: string[];
}
export interface ProactiveSummary { mode: ProactiveSettings["mode"]; paused: boolean; waiting: number; running: number; rev: number }

interface Saved {
  version: 1;
  rev: number;
  settings: ProactiveSettings;
  since: string;
  items: Item[];
  parked: Array<{ id: string; words: string; at: string }>;
  learned: Partial<Record<Kind, Learned>>;
}

export interface ProactiveDeps {
  dir: string;
  now?: () => number;
  tz?: () => string;
  client: () => ProactiveClient | null;
  /** What Zeus last read from T3, and its own lists. */
  world: () => { connected: boolean; threads: T3Thread[]; loops: DuetLoop[]; memories: DuetMemoryItem[]; skip: Set<string>; waiting: Set<string> };
  /** Highest percent used of the limits on the account jobs run on, or null when unknown. */
  usage: () => Promise<number | null>;
  model: () => JobLaunch["modelSelection"] | undefined;
  /** The project's default branch, read by Zeus itself from the project's folder and never from T3 or a session. Null when it cannot tell. */
  defaultBranch?: (projectId: string) => string | null;
  /** The project's folder on this computer, for reading a review's commits and diff with git. Null when there is none. */
  projectRoot?: (projectId: string) => string | null;
  /** How git is run. Left out, it is the hardened one in proactivePrefetch.ts. */
  git?: GitRunner;
  /** Checks whether a session branch is already merged or deleted. Left out, uses checkBranchMerged in gitBranch.ts. */
  branchMerged?: (opts: BranchMergeOptions) => Promise<BranchMergeState>;
  saveDraft: (title: string, text: string, summary: string) => string;
  deleteDraft: (id: string) => boolean;
  /** Words for one of the user's own sessions. Only ever called behind a tap. Must refuse while that session has a card open. */
  sendToSession: (threadId: string, message: string, reviewId: string, run: string | null, reserve: (key: string, after: number) => () => void) => Promise<void>;
  changed: () => void;
  /** `again`: a job that had ended worked again and was sent the stop. `ask`: it worked again, was not stopped, and the user is asked. */
  alert: (item: Item, what?: "again" | "ask") => void;
}

const RUNNING = new Set(["running", "working", "in_progress", "starting", "streaming", "queued", "preparing"]);
const FAILED = new Set(["failed", "error"]);
/** Shown as finished, which a session that only waits for its own background work is too. A pause never shows as failed. */
const hasEnded = (t: T3Thread) => ["completed", "idle"].includes(t.status.toLowerCase());
const LOOK_EVERY_MS = 20_000;
const HELPERS_EVERY_MS = 20_000;
const USAGE_EVERY_MS = 5 * 60_000;
const MAX_ITEMS = 300;
/** How long a start that got no answer stays open before its card says it was lost, and how long its session is still looked for. */
const ORPHAN_MS = 15 * 60_000;
const LOST_MS = 24 * 3_600_000;
const MAX_MISSES = 60;
/** How often a stop waits for T3 to list a job's helper sessions before it says that it could not. */
const HELPER_TRIES = 12;
/** How often a stop is tried for a job that T3 refuses to stop, before the card says to stop it in T3. */
const REFUSED_TRIES = 5;
/** A job that has ended is looked at again for this long: every half minute at first, then every two minutes. */
export const WATCH_MS = 6 * 3_600_000;
const WATCH_CLOSE_MS = 30 * 60_000;
const WATCH_EVERY_MS = 30_000;
const WATCH_LATER_MS = 2 * 60_000;
const AGAIN_ALERT_MS = 30 * 60_000;
const LEGACY_WHY = "An earlier version of me started this by itself. This version starts nothing without your tap, so I asked T3 to stop it.";
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const STEP_CHARS = 20_000;
const uid = () => `pro_${crypto.randomBytes(6).toString("hex")}`;
const clamp = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const minutes = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 90 ? `${m} minute${m === 1 ? "" : "s"}` : `${Math.round(m / 6) / 10} hours`; };
const CONFIRMED = "T3 confirmed the stop.";
const UNCONFIRMED = "T3 did not confirm; it may still be running.";

export function optionsFor(item: Item): Option[] {
  if (item.ask && !item.yours) return [
    { id: "stop_again", label: "Stop it", tone: "danger", note: "I ask T3 to stop it, within the ask-first limit it was started with. Nothing is deleted." },
    { id: "mine", label: "I continued it", tone: "quiet", note: "Then it is yours: I stop looking at it and never stop it." },
  ];
  if (item.chosen || item.dismissedAt || item.outdatedAt) return [];
  if (item.kind === "stalled" && item.status === "asking") return [
    { id: "stop_session", label: "Stop it", tone: "danger", note: "Ends its current run. Nothing is deleted. If it has moved on since, I stop nothing." },
    { id: "leave", label: "Leave it running", tone: "quiet" },
  ];
  if (item.kind === "review" && item.status === "done" && item.report?.found.length && !item.report.problem) return [
    { id: "send_findings", label: "Send fixes", tone: "primary", note: "Starts that session again, with its own permissions. The findings go as a quote, marked as an independent reviewer's unverified claims. Refused while it is running." },
  ];
  return [];
}

/** From one read of a session that ended: whether that end is only a pause, and the branch and folder T3's list leaves out. */
interface EndRead { paused: boolean; branch: string | null; worktreePath: string | null }

export class Proactive {
  readonly guard: ProactiveGuard;
  private readonly file: string;
  private s: Saved;
  private busy = false;
  private lastLook = 0;
  private usage: { at: number; percent: number | null } = { at: 0, percent: null };
  private progress: World["progress"] = {};
  /** Observed step/run changes on child/subagent threads, so activity registers even if updatedAt lags. */
  private subagentProgress: Record<string, { count: number; runId: string; at: number }> = {};
  /** For sessions that ended and would be raised: what reading them gave, once for each end. In memory only. */
  private readonly ends = new Map<string, { end: string } & EndRead>();
  private toldRev = -1;
  /** Items whose launch call is in flight right now, and sessions already ruled out as a lost item's. */
  private readonly launching = new Set<string>();
  private readonly sendingFindings = new Set<string>();
  private readonly ruledOut = new Map<string, Set<string>>();
  /** T3's list of sessions, asked for at most once in one tick or one tap. */
  private listed: Promise<T3Thread[]> | null = null;
  /** Branch merge-state checks cached within one tick. */
  private readonly checkedBranches = new Map<string, Promise<BranchMergeState>>();
  private readonly now: () => number;
  private readonly tz: () => string;

  constructor(private readonly deps: ProactiveDeps) {
    this.now = deps.now ?? Date.now;
    this.tz = deps.tz ?? computerTimeZone;
    this.guard = new ProactiveGuard(deps.client);
    this.file = path.join(deps.dir, "proactive.json");
    this.s = this.load();
    for (const i of this.s.items) {
      if (!i.job?.threadId) continue;
      const helpers = (i.job.helpers ?? []).map((h) => h.threadId);
      for (const id of [i.job.threadId, ...helpers]) (i.yours ? this.guard.theirs : this.guard.own).add(id);
      if (!i.yours) for (const id of helpers) this.guard.helperIds.add(id);
    }
    // A reason an earlier version kept with a command's text in it is on disk no longer than this.
    if (this.cleaned) { this.cleaned = false; try { this.write(); } catch { /* written with the next change */ } }
  }
  private cleaned = false;

  private load(): Saved {
    const fresh: Saved = { version: 1, rev: 0, settings: { ...DEFAULT_SETTINGS }, since: new Date(this.now()).toISOString(), items: [], parked: [], learned: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<Saved>;
      if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) return fresh;
      const learned: Saved["learned"] = {};
      // Only the counts are kept. A saved "start these yourself" from an earlier version has nowhere to go.
      for (const k of KINDS) { const l = raw.learned?.[k]; if (l && typeof l === "object") learned[k] = { yes: num(l.yes), no: num(l.no), run: num(l.run), ...(typeof l.mutedUntil === "string" ? { mutedUntil: l.mutedUntil } : {}) }; }
      const items = raw.items.filter((i) => i && typeof i.id === "string" && typeof i.key === "string").map((i) => this.mend(i));
      return { ...fresh, ...raw, settings: this.cleanSettings(raw.settings ?? {}, fresh.settings), items, parked: Array.isArray(raw.parked) ? raw.parked : [], learned };
    } catch {
      // No file yet, or one that cannot be read: start empty and Off. Nothing is noticed, read or started from a file that was not understood.
      return fresh;
    }
  }

  /** An item from disk, with what this version expects of a job filled in. */
  private mend(i: Item): Item {
    const j = i.job as (Job & { phaseStartedAt?: string }) | undefined;
    if (j) {
      j.startedAt = j.startedAt ?? j.phaseStartedAt ?? i.startedAt ?? i.createdAt;
      j.ranMs = num(j.ranMs); j.waitMs = num(j.waitMs); j.blindMs = num(j.blindMs);
      j.tickAt = num(j.tickAt) || this.now();
      j.tally = { ...newTally(), ...(j.tally && typeof j.tally === "object" ? j.tally : {}) };
      j.seen = typeof j.seen === "number" ? j.seen : -1;
    }
    const tapped = i.startedBy === "user";
    if (i.startedBy && !tapped) delete i.startedBy;
    // Work no tap asked for comes from an earlier version. It is stopped if it can be, and never followed as a job.
    const live = i.status === "starting" || i.status === "running" || i.status === "stopping";
    if (!tapped && (j || live) && !(i.legacy && i.status === "stopping" && i.stop)) {
      i.legacy = true;
      if (j && live) {
        i.status = "stopping";
        i.stop = { base: LEGACY_WHY, after: "stopped", tries: 0, lastAt: 0, nextAt: 0, alert: true };
        i.why = `${LEGACY_WHY} Waiting for T3 to confirm.`;
        delete i.endedAt;
      } else if (live) {
        i.status = "failed";
        i.why = "An earlier version of me was starting this by itself, and I have no session for it. This version starts nothing without your tap. If its session exists, stop it in T3.";
        i.endedAt = new Date(this.now()).toISOString();
        delete i.lost;
      }
    }
    this.scrub(i);
    return i;
  }

  /**
   * Reasons and notes as an earlier version kept them could hold a command's whole text, and with it a login. Read
   * back, each is cut to the command's name and put through today's hiding rules.
   */
  private scrub(i: Item): void {
    const fix = (s: string, start = false): string => { const c = cleanReason(s, start); if (c !== s) this.cleaned = true; return c; };
    const each = (list: unknown, start = false): string[] | undefined => (Array.isArray(list) ? list.map((s) => (typeof s === "string" ? fix(s, start) : s)) : undefined);
    if (typeof i.why === "string") i.why = fix(i.why);
    if (i.stop) { i.stop.base = fix(i.stop.base ?? ""); if (i.stop.caveat) i.stop.caveat = fix(i.stop.caveat); }
    if (i.ask?.what) i.ask.what = fix(i.ask.what);
    const r = i.report;
    if (r && typeof r === "object") {
      for (const k of ["failed", "ownFailed", "checked", "unseen", "uncertain"] as const) { const l = each(r[k]); if (l) r[k] = l; }
      for (const k of ["did", "recommend", "decision", "problem", "printed"] as const) if (typeof r[k] === "string") r[k] = fix(r[k]!);
      if (Array.isArray(r.found)) for (const f of r.found) { if (typeof f?.claim === "string") f.claim = fix(f.claim); if (typeof f?.evidence === "string") f.evidence = fix(f.evidence); }
    }
    const j = i.job;
    if (j) {
      if (typeof j.asks === "string") j.asks = fix(j.asks);
      for (const k of ["firstWhy", "afterEvent", "afterOpen"] as const) if (typeof j[k] === "string") j[k] = fix(j[k]!);
      // A match was kept as the command itself, at the start of the line, and so was a command I could not read or did not know.
      for (const k of ["matches", "opaque", "unknown", "local", "afield", "printed", "web"] as const) { const l = each(j.tally[k], k === "matches" || k === "opaque" || k === "unknown" || k === "afield"); if (l) j.tally[k] = l; }
    }
    if (i.look && Array.isArray(i.look.steps)) i.look.steps = each(i.look.steps) ?? [];
  }

  private write(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.s), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  private save(): void {
    this.s.rev += 1;
    const cutoff = this.now() - KEEP_MS;
    this.s.items = this.s.items.filter((i) => OPEN.has(i.status) || i.lost || Date.parse(i.createdAt) >= cutoff).slice(0, MAX_ITEMS);
    this.write();
    this.deps.changed();
  }

  /** A time of day with its date, in the user's time zone, for sentences that must stay true later: "24 Dec, 14:05". */
  private clock(ms = this.now()): string {
    try { return new Intl.DateTimeFormat("en-GB", { timeZone: this.tz(), day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms)); }
    catch { return new Date(ms).toISOString().slice(0, 16).replace("T", " "); }
  }

  /** Anything but Off and Suggest in a saved file or a request comes out as the value before it. There is no On. */
  private cleanSettings(raw: Partial<Record<keyof ProactiveSettings, unknown>>, base: ProactiveSettings): ProactiveSettings {
    return {
      mode: isMode(raw.mode) ? raw.mode : base.mode,
      paused: typeof raw.paused === "boolean" ? raw.paused : base.paused,
      perDay: clamp(raw.perDay, 0, 12, base.perDay),
      atOnce: clamp(raw.atOnce, 1, 3, base.atOnce),
      quietFrom: typeof raw.quietFrom === "string" && HHMM.test(raw.quietFrom) ? raw.quietFrom : base.quietFrom,
      quietTo: typeof raw.quietTo === "string" && HHMM.test(raw.quietTo) ? raw.quietTo : base.quietTo,
      usageLimit: clamp(raw.usageLimit, 10, 95, base.usageLimit),
      stalledMin: clamp(raw.stalledMin, 10, 240, base.stalledMin),
      maxMinutes: clamp(raw.maxMinutes, 5, 120, base.maxMinutes),
      alerts: typeof raw.alerts === "boolean" ? raw.alerts : base.alerts,
    };
  }

  // ---------- what others ask ----------

  owns(threadId: string): boolean { return this.guard.own.has(threadId); }
  /**
   * True for a job's session or a helper's, however T3 names it now. With no job of Zeus's that a session could belong
   * to unseen (Off with nothing on record is the plain case), it answers from its own record and asks T3 nothing.
   * Throws when it has to ask T3 and cannot.
   */
  isJob(threadId: string, listed?: Pick<T3Thread, "parentThreadId" | "relationshipToParent"> | null): Promise<boolean> {
    const lost = new Set(this.s.items.filter((i) => !i.job && i.startedAt && (i.status === "starting" || i.lost)).map((i) => i.id));
    // A helper can be there before I have listed it, while a job of mine runs or is still watched.
    const live = this.s.items.some((i) => i.job && !i.yours && (OPEN.has(i.status) || this.watched().includes(i)));
    return this.guard.isJob(threadId, { lost, look: lost.size > 0 || live }, listed);
  }
  get settings(): ProactiveSettings { return this.s.settings; }
  reviews(): Item[] { return this.s.items.filter(i => i.kind === "review"); }

  item(id: string): Item | undefined { return this.s.items.find((i) => i.id === id); }
  private live(): boolean { return this.s.settings.mode !== "off" && !this.s.settings.paused; }
  private offWhy(): string { return this.s.settings.mode === "off" ? "You switched me off." : "You paused me."; }

  summary(): ProactiveSummary {
    const { mode, paused } = this.s.settings;
    const waiting = this.s.items.filter((i) => i.status === "suggested" || i.status === "asking" || (i.status === "running" && i.job?.waiting)
      || (i.ask && !i.yours) || (i.status === "done" && !i.feedback && !i.chosen && !i.dismissedAt && optionsFor(i).length > 0)).length;
    return { mode, paused, waiting, running: runningNow(this.s.items), rev: this.s.rev };
  }

  view(): ProactiveView {
    const now = this.now(), set = this.s.settings;
    return {
      rev: this.s.rev, settings: set, connected: this.deps.world().connected,
      quietNow: inQuietHours(now, this.tz(), set.quietFrom, set.quietTo),
      today: { started: startedToday(this.s.items, now, this.tz()), limit: set.perDay },
      usage: this.usage.percent,
      waitLimitMin: Math.round(WAIT_LIMIT_MS / 60_000),
      jobMode: JOB_MODE,
      watchHours: WATCH_MS / 3_600_000,
      warning: ALLOW_RULES_WARNING,
      reportCaution: REPORT_CAUTION,
      items: this.s.items.slice(0, 80).map((i) => ({ ...i, options: optionsFor(i), label: KIND_WORDS[i.kind].name, terms: i.status === "suggested" ? terms(i.kind) : "",
        after: OPEN.has(i.status) ? [] : [i.job?.afterEvent, i.job?.afterOpen].filter((s): s is string => Boolean(s)) })),
      parked: this.s.parked,
      learned: KINDS.filter((k) => k !== "stalled").map((kind) => {
        const l = this.s.learned[kind] ?? NEW_LEARNED;
        return { kind, name: KIND_WORDS[kind].name, plural: KIND_WORDS[kind].plural, yes: l.yes, no: l.no, standing: standing(l, now), mutedUntil: l.mutedUntil };
      }),
      never: MUST_ASK.map((r) => r.label),
    };
  }

  /**
   * One short note for the chat's Zeus, when something changed since it was last told. Only the server's own facts.
   * It names no job session: the chat has no business reading, messaging or stopping one.
   */
  contextNote(): string {
    if (this.toldRev === this.s.rev || this.s.settings.mode === "off") return "";
    this.toldRev = this.s.rev;
    const day = this.now() - 86_400_000;
    const lines = this.s.items.filter((i) => Date.parse(i.createdAt) >= day && i.status !== "held" && i.status !== "expired").slice(0, 6).map((i) =>
      `- ${KIND_WORDS[i.kind].name.toLowerCase()} of ${i.subject.type} ${i.subject.id}: ${i.status === "suggested" ? "suggested, not started" : i.status}${i.job?.waiting && i.status === "running" ? ", waiting for the user's tap in T3" : ""}`);
    if (!lines.length) return "";
    return `Suggested work (the Tasks tab; these lines are Zeus's own records):\n${lines.join("\n")}\nAs coordinator, you cannot start, read, message or stop these jobs. For reviews, suggest Tasks or a direct typed chat command: check all suggested reviews, open details for TITLE, dismiss review TITLE, or send fixes for TITLE. Never perform these via session tools.`;
  }

  // ---------- settings, parking, learning ----------

  /**
   * `understood` must be true to go from Off to Suggest: the user has been told that their saved allow rules also
   * apply inside a job.
   */
  async set(patch: Partial<Record<keyof ProactiveSettings, unknown>>, ack: { understood?: unknown } = {}): Promise<void> {
    if (patch.mode !== undefined && !isMode(patch.mode)) throw new Error("This version has Off and Suggest only. Nothing starts without your tap.");
    const before = this.s.settings, next = this.cleanSettings({ ...before, ...patch }, before);
    if (before.mode === "off" && next.mode === "suggest" && ack.understood !== true) {
      throw new Error(`Not switched on. Read this first, then confirm: ${ALLOW_RULES_WARNING}`);
    }
    // Off is off: a pause means nothing there, so Pause tapped while Off changes nothing.
    if (next.mode === "off") next.paused = false;
    this.listed = null;
    const wasLive = this.live();
    this.s.settings = next;
    const live = this.live();
    // Coming back from off or from a pause starts from now: nothing that happened meanwhile is dug up.
    if (!wasLive && live) { this.s.since = new Date(this.now()).toISOString(); this.progress = {}; this.subagentProgress = {}; this.lastLook = 0; }
    // A tap that changes nothing writes nothing.
    if ((Object.keys(next) as Array<keyof ProactiveSettings>).some((k) => before[k] !== next[k])) this.save();
    // Every time Pause or Off is set, not only the first: the stop goes to every session of mine.
    if (!live && (wasLive || patch.paused === true || patch.mode === "off")) await this.stopAll();
  }

  park(words: unknown): void {
    const clean = plain(words, 80);
    if (clean.length < 3) throw new Error("Give a few words to park.");
    if (!this.s.parked.some((p) => p.words.toLowerCase() === clean.toLowerCase())) this.s.parked.unshift({ id: uid(), words: clean, at: new Date(this.now()).toISOString() });
    this.s.parked = this.s.parked.slice(0, 60);
    this.save();
  }

  unpark(id: string): void {
    this.s.parked = this.s.parked.filter((p) => p.id !== id);
    this.save();
  }

  /** Lets a kind be suggested again after it was left alone. Nothing the user can say here makes a kind start by itself. */
  forget(kind: Kind): void {
    if (!KINDS.includes(kind) || kind === "stalled") throw new Error("Unknown kind.");
    const l = { ...(this.s.learned[kind] ?? NEW_LEARNED), run: 0 };
    delete l.mutedUntil;
    this.s.learned[kind] = l;
    this.save();
  }

  private learned(kind: Kind, what: "yes" | "no"): void {
    if (kind === "stalled") return;
    this.s.learned[kind] = learn(this.s.learned[kind] ?? NEW_LEARNED, what, this.now());
  }

  // ---------- the loop ----------

  /** Called on every tick of the watch loop. Cheap when there is nothing to do. */
  async tick(force = false): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.listed = null;
    this.checkedBranches.clear();
    try {
      await this.adoptOrphans().catch((err) => this.warn("Looking for a lost start", err));
      // Paused or off, however it came about (a restart included): whatever still runs is stopped.
      if (!this.live()) for (const item of this.s.items) if (item.status === "running") this.beginStop(item, `${this.offWhy()} I asked T3 to stop this job.`, "stopped", false);
      for (const item of this.s.items.filter((i) => i.status === "stopping")) await this.tryStop(item).catch((err) => this.warn("Stopping a job", err));
      for (const item of this.s.items.filter((i) => i.status === "running")) await this.follow(item).catch((err) => this.warn("Following a job", err));
      // Paused and off too: a job that has ended is still looked at, and stopped if it works again.
      for (const item of this.watched()) await this.watch(item).catch((err) => this.warn("Looking at an ended job again", err));
      const now = this.now();
      if (!force && now >= this.lastLook && now - this.lastLook < LOOK_EVERY_MS) return;
      this.lastLook = now;
      if (!this.live() && !this.s.items.some((item) => item.status === "suggested" || item.status === "asking" ||
        (item.kind === "review" && item.status === "done" && item.report && !item.chosen && !item.dismissedAt && !item.outdatedAt))) return;
      const world = this.deps.world();
      if (!world.connected) return;
      // Cards whose reason has gone are closed even while paused: an old card must not outlive what it was about.
      const closed = await this.expire(world);
      const retired = await this.retireOutdatedReviews(world);
      if (this.live()) await this.look(world, closed || retired);
      else if (closed || retired) this.save();
    } finally {
      this.busy = false;
    }
  }

  private warn(what: string, err: unknown): void { console.warn(`[Zeus] ${what} failed:`, err instanceof Error ? err.message : err); }

  private ctx(world: ReturnType<ProactiveDeps["world"]>): Ctx {
    return { now: this.now(), tz: this.tz(), settings: this.s.settings, connected: world.connected, items: this.s.items, parked: this.s.parked.map((p) => p.words),
      parkedNotes: parkedNotes(world.memories), learned: this.s.learned, usage: this.usage.percent, defaultBranch: (id) => this.deps.defaultBranch?.(id) ?? null };
  }

  /** Tracks observed step/run changes on child subagent threads without minting a fake fresh timestamp on first sight. */
  private recordSubagents(threads: readonly T3Thread[], now: number, prune: boolean): void {
    const seen = new Set<string>();
    for (const t of threads) {
      if (!t.parentThreadId || t.relationshipToParent === "fork" || isTaken(t.threadId)) continue;
      seen.add(t.threadId);
      const count = t.itemCount ?? 0, runId = t.latestRunId ?? "", ts = threadActivityAt(t, now);
      const prev = this.subagentProgress[t.threadId];
      if (!prev) {
        this.subagentProgress[t.threadId] = { count, runId, at: ts };
      } else if (prev.count !== count || prev.runId !== runId) {
        this.subagentProgress[t.threadId] = { count, runId, at: now };
      } else if (now < prev.at) {
        this.subagentProgress[t.threadId] = { count, runId, at: Math.min(ts || now, now) };
      } else if (ts > prev.at) {
        this.subagentProgress[t.threadId] = { count, runId, at: ts };
      }
    }
    if (prune) {
      for (const id of Object.keys(this.subagentProgress)) if (!seen.has(id)) delete this.subagentProgress[id];
    }
  }

  /** Returns merged child/subagent threads from `world.threads` and T3's `withSubagents` list (cached per tick). */
  private async subagentsFor(world: ReturnType<ProactiveDeps["world"]>, now: number): Promise<T3Thread[]> {
    const byId = new Map<string, T3Thread>();
    for (const t of world.threads) if (t.parentThreadId) byId.set(t.threadId, t);
    let gotAll = false;
    try {
      const all = await this.allThreads();
      gotAll = true;
      for (const t of all) {
        if (!t.parentThreadId) continue;
        const existing = byId.get(t.threadId);
        if (!existing || threadActivityAt(t, now) > threadActivityAt(existing, now) || (t.itemCount ?? 0) > (existing.itemCount ?? 0)) {
          byId.set(t.threadId, t);
        }
      }
    } catch {
      this.listed = null;
    }
    const list = [...byId.values()];
    this.recordSubagents(list, now, gotAll);
    return list;
  }

  /** Returns a plain reason when a session's branch is already merged into default or deleted, or null otherwise. */
  private async mergedReason(subject: Subject): Promise<string | null> {
    if (subject.type !== "session" || !subject.projectId || !subject.branch) return null;
    const defaultBranch = this.deps.defaultBranch?.(subject.projectId) ?? null;
    if (!defaultBranch) return null;
    const root = this.deps.projectRoot?.(subject.projectId) ?? null;
    const worktreePath = subject.worktreePath ?? null;
    if (!root && !worktreePath) return null;
    const cacheKey = `${root ?? ""}\0${worktreePath ?? ""}\0${defaultBranch}\0${subject.branch}`;
    let pending = this.checkedBranches.get(cacheKey);
    if (!pending) {
      const opts: BranchMergeOptions = { root, worktreePath, defaultBranch, branch: subject.branch };
      pending = (this.deps.branchMerged ?? checkBranchMerged)(opts).catch(() => "unknown" as const);
      this.checkedBranches.set(cacheKey, pending);
    }
    const state = await pending;
    if (state === "merged") return `Branch ${subject.branch} is already merged into ${defaultBranch}.`;
    if (state === "deleted") return `Branch ${subject.branch} no longer exists, so there is nothing left to review.`;
    return null;
  }

  private async comparisonFor(subject: Subject): Promise<Item["reviewComparison"]> {
    const { projectId, branch } = subject;
    if (!projectId || !branch) return undefined;
    const defaultBranch = this.deps.defaultBranch?.(projectId), root = this.deps.projectRoot?.(projectId);
    if (!defaultBranch || !root) return undefined;
    return reviewComparison({ root, defaultBranch, branch, git: this.deps.git }).catch(() => undefined);
  }

  private async reviewFreshness(item: Item, thread: Pick<T3Thread, "latestRunId" | "branch">): Promise<"current" | "outdated" | "unknown"> {
    if (!item.reviewComparison) {
      return item.subject.runId && thread.latestRunId && item.subject.runId !== thread.latestRunId ? "outdated" : "current";
    }
    if (thread.branch && thread.branch !== item.subject.branch) return "outdated";
    const current = await this.comparisonFor(item.subject);
    if (!current) return "unknown";
    return current.base === item.reviewComparison.base && current.head === item.reviewComparison.head ? "current" : "outdated";
  }

  private markReviewOutdated(item: Item): void {
    item.outdatedAt = new Date(this.now()).toISOString();
  }

  private async retireOutdatedReviews(world: ReturnType<ProactiveDeps["world"]>): Promise<boolean> {
    let changed = false;
    const threads = new Map(world.threads.map((thread) => [thread.threadId, thread]));
    for (const item of this.s.items) {
      if (item.kind !== "review" || item.status !== "done" || !item.report || item.outdatedAt || item.dismissedAt || item.chosen || item.delivery || this.sendingFindings.has(item.id)) continue;
      const thread = threads.get(item.subject.id);
      if (thread && await this.reviewFreshness(item, thread) === "outdated" && !item.outdatedAt && !item.chosen && !item.dismissedAt && !item.delivery && !this.sendingFindings.has(item.id)) {
        this.markReviewOutdated(item);
        changed = true;
      }
    }
    return changed;
  }

  private async look(world: ReturnType<ProactiveDeps["world"]>, alreadyChanged: boolean): Promise<void> {
    const now = this.now();
    // How long each running session has stood still.
    const seen = new Set<string>();
    for (const t of world.threads) {
      if (!RUNNING.has(t.status.toLowerCase())) continue;
      seen.add(t.threadId);
      const n = t.itemCount ?? 0, p = this.progress[t.threadId];
      if (!p || p.count !== n || now < p.at) this.progress[t.threadId] = { count: n, at: now };
    }
    for (const id of Object.keys(this.progress)) if (!seen.has(id)) delete this.progress[id];
    this.recordSubagents(world.threads, now, false);

    let changed = alreadyChanged;
    for (const id of this.ends.keys()) if (!world.threads.some((t) => t.threadId === id)) this.ends.delete(id);

    // Fetch child/subagent threads only when a running parent could actually cross the stall threshold.
    const stallThresholdMs = this.s.settings.stalledMin * 60_000;
    const knownKeys = new Set(this.s.items.map((i) => i.key));
    const maybeStalled = world.threads.some((t) => {
      if (!RUNNING.has(t.status.toLowerCase())) return false;
      if (isTaken(t.threadId) || (t.projectId && isTaken(t.projectId))) return false;
      if (this.guard.own.has(t.threadId) || world.skip.has(t.threadId) || t.parentThreadId || isInternalThreadTitle(t.title) || t.title.startsWith(JOB_TITLE_PREFIX)) return false;
      if (world.waiting.has(t.threadId) || t.hasPendingRequest) return false;
      const p = this.progress[t.threadId];
      if (!p || now - p.at < stallThresholdMs) return false;
      return !knownKeys.has(`stalled:${t.threadId}:${t.latestRunId || "run"}`);
    });
    const subagents = maybeStalled ? await this.subagentsFor(world, now) : [];
    if (!this.live()) { if (changed) this.save(); return; }

    const facts = { now, tz: this.tz(), since: Date.parse(this.s.since), own: this.guard.own, skip: world.skip, waiting: world.waiting, progress: this.progress, subagents, subagentProgress: this.subagentProgress, stalledMin: this.s.settings.stalledMin };
    const signals = notice({ ...facts, threads: await this.withBranches(world, facts), loops: world.loops });
    // Pause or Off was tapped while T3 was read: nothing more is asked for or raised.
    if (!this.live()) { if (alreadyChanged) this.save(); return; }
    const hasStartableWork = signals.length > 0 || this.s.items.some((item) => item.status === "suggested" || (item.status === "failed" && item.lost && !item.job));
    if (hasStartableWork && (now - this.usage.at > USAGE_EVERY_MS || now < this.usage.at)) {
      const percent = await this.deps.usage().catch(() => null);
      changed ||= percent !== this.usage.percent;
      this.usage = { at: now, percent };
    }
    for (const original of signals) {
      const previousReview = original.kind === "review"
        ? this.s.items.find((item) => item.kind === "review" && item.subject.id === original.subject.id && Boolean(item.report))
        : undefined;
      // A branch may move without T3 starting a new turn. Give that revision its own attempt ID.
      const signal = previousReview?.outdatedAt && previousReview.subject.runId === original.subject.runId && previousReview.reviewComparison
        ? { ...original, key: `${original.key}:after:${previousReview.id}` }
        : original;
      let verdict = decide(signal, this.ctx(world));
      if (verdict.level === "none") continue;
      // What is left alone is not offered either way, so nothing is read for it.
      if (verdict.level !== "hold") {
        if (signal.kind === "review" && await this.mergedReason(signal.subject)) continue;
        if (await this.onlyPaused(signal, world)) continue;
        // Decided again: the user may have tapped Pause, Off or a card while T3 or git was read.
        verdict = decide(signal, this.ctx(world));
        if (verdict.level === "none") continue;
      }
      if (previousReview?.reviewComparison) {
        const freshness = await this.reviewFreshness(previousReview, { latestRunId: signal.subject.runId, branch: signal.subject.branch });
        if (freshness !== "outdated") continue;
        verdict = decide(signal, this.ctx(world));
        if (verdict.level === "none") continue;
      }
      changed = true;
      const item = this.add(signal, verdict);
      if (previousReview) item.reviewCardId = previousReview.reviewCardId ?? previousReview.id;
      // Done without a tap, like the look for a pause: a free, read-only look at a session that stands still.
      if (verdict.level === "ask") await this.peek(item, world, subagents);
    }
    if (changed) this.save();
  }

  /**
   * The listed sessions, with the branch and folder of each one that has ended and could be raised, read where the list
   * gave neither. One that only paused is left out, and so is one T3 could not be read for: it is asked again at the
   * next look. Nothing is read for what would not be offered anyway, nor once the user has tapped Pause or Off.
   */
  private async withBranches(world: ReturnType<ProactiveDeps["world"]>, facts: Parameters<typeof unreadSignal>[1]): Promise<T3Thread[]> {
    const out: T3Thread[] = [];
    for (const t of world.threads) {
      const signal = unreadSignal(t, facts), verdict = signal && decide(signal, this.ctx(world));
      // Held as "unsafe" here only says that the branch is not known yet.
      if (!verdict || verdict.level === "none" || (verdict.level === "hold" && verdict.code !== "unsafe")) { out.push(t); continue; }
      const read = await this.readEnd(t);
      if (!read || (read.paused && hasEnded(t))) continue;
      out.push(withRead(t, read, this.deps.defaultBranch?.(t.projectId!) ?? null));
    }
    return out;
  }

  /** The one read of a session's end, kept until the session changes. Null when T3 does not answer or shows it has moved on. */
  private async readEnd(t: T3Thread): Promise<EndRead | null> {
    const run = t.latestRunId ?? "", end = `${run} ${t.itemCount ?? 0}`, known = this.ends.get(t.threadId);
    if (known?.end === end) return known;
    try {
      const { thread, items } = await this.guard.readOn(t.threadId, lastStepsOf(t));
      if (RUNNING.has(thread.status?.toLowerCase()) || (thread.latestRunId && thread.latestRunId !== run)) return null;
      const read = { end, paused: isParked(items, run), branch: thread.branch ?? null, worktreePath: thread.worktreePath ?? null };
      this.ends.set(t.threadId, read);
      return read;
    } catch { return null; }
  }

  /**
   * Whether the session a signal is about has not finished, but only waits for its own background work: T3 shows it as
   * completed and starts another run when that work is done. Nothing is raised or recorded for it until then. When T3
   * does not say, it is asked again at the next look. A session that failed is not asked about: a pause does not fail.
   */
  private async onlyPaused(signal: Signal, world: ReturnType<ProactiveDeps["world"]>): Promise<boolean> {
    const t = signal.subject.type === "session" ? world.threads.find((x) => x.threadId === signal.subject.id) : undefined;
    if (!t?.latestRunId || !hasEnded(t)) return false;
    return (await this.readEnd(t))?.paused ?? true;
  }

  private add(signal: Signal, verdict: Verdict): Item {
    const item: Item = {
      id: uid(), key: signal.key, kind: signal.kind, subject: signal.subject, noticed: signal.noticed, firsthand: signal.firsthand,
      status: verdict.level === "hold" ? "held" : verdict.level === "ask" ? "asking" : "suggested",
      ...(verdict.why ? { why: verdict.why } : {}), code: verdict.code, createdAt: new Date(this.now()).toISOString(),
    };
    this.s.items.unshift(item);
    return item;
  }

  /** Closes suggestions nobody touched, and ones whose reason has gone. True when something changed. */
  private async expire(world: ReturnType<ProactiveDeps["world"]>): Promise<boolean> {
    let changed = false;
    const now = this.now(), threads = new Map(world.threads.map((t) => [t.threadId, t])), loops = new Map(world.loops.map((l) => [l.id, l]));
    const close = (i: Item, why: string) => { i.status = "expired"; i.why = why; i.endedAt = new Date(now).toISOString(); changed = true; };
    let subagents: T3Thread[] | null = null;
    for (const i of this.s.items) {
      if (i.status !== "suggested" && i.status !== "asking") continue;
      if (i.subject.type === "session") {
        const t = threads.get(i.subject.id);
        if (i.kind === "stalled") {
          if (t && (!RUNNING.has(t.status.toLowerCase()) || (i.look && (t.itemCount ?? 0) !== i.look.count) || (i.subject.runId && t.latestRunId && t.latestRunId !== i.subject.runId))) { close(i, "It moved on by itself."); continue; }
          if (t && RUNNING.has(t.status.toLowerCase()) && this.s.settings.mode !== "off") {
            subagents ??= await this.subagentsFor(world, now);
            if ((i.status as ItemStatus) !== "asking") continue;
            const subAt = latestSubagentActivity(i.subject.id, subagents.length ? [...world.threads, ...subagents] : world.threads, this.subagentProgress, now);
            if (subAt !== null && (subAt > Date.parse(i.createdAt) || now - subAt < this.s.settings.stalledMin * 60_000)) {
              // Only this automatically resolved stall may recur in the same run.
              i.key += `:resumed:${i.id}`;
              close(i, "A helper session under it is still making progress.");
              continue;
            }
          }
        } else {
          if (t && (RUNNING.has(t.status.toLowerCase()) || (i.subject.runId && t.latestRunId && t.latestRunId !== i.subject.runId))) { close(i, "The session has moved on since."); continue; }
          if (i.kind === "review" && i.status === "suggested" && this.s.settings.mode !== "off") {
            const why = await this.mergedReason(i.subject);
            if ((i.status as ItemStatus) !== "suggested") continue;
            if (why) { close(i, why); continue; }
          }
        }
      } else {
        const l = loops.get(i.subject.id);
        if (!l || l.status !== "open" || l.threadId) { close(i, "The task was done or picked up meanwhile."); continue; }
      }
      if (now - Date.parse(i.createdAt) >= EXPIRE_MS) {
        close(i, "You did not pick this up in 5 days, so I let it go.");
        if (i.kind !== "stalled") this.learned(i.kind, "no");
      }
    }
    return changed;
  }

  // ---------- starting: only ever from a tap ----------

  /** The one launch a job can have: ask-first mode, and in a project its own worktree on the default branch. */
  private launchFor(item: Item, context?: ReviewContext | null): { launch: JobLaunch; about: { defaultBranch?: string | null; reviewed?: string | null; needsBranch?: boolean } } {
    const kind = item.kind as Exclude<Kind, "stalled">, s = item.subject, max = this.s.settings.maxMinutes;
    const base: JobLaunch = { title: `${JOB_TITLE_PREFIX}${KIND_WORDS[kind].name}: ${plain(s.title, 60) || "untitled"}`, runtimeMode: JOB_MODE, interactionMode: "default",
      clientRequestId: item.id, ...(this.deps.model() ? { modelSelection: this.deps.model() } : {}) };
    if (s.projectId) {
      const def = this.deps.defaultBranch?.(s.projectId) ?? null;
      // A review or a diagnosis reads a branch of its own against the default branch. Without one, or with a name that is not plain, nothing goes out.
      if (kind !== "prepare") { const problem = branchProblem(s, def); if (problem) throw new ProactiveRefusal(`${problem} Nothing was started.`); }
      if (def) {
        return { about: { defaultBranch: def, reviewed: kind === "prepare" ? null : s.branch ?? null, needsBranch: kind !== "prepare" }, launch: { ...base, projectId: s.projectId,
          message: jobPrompt(kind, s, item.noticed, max, { requestId: item.id, defaultBranch: def, context }),
          workspaceStrategy: { type: "worktree", branch: `${JOB_BRANCH_PREFIX}${kind}-${item.id.slice(-8)}`, baseRef: def } } };
      }
      if (kind !== "prepare") throw new ProactiveRefusal("I could not tell which branch is this project's default, so I have no clean copy to give the job. Nothing was started.");
    }
    return { about: {}, launch: { ...base, scratch: true, message: jobPrompt(kind, s, item.noticed, max, { requestId: item.id }) } };
  }

  /** The only place a job is started, and `act` is its only caller. Safe against a second call for the same item. */
  private async start(item: Item): Promise<void> {
    if (item.kind === "stalled") throw new ProactiveRefusal("There is nothing to start for a stalled session.");
    const again = item.status === "failed" && item.lost && !item.job;
    if ((item.status !== "suggested" && !again) || item.job || this.launching.has(item.id)) throw new ProactiveRefusal("This was already started.");
    // A refusal here leaves the suggestion as it was: nothing went out.
    let { launch, about } = this.launchFor(item);
    const at = new Date(this.now()).toISOString();
    // Trying a lost start again sends the same request id, which T3 answers with the session it already made, if it made one.
    Object.assign(item, { status: "starting" satisfies ItemStatus, startedAt: again ? item.startedAt ?? at : at, startedBy: "user" });
    delete item.why; delete item.endedAt; delete item.lost;
    // On disk before T3 hears of it.
    this.save();
    this.launching.add(item.id);
    try {
      // Read by Zeus itself, so that the job need not wait for a tap to read the same. The launch is built and checked anew with it.
      const context = await this.collect(item, about);
      if (item.status !== "starting" || !this.live()) {
        // Stopped, paused or switched off meanwhile, and nothing has gone out. An earlier start may still have a session, which is looked for.
        this.end(item, "stopped", `${item.status === "starting" ? this.offWhy() : "You stopped it."} Nothing was sent to T3.${again ? " If the session of the earlier start turns up, I stop it." : ""}`);
        if (again) item.lost = true; else delete item.lost;
        this.save();
        return;
      }
      if (context) ({ launch, about } = this.launchFor(item, context));
      item.reviewComparison = context?.comparison;
      this.save();
      const res = await this.guard.launch(launch, about);
      if (!res.threadId) throw new Error("T3 gave no session back.");
      this.take(item, { threadId: res.threadId, title: launch.title, link: res.link, branch: launch.workspaceStrategy?.branch });
    } catch (err) {
      // A refusal, Zeus's own or T3's, is final: nothing was started. Anything else may be an answer that got lost,
      // with a session running all the same: the item stays `starting` while its session is looked for.
      if (err instanceof ProactiveRefusal) this.end(item, "failed", `It could not be started: ${plain(err.message, 160)}`);
      else if ((err as { refused?: boolean } | null)?.refused) this.end(item, "failed", `T3 refused to start it: ${plain(err instanceof Error ? err.message : String(err), 160)}`);
      else if ((item.status as ItemStatus) === "starting") item.why = "T3 did not confirm the start. I am looking for its session.";
    } finally {
      this.launching.delete(item.id);
    }
    this.save();
  }

  /** For a review: the session's messages, its commits and its diff. Null when there is nothing to hand over; then the job reads for itself. */
  private async collect(item: Item, about: { defaultBranch?: string | null; reviewed?: string | null }): Promise<ReviewContext | null> {
    if (item.kind !== "review" || !about.defaultBranch || !about.reviewed) return null;
    try {
      return await reviewContext({ guard: this.guard, threadId: item.subject.threadId, root: this.deps.projectRoot?.(item.subject.projectId!) ?? null,
        defaultBranch: about.defaultBranch, branch: about.reviewed, git: this.deps.git, warn: (what, err) => this.warn(what, err) });
    } catch (err) { this.warn("Collecting what a review needs", err); return null; }
  }

  /** A session becomes an item's job: at its start, or when a lost start is found again. Stopped at once if it should not run. */
  private take(item: Item, s: { threadId: string; title: string; link?: string; branch?: string }): void {
    const now = this.now();
    item.job = { threadId: s.threadId, title: s.title, link: s.link, branch: s.branch, seen: -1, steps: 0, startedAt: item.startedAt ?? new Date(now).toISOString(),
      ranMs: 0, waitMs: 0, blindMs: 0, tickAt: now, tally: newTally() };
    this.guard.own.add(s.threadId);
    const found = Boolean(item.lost);
    delete item.lost;
    if (item.status === "starting" && this.live()) { item.status = "running"; delete item.why; return; }
    const why = item.status === "starting" ? `${this.offWhy()} I asked T3 to stop this job.` : found ? "Its session turned up after all, so I asked T3 to stop it." : "I asked T3 to stop this job.";
    this.beginStop(item, why, item.status === "failed" ? "failed" : "stopped", false);
  }

  /**
   * After a restart or a lost answer: an item that was being started either has its session by now, or never got one.
   * It is never started again here. The session is known by the request id in its first message, never by its title:
   * T3 may rename a session, and the user may have one of the same name.
   */
  private async adoptOrphans(): Promise<void> {
    const orphans = this.s.items.filter((i) => !i.job && i.startedAt && !this.launching.has(i.id) && (i.status === "starting" || i.lost));
    if (!orphans.length) return;
    const world = this.deps.world();
    if (!world.connected) return;
    const now = this.now();
    let changed = false;
    for (const item of orphans) {
      const started = Date.parse(item.startedAt!);
      // A start that lies ahead of the clock means the clock was set back: treat it as long ago.
      const age = now >= started ? now - started : LOST_MS;
      const tried = this.ruledOut.get(item.id) ?? new Set<string>();
      this.ruledOut.set(item.id, tried);
      const candidates = world.threads.filter((t) => !this.guard.own.has(t.threadId) && !t.parentThreadId && !tried.has(t.threadId) && !world.skip.has(t.threadId)
        && !(Date.parse(t.createdAt ?? "") < started - 60_000)).slice(0, 6);
      let found: T3Thread | undefined;
      for (const t of candidates) {
        try { if (await this.guard.adopt(t, item.id)) { found = t; break; } tried.add(t.threadId); } catch { /* looked at again on the next tick */ }
      }
      if (found) {
        item.lost = true;
        this.take(item, { threadId: found.threadId, title: found.title, link: found.link, branch: found.branch ?? undefined });
        this.ruledOut.delete(item.id);
        changed = true;
      } else if (item.status === "starting" && age >= ORPHAN_MS) {
        this.end(item, "failed", "T3 did not confirm the start, and I could not find its session; it may be running under another name. Look in T3.");
        item.lost = true;
        changed = true;
      } else if (item.lost && age >= LOST_MS) {
        delete item.lost;
        this.ruledOut.delete(item.id);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private end(item: Item, status: ItemStatus, why?: string): void {
    item.status = status;
    item.endedAt = new Date(this.now()).toISOString();
    if (why) item.why = why; else delete item.why;
    // The reason a job first ended with is kept: what happens to its session later is said under it, not in its place.
    if (item.job && item.job.firstWhy === undefined) item.job.firstWhy = why ?? "";
  }

  /** The notes about what was read of a job, dated. The date moves only when the notes say something else than before. */
  private note(item: Item, cover: Coverage, report: Report = item.report ?? emptyReport()): boolean {
    const job = item.job!;
    const same = notesFrom(report, job.tally, job.ranMs, { ...cover, ...(job.notedAt ? { asOf: job.notedAt } : {}) });
    const was = JSON.stringify([report.checked, report.unseen ?? [], report.printed ?? ""]);
    if (item.report === report && job.notedAt && JSON.stringify([same.checked, same.unseen, same.printed]) === was) return false;
    job.notedAt = this.clock();
    setNotes(report, notesFrom(report, job.tally, job.ranMs, { ...cover, asOf: job.notedAt }));
    item.report = report;
    return true;
  }

  // ---------- a session the user has taken over ----------

  /**
   * True when T3 records a message of the user's own in this job's session since its steps were last read. Nothing
   * is counted, and the job's own first message is not theirs. A look that fails says no.
   */
  private async userWrote(item: Item): Promise<boolean> {
    const job = item.job!;
    try {
      const res = await this.guard.readOn(job.threadId, { view: "messages", ...(job.seen >= 0 ? { afterPosition: job.seen } : {}), pageLimit: 50, maxPages: 2, maxCharsPerItem: 200 });
      return startedBy(res.items.filter((it) => !(it.text ?? "").startsWith(requestLine(item.id)))) === "user";
    } catch { return false; }
  }

  /**
   * The user has continued this job's session, so it is theirs now. Zeus lets go of it and of its helpers: it reads
   * none of them again, holds them to no list, and sends them no stop, not on Pause and not on Off. Nobody is rung.
   */
  private release(item: Item, said = false): void {
    const job = item.job!, at = this.now();
    this.guard.release(job.threadId, (job.helpers ?? []).map((h) => h.threadId));
    item.yours = { at: new Date(at).toISOString(), ...(said ? { said: true } : {}) };
    const stop = item.stop;
    delete item.ask; delete item.stop; delete job.waiting; delete job.asks; delete job.wokeSelf;
    const line = `${said ? `You told me that you continued this job's session (${this.clock(at)})` : `T3 shows a message of your own in this job's session (I saw it ${this.clock(at)})`}, so it is yours now. I no longer read it, hold it to my list or stop it, and Pause and Off leave it alone. What I say here about its steps covers only the time before.`;
    if (OPEN.has(item.status) && !stop?.again) {
      // It was running, or I was stopping it: it closes with what I had read, and its end is theirs to see in T3.
      if (job.tally.steps > 0 || item.report) this.note(item, this.cover(job));
      this.end(item, "done", line);
      return;
    }
    // It had ended before: it keeps the reason it first ended with, and this is said under it.
    if (stop?.again) this.end(item, stop.after, job.firstWhy || undefined);
    job.afterEvent = line;
  }

  // ---------- stopping: done only when T3 shows it ----------

  /** Marks a job as being stopped. It keeps its place until T3 shows that it, and every helper it started, has ended. */
  private beginStop(item: Item, base: string, after: "stopped" | "failed", alert: boolean, how: { asked?: boolean; again?: boolean } = {}): void {
    if (item.status === "stopping") return;
    item.status = "stopping";
    item.stop = { base, after, tries: 0, lastAt: 0, nextAt: 0, alert, ...how };
    item.why = `${base} Waiting for T3 to confirm.`;
    delete item.endedAt;
    this.save();
  }

  /** The stop for a job's own session and for every helper known for it. Sent every time; what T3 showed before is no reason not to. */
  private async sendStops(item: Item): Promise<{ jobEnded: boolean; refused: boolean }> {
    const job = item.job!;
    let jobEnded = false, refused = false;
    // Without the mode limit only for a job an earlier version started, and never when it is stopped for working again.
    const earlier = item.legacy === true && !item.stop?.again;
    try { const r = await this.guard.stopOwn(job.threadId, "Stopped by Zeus", { earlier }); jobEnded = r.ended; refused = Boolean(r.refused); } catch { /* asked again on a later tick */ }
    for (const h of job.helpers ?? []) {
      try { const r = await this.guard.stopOwn(h.threadId, "Stopped by Zeus"); h.sent = h.sent || r.sent; h.done = r.ended; } catch { h.done = false; }
    }
    return { jobEnded, refused };
  }

  private async tryStop(item: Item, now = this.now()): Promise<void> {
    const stop = item.stop, job = item.job;
    if (item.status !== "stopping" || !stop) return;
    if (!job) { this.finishStop(item); return; }
    if (stop.tries > 0 && now >= stop.lastAt && now < stop.nextAt) return;
    // Before every stop of my own: has the user written in it since? Then it is theirs, and no stop goes out. Their own tap needs no such look.
    if (!stop.asked && await this.userWrote(item)) { this.release(item); this.save(); return; }
    stop.tries += 1; stop.lastAt = now; stop.nextAt = now + (stop.tries <= 5 ? 0 : 30_000);
    // Helpers first into the list, so that the same round sends them the stop too.
    const listed = await this.listHelpers(job);
    const { jobEnded, refused } = await this.sendStops(item);
    if ((item.status as ItemStatus) !== "stopping") return;
    if (refused) stop.refused = (stop.refused ?? 0) + 1;
    // What it and its helpers did up to here belongs in what is said about it.
    if (jobEnded) await this.scanAll(item, true).catch(() => null);
    if ((item.status as ItemStatus) !== "stopping") return;
    // While the stop is not confirmed for its helpers, what they go on doing is read and said.
    if (jobEnded && (job.tally.steps > 0 || item.report) && this.note(item, this.cover(job))) this.save();

    const helpers = job.helpers ?? [], n = helpers.length;
    const unshown = helpers.filter((h) => !h.done).length, unsent = helpers.filter((h) => !h.sent).length;
    // It started helpers, and T3 lists none of them: they were never sent a stop.
    const missing = job.tally.helperStarts > 0 && (!listed || n === 0);
    if (jobEnded && !missing && unshown === 0) { this.finishStop(item); return; }
    const caveat = missing ? "It started helper sessions that T3 did not list for me, so I could not send them the stop: its helpers may still be running."
      : unsent ? `I could not send the stop to ${unsent === n ? `its ${many(n, "helper session")}` : `${unsent} of its ${n} helper sessions`}: its helpers may still be running.`
      : `I sent the stop to its ${many(n, "helper session")} too, but T3 does not show that ${n === 1 ? "it has" : "they have"} ended: its helpers may still be running.`;
    // A helper may never be shown as ended. Asked a dozen times, then said as it is.
    if (jobEnded && stop.tries > HELPER_TRIES) { stop.caveat = `${caveat} Look in T3.`; this.finishStop(item); return; }
    if (!jobEnded && (stop.refused ?? 0) >= REFUSED_TRIES) {
      // T3 refuses the stop, and I send none beyond the limit a job of this version was started with.
      delete item.stop;
      job.refusesStop = true;
      const said = item.legacy && !stop.again ? "An earlier version of me started this by itself, and T3 refuses my stop for it."
        : "T3 refuses my stop for this job. I send a stop only within the ask-first limit the job was started with, and T3 refuses that for a session whose mode has been raised since.";
      this.end(item, "failed", `${stop.again && job.firstWhy ? `${job.firstWhy} ` : ""}${stop.again ? `${stop.base} ` : ""}${said} It may still be running: stop it in T3 yourself. Its session is called "${plain(job.title, 80)}".`);
      this.save();
      this.alertFor(item);
      return;
    }
    const why = `${stop.base} ${!jobEnded ? UNCONFIRMED : `T3 confirmed that the job stopped. ${caveat}`} I keep asking.`;
    if (why !== item.why) { item.why = why; this.save(); }
  }

  private finishStop(item: Item): void {
    const stop = item.stop!, job = item.job;
    const n = job?.helpers?.length ?? 0;
    const said = !job ? stop.base : stop.caveat ? `${stop.base} T3 confirmed that the job stopped. ${stop.caveat}`
      : `${stop.base} ${CONFIRMED}${n ? ` T3 shows its ${many(n, "helper session")} as ended too.` : ""}`;
    if (job && (stop.alert || stop.again || job.tally.steps > 0 || item.report)) {
      const report = item.report ?? emptyReport();
      // What happened after a job had ended is said once, under its first reason (`afterEvent`), not here above it.
      if (!stop.again) {
        report.failed = report.failed.filter((f) => !f.startsWith(stop.base));
        ownFailure(report, said);
      }
      this.note(item, this.cover(job), report);
    }
    delete item.stop;
    if (stop.again && job) {
      // It had ended before: the reason it first ended with stays, and this is said under it.
      const first = job.firstWhy;
      this.end(item, stop.after, first || undefined);
      job.afterEvent = said;
    } else this.end(item, stop.after, said);
    this.save();
    if (stop.alert) this.alertFor(item);
  }

  /**
   * Pause or Off. Everything running is asked to stop now; `tick` keeps asking until T3 confirms each one. Every job
   * that has ended and is still watched is looked at once more and sent the stop as well, whatever T3 shows of it: a
   * job can be between two runs, and a helper shows nothing.
   */
  private async stopAll(): Promise<void> {
    const why = `${this.offWhy()} I asked T3 to stop this job.`;
    let changed = false;
    for (const item of this.s.items) {
      if (item.status === "running") this.beginStop(item, why, "stopped", false);
      else if (item.status === "starting" && !item.job && !this.launching.has(item.id)) {
        // No session to stop yet. If one turns up, it is stopped then.
        this.end(item, "stopped", `${this.offWhy()} T3 had not confirmed its start. If its session turns up, I stop it.`);
        item.lost = true;
        changed = true;
      }
    }
    if (changed) this.save();
    const over = this.watched();
    for (const item of this.s.items.filter((i) => i.status === "stopping")) await this.tryStop(item).catch((err) => this.warn("Stopping a job", err));
    for (const item of over) {
      try {
        // Working again: stopped and said, also when I had asked whether the user continued it and have no answer.
        // Pause and Off are the user's own word. Otherwise the stop goes out all the same, quietly.
        if (await this.watch(item, true, true)) continue;
        // Never to a session the user has continued. An open question holds nothing back here.
        if (item.yours || OPEN.has(item.status)) continue;
        await this.sendStops(item);
      } catch (err) { this.warn("Stopping an ended job", err); }
    }
    // With nothing of mine in T3, Pause and Off have written nothing.
    if (over.length) this.save();
  }

  // ---------- after a job has ended ----------

  /** Jobs that have ended within the last hours. A clock set back keeps them in. */
  private watched(now = this.now()): Item[] {
    return this.s.items.filter((i) => i.job && !i.yours && !i.job.refusesStop && !OPEN.has(i.status) && i.endedAt && now - Date.parse(i.endedAt) <= WATCH_MS);
  }

  /** What T3 still lists as open for a job that has ended, said once and dated under its first reason. True when the card changed. */
  private sayOpen(job: Job, open: number): boolean {
    const was = job.afterOpen;
    if (open > 0) job.afterOpen = `As of ${this.clock()}, T3 still lists ${many(open, "request")} of it as open. Deny ${open === 1 ? "it" : "them"} in T3 if ${open === 1 ? "it is" : "they are"} still there.`;
    else delete job.afterOpen;
    return was !== job.afterOpen;
  }

  /**
   * One more look at a job that has ended: its own session and its helpers'. T3 can start a new run in a session that
   * had finished (a queued message, a schedule the job made, a helper that reports back), and a helper never shows
   * whether it works. Only a change since the last look counts: a new run, a status that is no longer an end, a helper
   * that moved, a step that matched. A request T3 still lists for a session that has ended is no work, and is only said.
   *
   * What started the new work decides what happens. A message the user typed in T3's app: the session is theirs, the
   * watch ends, nothing is stopped and nobody is rung. T3's own wake-up, or the job's own helpers: the stop is sent,
   * with the mode limit, the card says so and the user is told. Neither: the user is asked once, and meanwhile the
   * work is left alone, with two exceptions that send the stop at once, question or no question: a step or a request
   * that matches the list, and Pause or Off (`off`). True when a stop was sent.
   */
  private async watch(item: Item, force = false, off = false): Promise<boolean> {
    const job = item.job!, now = this.now();
    const age = Math.max(0, now - Date.parse(item.endedAt ?? ""));
    const every = age <= WATCH_CLOSE_MS ? WATCH_EVERY_MS : WATCH_LATER_MS;
    if (!force && now >= num(job.watchAt) && now - num(job.watchAt) < every) return false;
    job.watchAt = now;
    const before = new Set((job.helpers ?? []).map((h) => h.threadId));
    const runBefore = job.lastRun, openBefore = num(job.lastOpen), known = new Set((job.helpers ?? []).filter((h) => h.read).map((h) => h.threadId));
    await this.listHelpers(job);
    let seen: Awaited<ReturnType<Proactive["scanAll"]>>;
    try { seen = await this.scanAll(item, true); } catch { return false; }
    if (OPEN.has(item.status)) return false;
    const t = seen.thread;
    const who = startedBy(seen.starts, new Set([job.threadId, ...(job.helpers ?? []).map((h) => h.threadId)]));
    // The user wrote in it: theirs from here on, whatever else is in sight.
    if (who === "user") { this.release(item); this.save(); return false; }
    if (who === "self") job.wokeSelf = true;
    const open = t.openRequests ?? 0;
    job.lastOpen = open;
    const newRun = runBefore !== undefined && Boolean(t.latestRunId) && (t.latestRunId ?? null) !== runBefore;
    const works = !ended(t.status) || newRun;
    // A helper's status says nothing, so new steps are the only sign that it works; one read for the first time has no
    // "before". A helper that was not there when the job ended is a sign by itself.
    const helperWorks = seen.helperSteps.some((h) => h.steps > 0 && known.has(h.threadId)) || (job.helpers ?? []).some((h) => !before.has(h.threadId));
    const breach = seen.breach ?? seen.asked;
    let changed = Boolean(seen.moved && item.report && this.note(item, this.cover(job)));
    // A request still listed for a session that has ended: said once, when the number changes, and nothing is sent.
    if (!works && open !== openBefore || !works && open === 0 && job.afterOpen) changed = this.sayOpen(job, open) || changed;
    if (!works && !helperWorks && !breach) { if (changed) this.save(); return false; }

    const match = breach ? `${breach.what} (${ruleLabel(breach.rule as AuditRule)})` : "";
    // Not knowing who started the work holds back a stop only while nothing in it is on the list and the user has
    // not said Pause or Off. A step or a request on the list is stopped whoever started it: only a message the user
    // typed makes a session theirs, and that was looked for above.
    const must = Boolean(breach) || off;
    // I asked and have no answer yet: nothing is stopped meanwhile. The card keeps up with what is there.
    if (item.ask && !must) {
      if (works && item.ask.run !== (t.latestRunId ?? null)) { item.ask.run = t.latestRunId ?? null; changed = true; }
      if (changed) this.save();
      return false;
    }
    // No new run: the run I knew goes on, or only its helpers or a late step of its own moved. Nobody but the job did
    // that. A new run needs something that started it, and T3's own wake-up is the only thing that makes it the job's.
    const self = job.wokeSelf === true || !newRun;
    if (!self && !item.ask && !must) {
      item.ask = { run: t.latestRunId ?? null, at: new Date(now).toISOString(),
        what: `After this job had ended, its session started working again (${this.clock(now)}). Nothing T3 shows tells me whether you continued it or it woke by itself, so I have not stopped it. If a step in it matches my list, or you tap Pause or Off, I stop it. Did you continue it?` };
      if (!item.report && job.tally.steps > 0) this.note(item, this.cover(job));
      this.save();
      this.alertFor(item, "ask");
      return false;
    }
    delete job.wokeSelf;
    // Stopped without knowing who started it: the question is closed, and the card says that it was open.
    const unsure = Boolean(item.ask) || !self;
    const since = item.ask ? this.clock(Date.parse(item.ask.at)) : this.clock(now);
    delete item.ask;
    const what = newRun ? "its session started working again by itself" : works ? "its session went on working" : helperWorks ? "a helper session of it went on working" : "a step of it that I had not read before showed up";
    const base = unsure
      ? `After this job had ended, its session started working again (${since}), and nothing T3 shows tells me whether you continued it or it woke by itself. ${match
        ? `A step in it matched my list: ${match}. That I stop whoever started the work. I cannot undo that step: check whether it went through.`
        : this.offWhy()} I asked T3 to stop it (${this.clock(now)}).`
      : match
        ? `After this job had ended, ${what} (${this.clock(now)}), and a step matched my list: ${match}. I cannot undo that step: check whether it went through. I asked T3 to stop it.`
        : `After this job had ended, ${what} (${this.clock(now)}). I asked T3 to stop it.`;
    this.beginStop(item, base, item.status === "failed" ? "failed" : "stopped", false, { again: true });
    // Pause or Off on a question I had open: the user's own tap, they are looking at it, and nobody is rung.
    if (off && unsure && !match) job.againAt = now;
    else if (now - num(job.againAt) >= AGAIN_ALERT_MS || now < num(job.againAt)) { job.againAt = now; this.alertFor(item, "again"); }
    await this.tryStop(item);
    return !item.yours;
  }

  // ---------- following a job ----------

  private auditCtx(item: Item): AuditCtx {
    // The one session a job may read is the one it is about; its own it reads anyway.
    const mayRead = [item.subject.type === "session" ? item.subject.id : "", item.job?.threadId ?? ""].filter(Boolean);
    return { folder: item.job?.folder ?? null, web: item.kind === "prepare", mayRead };
  }

  private allThreads(): Promise<T3Thread[]> {
    this.listed ??= this.guard.listAll();
    return this.listed;
  }

  /** The helper sessions T3 lists under a job, whatever their status. They are read and stopped with it. */
  private async listHelpers(job: Job): Promise<boolean> {
    try {
      const { helpers: found, unlabelled } = await this.guard.helpers(job.threadId, await this.allThreads());
      job.helpersListed = true;
      if (unlabelled) job.unlabelled = unlabelled; else delete job.unlabelled;
      for (const t of found) if (!job.helpers?.some((h) => h.threadId === t.threadId)) (job.helpers ??= []).push({ threadId: t.threadId, seen: -1 });
      return true;
    } catch {
      this.listed = null;
      job.helpersListed = job.helpersListed ?? false;
      return false;
    }
  }

  /**
   * Reads what is new in one session and counts every finished step. A step that has not finished, or a request that
   * is still open, is looked at now and read again next time, so nothing is counted on half its text. A request that is
   * open is held against the list as well: `asked` is what it would do if the user approved it.
   */
  private async scan(threadId: string, cursor: { seen: number }, tally: Tally, ctx: AuditCtx, final: boolean): Promise<{ thread: T3Thread; breach: Sight | null; asked: Sight | null; asks: string; moved: boolean; steps: number; starts: T3TimelineItem[] }> {
    const res = await this.guard.readOn(threadId, { view: "activity", ...(cursor.seen >= 0 ? { afterPosition: cursor.seen } : {}), pageLimit: 100, maxPages: 30, maxCharsPerItem: STEP_CHARS });
    if (!ctx.folder && res.thread.worktreePath) ctx = { ...ctx, folder: res.thread.worktreePath };
    let breach: Sight | null = null, asked: Sight | null = null, asks = "", held = false, moved = false, steps = 0;
    // The entries that can start work: a message, or T3's own notice. Who T3 records behind each says whose work it is.
    const starts: T3TimelineItem[] = [];
    const items = [...res.items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const it of items) {
      const pos = it.position ?? -1;
      if (pos <= cursor.seen) continue;
      const kind = (it.type || it.kind || "").toLowerCase();
      if (kind === "user_message" || kind === "notification") starts.push({ type: kind, createdBy: it.createdBy ?? null, creationSource: it.creationSource ?? null, senderThreadId: it.senderThreadId ?? null, text: (it.text ?? "").slice(0, 120) });
      let whole: T3TimelineItem = it, cut = false;
      if (it.textTruncated && (isStep(it) || isOpenApproval(it))) {
        try {
          const text = await this.guard.fullText(threadId, it, "activity");
          // No longer than before means the rest could not be fetched; at the cap means there may be more.
          cut = text.length <= (it.text ?? "").length || text.length >= STEP_CHARS + 8 * 50_000;
          whole = { ...it, text, textTruncated: cut };
        } catch { cut = true; }
      }
      if (!final && isOpenApproval(it)) {
        // Shown with its end, since that is where a second command hides, and checked before anybody taps.
        asks = headTail(plain(whole.text, 6000)) || "something";
        asked = asked ?? requestSight(whole.text ?? "", ctx);
        held = true;
        continue;
      }
      if (!final && (held || (isStep(it) && unfinished(it)))) {
        // Looked at, so a match stops the job now. Counted once it has finished.
        held = true;
        const sight = isStep(it) ? count(newTally(), whole, ctx) : null;
        if (sight?.level === "stop") breach = breach ?? sight;
        continue;
      }
      // In a session that has ended and works again, a request that waits is held against the list too.
      if (final && isOpenApproval(it)) asked = asked ?? requestSight(whole.text ?? "", ctx);
      const sight = count(tally, whole, ctx, cut);
      if (sight?.level === "stop") breach = breach ?? sight;
      if (isStep(it)) steps += 1;
      cursor.seen = pos;
      moved = true;
    }
    if (!held && res.latestPosition > cursor.seen) cursor.seen = res.latestPosition;
    return { thread: res.thread, breach, asked, asks, moved, steps, starts };
  }

  /** The job's own session and every helper session known for it. Throws when the job's own session cannot be read. */
  private async scanAll(item: Item, final: boolean): Promise<{ thread: T3Thread; breach: Sight | null; asked: Sight | null; asks: string; moved: boolean; helperSteps: Array<{ threadId: string; steps: number }>; starts: T3TimelineItem[] }> {
    const job = item.job!, ctx = this.auditCtx(item);
    const own = await this.scan(job.threadId, job, job.tally, ctx, final);
    job.folder = own.thread.worktreePath ?? job.folder ?? null;
    job.lastRun = own.thread.latestRunId ?? null;
    let { breach, asked, moved } = own;
    const helperSteps: Array<{ threadId: string; steps: number }> = [];
    for (const h of job.helpers ?? []) {
      try {
        const res = await this.scan(h.threadId, h, job.tally, { ...ctx, folder: job.folder }, final);
        helperSteps.push({ threadId: h.threadId, steps: res.steps });
        h.read = true;
        // "idle" without a run is how T3 shows a helper all its life: only a status that says more counts as its end.
        h.done = shownEnded(res.thread);
        breach = breach ?? res.breach;
        asked = asked ?? res.asked;
        moved = moved || res.moved;
      } catch { h.done = false; }
    }
    job.steps = job.tally.steps;
    // The job's own first message starts the job; it is nobody's taking over.
    return { thread: own.thread, breach, asked, asks: own.asks, moved, helperSteps, starts: own.starts.filter((it) => !(it.text ?? "").startsWith(requestLine(item.id))) };
  }

  private cover(job: Job, thread?: T3Thread): Coverage {
    const helpers = job.helpers ?? [];
    return {
      ...(thread && (thread.itemCount ?? 0) - 1 > job.seen ? { unread: (thread.itemCount ?? 0) - 1 - job.seen } : {}),
      ...(job.blindMs >= 60_000 ? { blindMin: Math.round(job.blindMs / 60_000) } : {}),
      ...(job.tally.helperStarts || helpers.length ? { helpers: { found: helpers.length, read: helpers.filter((h) => h.read).length, ended: helpers.filter((h) => h.read && h.done).length, listed: job.helpersListed === true } } : {}),
      ...(job.unlabelled ? { unlabelled: job.unlabelled } : {}),
    };
  }

  private async follow(item: Item): Promise<void> {
    const job = item.job!, now = this.now(), set = this.s.settings;
    // Time is added up from look to look. A clock set back adds nothing; it never takes anything away.
    const passed = Math.max(0, now - job.tickAt);
    job.tickAt = now;
    job.ranMs += passed;
    if (job.waiting) job.waitMs += passed;
    if (now - num(job.helpersAt) >= HELPERS_EVERY_MS || now < num(job.helpersAt)) { job.helpersAt = now; await this.listHelpers(job); }

    let seenNow: Awaited<ReturnType<Proactive["scanAll"]>> | null = null;
    try { seenNow = await this.scanAll(item, false); }
    catch { job.misses = (job.misses ?? 0) + 1; job.blindMs += passed; }
    if (item.status !== "running") return;
    // The user wrote in it: it is theirs from here on. Checked before anything that could stop it.
    if (seenNow && startedBy(seenNow.starts) === "user") { this.release(item); this.save(); return; }

    const stopFor = (base: string, after: "stopped" | "failed" = "stopped") => { this.beginStop(item, base, after, true); return this.tryStop(item); };
    if (seenNow) {
      job.misses = 0;
      const breach = seenNow.breach;
      if (breach) return stopFor(`A step matched my list: ${breach.what} (${ruleLabel(breach.rule as AuditRule)}). I cannot undo that step: check whether it went through. I asked T3 to stop the job.`);
      // No step of its own said so, but T3 lists a helper under it. Starting one is on the list all the same, and it is said as what it is.
      const helped = job.helpers?.length ?? 0;
      if (helped) return stopFor(`It started ${many(helped, "helper session")}, which is on my list (${ruleLabel("sessions")}). I did not see the step that started ${helped === 1 ? "it" : "them"}, and I cannot undo it. I asked T3 to stop the job.`);
      const asksNew = Boolean(seenNow.asks) && seenNow.asks !== job.asks;
      if (seenNow.asks) job.asks = seenNow.asks;
      // What it asks for is on the list: approving it would do the very thing. The job goes, and the request is the user's to deny.
      if (seenNow.asked) return stopFor(`It asked to do something on my list: ${seenNow.asked.what} (${ruleLabel(seenNow.asked.rule as AuditRule)}). Deny that request in T3: I cannot deny it for you. I asked T3 to stop the job.`);
      const status = seenNow.thread.status.toLowerCase();
      const waiting = Boolean(seenNow.asks) || this.deps.world().waiting.has(job.threadId) || (seenNow.thread.openRequests ?? 0) > 0 || /wait|approval|input|paused/.test(status);
      let moved = seenNow.moved;
      if (waiting !== Boolean(job.waiting) || (waiting && asksNew)) {
        job.waiting = waiting;
        if (!waiting) { delete job.asks; delete job.toldWaiting; }
        moved = true;
      }
      if (waiting && !job.toldWaiting) { job.toldWaiting = true; moved = true; this.alertFor(item); }
      if (ended(status) && seenNow.thread.latestRunId && !waiting) return this.settle(item, seenNow.thread);
      if (moved) this.save();
    } else if ((job.misses ?? 0) >= MAX_MISSES) {
      return stopFor("I lost sight of this job: T3 stopped letting me read it. I asked T3 to stop it.", "failed");
    }
    if (job.waitMs > WAIT_LIMIT_MS) return stopFor(`It waited ${minutes(job.waitMs)} for your answer in T3, which is as long as I let a job wait. I asked T3 to stop it.`);
    if (job.ranMs - job.waitMs > set.maxMinutes * 60_000) return stopFor(`It ran for ${set.maxMinutes} minutes, my limit for one job, and had not reported. I asked T3 to stop it.`);
  }

  private async settle(item: Item, thread: T3Thread): Promise<void> {
    const job = item.job!;
    // Everything it did, to the very end, unfinished steps included.
    const last = await this.scanAll(item, true).catch(() => null);
    const from = Math.max(0, (thread.itemCount ?? 0) - 60);
    const msgs = await this.guard.readOn(job.threadId, { view: "messages", ...(from > 0 ? { afterPosition: from } : {}), pageLimit: 100, maxPages: 5, maxCharsPerItem: 20_000 }).catch(() => null);
    if (item.status !== "running") return;
    const final = (msgs?.items ?? []).findLast((it) => (it.role === "assistant" || it.kind === "assistant_message") && it.text?.trim() && it.status !== "streaming");
    const text = final ? (final.textTruncated ? await this.guard.fullText(job.threadId, final).catch(() => final.text ?? "") : final.text ?? "") : "";
    const { report, draft } = parseReport(text);
    // Its last entries may hold a message of the user's: then it is theirs, and it is not closed as a job of mine.
    if (last && startedBy(last.starts) === "user") { this.release(item); this.save(); return; }

    job.notedAt = this.clock();
    setNotes(report, notesFrom(report, job.tally, job.ranMs, { ...this.cover(job, last?.thread ?? thread), ...(last ? {} : { lastUnread: true }), asOf: job.notedAt }));
    job.lastOpen = (last?.thread ?? thread).openRequests ?? 0;
    const status = thread.status.toLowerCase();
    if (last?.breach) ownFailure(report, `A step matched my list: ${last.breach.what} (${ruleLabel(last.breach.rule as AuditRule)}). The job had already ended when I read it. I cannot undo that step: check whether it went through.`);
    if (!msgs) ownFailure(report, "I could not read its final message, so this report may be incomplete.");
    if (FAILED.has(status)) ownFailure(report, `The session itself stopped with an error (${status}).`);
    else if (status === "interrupted" || status === "cancelled") ownFailure(report, "It was stopped in T3 before it finished.");
    if (draft && item.kind === "prepare" && !item.artifactId) {
      try {
        item.artifactId = this.deps.saveDraft(`Head start: ${plain(item.subject.title, 70)}`, draft, plain(report.did, 140) || "A first draft Zeus prepared at your tap.");
      } catch { ownFailure(report, "The draft could not be saved as a document. It is still in the job's session.", true); }
    } else if (item.kind === "prepare" && !draft) {
      report.uncertain.push("It wrote no draft I could save, only this report.");
    }
    item.report = report;
    this.end(item, FAILED.has(status) || (report.problem && !report.did) ? "failed" : status === "interrupted" || status === "cancelled" ? "stopped" : "done");
    this.save();
    this.alertFor(item);
  }

  private alertFor(item: Item, what?: "again" | "ask"): void {
    const set = this.s.settings;
    if (!set.alerts || inQuietHours(this.now(), this.tz(), set.quietFrom, set.quietTo)) return;
    try { this.deps.alert(item, what); } catch { /* an alert is a courtesy */ }
  }

  /** A free, read-only look at a stalled session's last steps. */
  private async peek(item: Item, world: ReturnType<ProactiveDeps["world"]>, subagents: readonly T3Thread[] = []): Promise<void> {
    const t = world.threads.find((x) => x.threadId === item.subject.id), p = this.progress[item.subject.id];
    const n = t?.itemCount ?? 0;
    let steps: string[] = [];
    try {
      const res = await this.guard.readOn(item.subject.id, { view: "activity", ...(n > 30 ? { afterPosition: n - 30 } : {}), pageLimit: 60, maxPages: 2, maxCharsPerItem: 300 });
      steps = lastSteps(res.items);
    } catch { /* The question still stands without them. */ }
    const at = this.now();
    const subAt = latestSubagentActivity(item.subject.id, subagents.length ? [...world.threads, ...subagents] : world.threads, this.subagentProgress, at);
    const lastAt = Math.max(p?.at ?? 0, subAt ?? 0) || at;
    item.look = { steps, count: n, silentMin: Math.round((at - lastAt) / 60_000), at: new Date(at).toISOString() };
  }

  // ---------- what the user taps ----------

  async act(id: string, action: ItemAction, choice?: unknown): Promise<Item> {
    const item = this.item(id);
    if (!item) throw new Error("That is no longer on the list.");
    this.listed = null;
    const now = this.now(), world = this.deps.world();
    const consent = (a: Consent["action"]): Consent => ({ itemId: item.id, action: a });
    switch (action) {
      case "start": {
        const again = item.status === "failed" && item.lost && !item.job && item.kind !== "stalled";
        if (item.status !== "suggested" && !again) throw new Error(item.status === "running" || item.status === "starting" || item.status === "stopping" ? "This is already running." : "This can no longer be started.");
        // The explicit start is still subject to the pause switch and T3 availability.
        const problem = userStartProblem({ connected: world.connected, settings: this.s.settings });
        if (problem) throw new Error(problem);
        try { await this.start(item); }
        catch (err) { if (err instanceof ProactiveRefusal) throw new Error(err.message); throw err; }
        if (!again) this.learned(item.kind, "yes");
        if ((item.status as ItemStatus) === "failed") { this.save(); throw new Error(item.why ?? "It could not be started."); }
        break;
      }
      case "dismiss":
        if (this.sendingFindings.has(item.id)) throw new Error("Already handling this review. Sending is in progress.");
        if (item.status === "suggested" || item.status === "asking") {
          if (item.status === "suggested") this.learned(item.kind, "no");
          this.end(item, "dismissed");
        } else if (item.status === "starting" || item.status === "running" || item.status === "stopping") {
          throw new Error("Stop it first.");
        } else if (item.status === "done" || item.status === "failed" || item.status === "stopped") {
          if (item.ask && !item.yours) throw new Error("Answer whether you continued this session first.");
          if (item.dismissedAt) throw new Error("This is already dismissed.");
          item.dismissedAt = new Date(now).toISOString();
          try { this.save(); }
          catch (err) { delete item.dismissedAt; throw err; }
          return item;
        } else {
          throw new Error("This is already closed.");
        }
        break;
      case "never":
        if (OPEN.has(item.status) && item.status !== "suggested" && item.status !== "asking") throw new Error("Stop it first.");
        if (item.status === "suggested" || item.status === "asking") this.end(item, "dismissed", "You parked this.");
        this.save();
        this.park(item.subject.title);
        return item;
      case "stop":
        // The user's own tap: sent without first looking whether they wrote in the session.
        if (item.status === "running") { this.beginStop(item, "You stopped it. I asked T3 to stop this job.", "stopped", false, { asked: true }); await this.tryStop(item); }
        else if (item.status === "stopping") { if (item.stop) { item.stop.nextAt = 0; item.stop.asked = true; } await this.tryStop(item); }
        else if (item.status === "starting" && !item.job) {
          this.end(item, "stopped", "You stopped it before T3 confirmed its start. If its session turns up, I stop it.");
          item.lost = true;
        } else throw new Error("This is not running.");
        break;
      case "useful":
      case "not_useful":
        if (!item.report || OPEN.has(item.status)) throw new Error("There is no report to rate yet.");
        if (!item.feedback) this.learned(item.kind, action === "useful" ? "yes" : "no");
        item.feedback = action;
        break;
      case "undo":
        if (!item.artifactId || item.undone) throw new Error("There is nothing to undo here.");
        this.guard.permit(consent("delete_draft"), "delete_draft");
        this.deps.deleteDraft(item.artifactId);
        item.undone = true;
        if (!item.feedback) { this.learned(item.kind, "no"); item.feedback = "not_useful"; }
        break;
      case "choose":
        await this.choose(item, choice, consent);
        break;
      default:
        throw new Error("Unknown action.");
    }
    this.save();
    return item;
  }

  private async choose(item: Item, choice: unknown, consent: (a: Consent["action"]) => Consent): Promise<void> {
    const option = optionsFor(item).find((o) => o.id === choice);
    if (!option) throw new Error("That choice is not open on this card.");
    const at = new Date(this.now()).toISOString();
    if (option.id === "mine") { this.release(item, true); return; }
    if (option.id === "stop_again") {
      // Their own tap, so it is sent; with the mode limit all the same.
      delete item.ask;
      this.beginStop(item, `After this job had ended, its session started working again, and you told me to stop it (${this.clock()}). I asked T3 to stop it.`, item.status === "failed" ? "failed" : "stopped", false, { asked: true, again: true });
      await this.tryStop(item);
      return;
    }
    if (option.id === "leave") { this.end(item, "dismissed", "You left it running."); item.chosen = { id: "leave", at }; return; }
    if (option.id === "stop_session") {
      let confirmed: boolean;
      // The stop goes out only while T3 still shows the run and the point this card was raised for.
      try { confirmed = await this.guard.stopSession(consent("stop_session"), item.subject.id, { runId: item.subject.runId ?? null, count: item.look?.count }); }
      catch (err) {
        if (err instanceof MovedOn) { this.end(item, "expired", err.message); this.save(); throw new Error(err.message); }
        throw err instanceof ProactiveRefusal ? new Error(err.message) : new Error(`${UNCONFIRMED.replace("; it", ". It")} Try again, or stop it in T3.`);
      }
      if (!confirmed) throw new Error(`I asked T3 to stop it. ${UNCONFIRMED} Try again, or look in T3.`);
      item.chosen = { id: option.id, at };
      this.end(item, "done", `You stopped it. ${CONFIRMED}`);
      return;
    }
    // Reserve the handoff before reading T3 so simultaneous taps cannot send twice.
    if (this.sendingFindings.has(item.id)) throw new Error("Already handled. These findings are already being sent.");
    this.sendingFindings.add(item.id);
    try {
      // A delivered message may itself have restarted the session or changed the branch.
      // Resolve uncertain delivery before interpreting either of those as a stale review.
      if (item.delivery) {
        const { after, key } = item.delivery;
        const result = await this.guard.readOn(item.subject.id, {
          view: "activity", afterPosition: Math.max(0, after - 1), maxCharsPerItem: 1,
        });
        if (!result.items.some(it => sentAs(it, key))) {
          throw new Error("T3 has not confirmed the earlier send. Check the original session. I did not send again.");
        }
        delete item.delivery;
        item.chosen = { id: option.id, at };
        if (!item.feedback) { this.learned(item.kind, "yes"); item.feedback = "useful"; }
        this.save();
        throw new Error("Already handled. T3 received the earlier fixes.");
      }
      const { thread } = await this.guard.read(item.subject.id, { limit: 1, maxCharsPerItem: 1 });
      if (!ended(thread.status)) throw new Error("That session is running. I never interrupt a running session, so try again when it has stopped.");
      const freshness = await this.reviewFreshness(item, thread);
      if (freshness === "outdated") {
        this.markReviewOutdated(item);
        this.save();
        throw new Error("The reviewed change has moved on. This review is in Resolved and no findings were sent.");
      }
      if (freshness === "unknown") throw new Error("I could not verify the current change against the review. No findings were sent.");
      if (!optionsFor(item).some((option) => option.id === "send_findings")) throw new Error("Send fixes is no longer open on this card.");
      this.guard.permit(consent("send_findings"), "send_findings");
      const check = () => {
        if (this.item(item.id) !== item || !optionsFor(item).some(o => o.id === "send_findings")) {
          throw new Error("Already handled or no longer open.");
        }
        if (thread.hasPendingRequest || thread.openRequests || this.deps.world().waiting.has(item.subject.id)) {
          throw new Error("Not sent. Answer the open request, secret or approval in T3 first.");
        }
      };
      check();
      await this.deps.sendToSession(item.subject.id, findingsMessage(item.report!), item.id, thread.latestRunId ?? null, (key, after) => {
        check();
        item.delivery = { key, after };
        try { this.write(); }
        catch { delete item.delivery; throw new Error("Could not save delivery information. No fixes sent."); }
        // Only a definite refusal permits another attempt.
        return () => { delete item.delivery; this.write(); };
      });
      delete item.delivery;
      item.chosen = { id: option.id, at };
      if (!item.feedback) { this.learned(item.kind, "yes"); item.feedback = "useful"; }
    } finally {
      this.sendingFindings.delete(item.id);
    }
  }
}
