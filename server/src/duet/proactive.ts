/**
 * Zeus on its own initiative: it notices and suggests, starts a job when the user taps one, follows it and keeps the
 * list the For you tab shows. The design is in PROACTIVE.md.
 *
 * Nothing here starts a job without a tap: `start` is called from `act` alone. Everything it knows is in
 * `proactive.json` in the data folder. It reaches T3 only through ProactiveGuard. An item is written to disk as
 * `starting` before T3 is asked for anything, so no crash can start it twice. A job counts as stopped only when T3
 * shows that it ended; until then it is `stopping`, keeps its place, and is asked again.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DuetLoop, DuetMemoryItem, T3Thread, T3TimelineItem } from "../types.js";
import { computerTimeZone } from "./dates.js";
import { count, isOpenApproval, isStep, newTally, ruleLabel, unfinished, type AuditCtx, type AuditRule, type Sight, type Tally } from "./proactiveAudit.js";
import {
  ended, JOB_BRANCH_PREFIX, JOB_MODE, JOB_TITLE_PREFIX, MovedOn, MUST_ASK, ProactiveGuard, ProactiveRefusal,
  type Consent, type JobLaunch, type ProactiveClient,
} from "./proactiveGuard.js";
import { emptyReport, findingsMessage, jobPrompt, lastSteps, notesFrom, parseReport, plain, terms, type Coverage, type Report } from "./proactiveReport.js";
import {
  decide, DEFAULT_SETTINGS, EXPIRE_MS, inQuietHours, isMode, KEEP_MS, KIND_WORDS, KINDS, learn, NEW_LEARNED, notice, OPEN, parkedNotes, runningNow,
  standing, startedToday, userStartProblem, WAIT_LIMIT_MS,
  type Ctx, type ItemStatus, type Kind, type Learned, type ProactiveSettings, type Signal, type Subject, type Verdict, type World,
} from "./proactiveRules.js";

export type OptionId = "stop_session" | "leave" | "send_findings";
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
  helpers?: Array<{ threadId: string; seen: number; done?: boolean; stopped?: boolean }>;
  /** True once T3 has listed its helper sessions at least once; false when asking failed. */
  helpersListed?: boolean;
  helpersAt?: number;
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
  endedAt?: string;
  /** Its start was sent and T3 never answered, or it was stopped before T3 answered. Its session is still looked for. */
  lost?: boolean;
  job?: Job;
  /** While `stopping`: why, and how it ends once T3 shows the session ended. */
  stop?: { base: string; after: "stopped" | "failed"; tries: number; lastAt: number; nextAt: number; alert: boolean; unlisted?: boolean };
  report?: Report;
  /** The look at a stalled session. Its steps are data. */
  look?: { steps: string[]; silentMin: number; count: number; at: string };
  chosen?: { id: OptionId; at: string };
  feedback?: "useful" | "not_useful";
  artifactId?: string;
  undone?: boolean;
}

export interface ItemView extends Item { options: Option[]; label: string; /** How the job would run, said before it starts. */ terms: string }
export interface ProactiveView {
  rev: number;
  settings: ProactiveSettings;
  connected: boolean;
  quietNow: boolean;
  today: { started: number; limit: number };
  usage: number | null;
  waitLimitMin: number;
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
  saveDraft: (title: string, text: string, summary: string) => string;
  deleteDraft: (id: string) => boolean;
  /** Words for one of the user's own sessions. Only ever called behind a tap. Must refuse while that session has a card open. */
  sendToSession: (threadId: string, message: string) => Promise<void>;
  changed: () => void;
  alert: (item: Item) => void;
}

const RUNNING = new Set(["running", "working", "in_progress", "starting", "streaming", "queued", "preparing"]);
const FAILED = new Set(["failed", "error"]);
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
const STEP_CHARS = 20_000;
const uid = () => `pro_${crypto.randomBytes(6).toString("hex")}`;
const clamp = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const minutes = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 90 ? `${m} minute${m === 1 ? "" : "s"}` : `${Math.round(m / 6) / 10} hours`; };
const CONFIRMED = "T3 confirmed the stop.";
const UNCONFIRMED = "T3 did not confirm; it may still be running.";

export function optionsFor(item: Item): Option[] {
  if (item.chosen) return [];
  if (item.kind === "stalled" && item.status === "asking") return [
    { id: "stop_session", label: "Stop it", tone: "danger", note: "Ends its current run. Nothing is deleted. If it has moved on since, I stop nothing." },
    { id: "leave", label: "Leave it running", tone: "quiet" },
  ];
  if (item.kind === "review" && item.status === "done" && item.report?.found.length && !item.report.problem) return [
    { id: "send_findings", label: "Send these findings to the session", tone: "primary", note: "Starts that session again with the findings. Refused while it is running." },
  ];
  return [];
}

export class Proactive {
  readonly guard: ProactiveGuard;
  private readonly file: string;
  private s: Saved;
  private busy = false;
  private lastLook = 0;
  private usage: { at: number; percent: number | null } = { at: 0, percent: null };
  private progress: World["progress"] = {};
  private toldRev = -1;
  /** Items whose launch call is in flight right now, and sessions already ruled out as a lost item's. */
  private readonly launching = new Set<string>();
  private readonly ruledOut = new Map<string, Set<string>>();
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
      this.guard.own.add(i.job.threadId);
      for (const h of i.job.helpers ?? []) this.guard.own.add(h.threadId);
    }
  }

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
      // No file yet, or one that cannot be read: start empty and suggest-only. Nothing is ever started from a file that was not understood.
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
    if (i.startedBy && i.startedBy !== "user") delete i.startedBy;
    return i;
  }

  private save(): void {
    this.s.rev += 1;
    const cutoff = this.now() - KEEP_MS;
    this.s.items = this.s.items.filter((i) => OPEN.has(i.status) || i.lost || Date.parse(i.createdAt) >= cutoff).slice(0, MAX_ITEMS);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.s), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.deps.changed();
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
  get settings(): ProactiveSettings { return this.s.settings; }
  item(id: string): Item | undefined { return this.s.items.find((i) => i.id === id); }
  private live(): boolean { return this.s.settings.mode !== "off" && !this.s.settings.paused; }
  private offWhy(): string { return this.s.settings.mode === "off" ? "You switched me off." : "You paused me."; }

  summary(): ProactiveSummary {
    const { mode, paused } = this.s.settings;
    const waiting = this.s.items.filter((i) => i.status === "suggested" || i.status === "asking" || (i.status === "running" && i.job?.waiting)
      || (i.status === "done" && !i.feedback && !i.chosen && optionsFor(i).length > 0)).length;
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
      items: this.s.items.slice(0, 80).map((i) => ({ ...i, options: optionsFor(i), label: KIND_WORDS[i.kind].name, terms: i.status === "suggested" ? terms(i.kind) : "" })),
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
    return `Suggested work (the For you tab; these lines are Zeus's own records):\n${lines.join("\n")}\nNothing here starts without the user's tap in For you, and you cannot start, read, message or stop these jobs. If the user asks about one, point them to For you.`;
  }

  // ---------- settings, parking, learning ----------

  async set(patch: Partial<Record<keyof ProactiveSettings, unknown>>): Promise<void> {
    if (patch.mode !== undefined && !isMode(patch.mode)) throw new Error("This version has Off and Suggest only. Nothing starts without your tap.");
    const before = this.s.settings, next = this.cleanSettings({ ...before, ...patch }, before);
    const wasLive = this.live();
    this.s.settings = next;
    const live = this.live();
    // Coming back from off or from a pause starts from now: nothing that happened meanwhile is dug up.
    if (!wasLive && live) { this.s.since = new Date(this.now()).toISOString(); this.progress = {}; this.lastLook = 0; }
    this.save();
    if (wasLive && !live) await this.stopAll();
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
    try {
      await this.adoptOrphans().catch((err) => this.warn("Looking for a lost start", err));
      // Paused or off, however it came about (a restart included): whatever still runs is stopped.
      if (!this.live()) for (const item of this.s.items) if (item.status === "running") this.beginStop(item, `${this.offWhy()} I asked T3 to stop this job.`, "stopped", false);
      for (const item of this.s.items.filter((i) => i.status === "stopping")) await this.tryStop(item).catch((err) => this.warn("Stopping a job", err));
      for (const item of this.s.items.filter((i) => i.status === "running")) await this.follow(item).catch((err) => this.warn("Following a job", err));
      const now = this.now();
      if (!force && now >= this.lastLook && now - this.lastLook < LOOK_EVERY_MS) return;
      this.lastLook = now;
      const world = this.deps.world();
      if (!world.connected) return;
      // Cards whose reason has gone are closed even while paused: an old card must not outlive what it was about.
      const closed = this.expire(world);
      if (this.live()) await this.look(world, closed);
      else if (closed) this.save();
    } finally {
      this.busy = false;
    }
  }

  private warn(what: string, err: unknown): void { console.warn(`[Zeus] ${what} failed:`, err instanceof Error ? err.message : err); }

  private ctx(world: ReturnType<ProactiveDeps["world"]>): Ctx {
    return { now: this.now(), tz: this.tz(), settings: this.s.settings, connected: world.connected, items: this.s.items, parked: this.s.parked.map((p) => p.words),
      parkedNotes: parkedNotes(world.memories), learned: this.s.learned, usage: this.usage.percent };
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

    let changed = alreadyChanged;
    const signals = notice({ now, tz: this.tz(), since: Date.parse(this.s.since), threads: world.threads, loops: world.loops, own: this.guard.own, skip: world.skip,
      waiting: world.waiting, progress: this.progress, stalledMin: this.s.settings.stalledMin });
    if (signals.length && (now - this.usage.at > USAGE_EVERY_MS || now < this.usage.at)) {
      this.usage = { at: now, percent: await this.deps.usage().catch(() => null) };
    }
    for (const signal of signals) {
      const verdict = decide(signal, this.ctx(world));
      if (verdict.level === "none") continue;
      changed = true;
      const item = this.add(signal, verdict);
      // The only thing done without a tap: a free, read-only look at a session that stands still.
      if (verdict.level === "ask") await this.peek(item, world);
    }
    if (changed) this.save();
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
  private expire(world: ReturnType<ProactiveDeps["world"]>): boolean {
    let changed = false;
    const now = this.now(), threads = new Map(world.threads.map((t) => [t.threadId, t])), loops = new Map(world.loops.map((l) => [l.id, l]));
    const close = (i: Item, why: string) => { i.status = "expired"; i.why = why; i.endedAt = new Date(now).toISOString(); changed = true; };
    for (const i of this.s.items) {
      if (i.status !== "suggested" && i.status !== "asking") continue;
      if (i.subject.type === "session") {
        const t = threads.get(i.subject.id);
        if (i.kind === "stalled") {
          if (t && (!RUNNING.has(t.status.toLowerCase()) || (i.look && (t.itemCount ?? 0) !== i.look.count) || (i.subject.runId && t.latestRunId && t.latestRunId !== i.subject.runId))) { close(i, "It moved on by itself."); continue; }
        } else if (t && (RUNNING.has(t.status.toLowerCase()) || (i.subject.runId && t.latestRunId && t.latestRunId !== i.subject.runId))) { close(i, "The session has moved on since."); continue; }
      } else {
        const l = loops.get(i.subject.id);
        if (!l || l.status !== "open" || l.threadId) { close(i, "The task was done or picked up meanwhile."); continue; }
      }
      if (now - Date.parse(i.createdAt) >= EXPIRE_MS) {
        close(i, "You did not pick this up in two days, so I let it go.");
        if (i.kind !== "stalled") this.learned(i.kind, "no");
      }
    }
    return changed;
  }

  // ---------- starting: only ever from a tap ----------

  /** The one launch a job can have: ask-first mode, and in a project its own worktree on the default branch. */
  private launchFor(item: Item): { launch: JobLaunch; about: { defaultBranch?: string | null; reviewed?: string | null } } {
    const kind = item.kind as Exclude<Kind, "stalled">, s = item.subject, max = this.s.settings.maxMinutes;
    const base: JobLaunch = { title: `${JOB_TITLE_PREFIX}${KIND_WORDS[kind].name}: ${plain(s.title, 60) || "untitled"}`, runtimeMode: JOB_MODE, interactionMode: "default",
      clientRequestId: item.id, ...(this.deps.model() ? { modelSelection: this.deps.model() } : {}) };
    if (s.projectId) {
      const def = this.deps.defaultBranch?.(s.projectId) ?? null;
      if (def) {
        return { about: { defaultBranch: def, reviewed: s.branch ?? null }, launch: { ...base, projectId: s.projectId,
          message: jobPrompt(kind, s, item.noticed, max, { requestId: item.id, defaultBranch: def }),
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
    const { launch, about } = this.launchFor(item);
    const at = new Date(this.now()).toISOString();
    // Trying a lost start again sends the same request id, which T3 answers with the session it already made, if it made one.
    Object.assign(item, { status: "starting" satisfies ItemStatus, startedAt: again ? item.startedAt ?? at : at, startedBy: "user" });
    delete item.why; delete item.endedAt; delete item.lost;
    // On disk before T3 hears of it.
    this.save();
    this.launching.add(item.id);
    try {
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
  }

  // ---------- stopping: done only when T3 shows it ----------

  /** Marks a job as being stopped. It keeps its place until T3 shows that it, and every helper it started, has ended. */
  private beginStop(item: Item, base: string, after: "stopped" | "failed", alert: boolean): void {
    if (item.status === "stopping") return;
    item.status = "stopping";
    item.stop = { base, after, tries: 0, lastAt: 0, nextAt: 0, alert };
    item.why = `${base} Waiting for T3 to confirm.`;
    delete item.endedAt;
    this.save();
  }

  private async tryStop(item: Item, now = this.now()): Promise<void> {
    const stop = item.stop, job = item.job;
    if (item.status !== "stopping" || !stop) return;
    if (!job) { this.finishStop(item); return; }
    if (stop.tries > 0 && now >= stop.lastAt && now < stop.nextAt) return;
    stop.tries += 1; stop.lastAt = now; stop.nextAt = now + (stop.tries <= 5 ? 0 : 30_000);
    let confirmed = false;
    try { confirmed = await this.guard.stopOwn(job.threadId, "Stopped by Zeus"); } catch { /* asked again on a later tick */ }
    const listed = await this.listHelpers(job);
    let helpersEnded = true;
    for (const h of job.helpers ?? []) {
      if (h.stopped) continue;
      try { h.stopped = await this.guard.stopOwn(h.threadId, "Stopped by Zeus"); } catch { /* asked again */ }
      if (!h.stopped) helpersEnded = false;
    }
    if ((item.status as ItemStatus) !== "stopping") return;
    if (confirmed && helpersEnded) {
      // What it did up to its end belongs in what is said about it.
      await this.scanAll(item, true).catch(() => null);
      if ((item.status as ItemStatus) !== "stopping") return;
      // A job that started helpers T3 will not list has not been shown to have stopped them. Asked a dozen times, then said.
      const blind = !listed && job.tally.helperStarts > 0;
      if (!blind || stop.tries > HELPER_TRIES) { stop.unlisted = blind; this.finishStop(item); return; }
    }
    const why = `${stop.base} ${!confirmed ? UNCONFIRMED : helpersEnded ? "T3 confirmed that the job stopped, but did not list its helper sessions; they may still be running."
      : "T3 confirmed that the job stopped, but not that its helper sessions did; they may still be running."} I keep asking.`;
    if (why !== item.why) { item.why = why; this.save(); }
  }

  private finishStop(item: Item): void {
    const stop = item.stop!, job = item.job;
    const said = job ? `${stop.base} ${CONFIRMED}${stop.unlisted ? " T3 did not list its helper sessions; they may still be running. Look in T3." : ""}` : stop.base;
    if (job && (stop.alert || job.tally.steps > 0 || item.report)) {
      const report = item.report ?? emptyReport();
      report.failed = [said, ...report.failed.filter((f) => !f.startsWith(stop.base))];
      report.checked = notesFrom(report, job.tally, job.ranMs, this.cover(job));
      item.report = report;
    }
    delete item.stop;
    this.end(item, stop.after, said);
    this.save();
    if (stop.alert) this.alertFor(item);
  }

  /** Pause or Off. Everything running is asked to stop now; `tick` keeps asking until T3 confirms each one. */
  private async stopAll(): Promise<void> {
    const why = `${this.offWhy()} I asked T3 to stop this job.`;
    for (const item of this.s.items) {
      if (item.status === "running") this.beginStop(item, why, "stopped", false);
      else if (item.status === "starting" && !item.job && !this.launching.has(item.id)) {
        // No session to stop yet. If one turns up, it is stopped then.
        this.end(item, "stopped", `${this.offWhy()} T3 had not confirmed its start. If its session turns up, I stop it.`);
        item.lost = true;
      }
    }
    this.save();
    for (const item of this.s.items.filter((i) => i.status === "stopping")) await this.tryStop(item).catch((err) => this.warn("Stopping a job", err));
  }

  // ---------- following a job ----------

  private auditCtx(item: Item): AuditCtx { return { folder: item.job?.folder ?? null, web: item.kind === "prepare" }; }

  /** The helper sessions T3 lists under a job. They are read and stopped with it. */
  private async listHelpers(job: Job): Promise<boolean> {
    try {
      const found = await this.guard.helpers(job.threadId);
      job.helpersListed = true;
      for (const t of found) if (!job.helpers?.some((h) => h.threadId === t.threadId)) (job.helpers ??= []).push({ threadId: t.threadId, seen: -1 });
      return true;
    } catch {
      job.helpersListed = job.helpersListed ?? false;
      return false;
    }
  }

  /**
   * Reads what is new in one session and counts every finished step. A step that has not finished, or a request that
   * is still open, is looked at now and read again next time, so nothing is counted on half its text.
   */
  private async scan(threadId: string, cursor: { seen: number }, tally: Tally, ctx: AuditCtx, final: boolean): Promise<{ thread: T3Thread; breach: Sight | null; asks: string; moved: boolean }> {
    const res = await this.guard.readOn(threadId, { view: "activity", ...(cursor.seen >= 0 ? { afterPosition: cursor.seen } : {}), pageLimit: 100, maxPages: 30, maxCharsPerItem: STEP_CHARS });
    if (!ctx.folder && res.thread.worktreePath) ctx = { ...ctx, folder: res.thread.worktreePath };
    let breach: Sight | null = null, asks = "", held = false, moved = false;
    const items = [...res.items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const it of items) {
      const pos = it.position ?? -1;
      if (pos <= cursor.seen) continue;
      if (!final && isOpenApproval(it)) { asks = plain(it.text, 140) || "something"; held = true; continue; }
      let whole: T3TimelineItem = it, cut = false;
      if (it.textTruncated && isStep(it)) {
        try {
          const text = await this.guard.fullText(threadId, it, "activity");
          // No longer than before means the rest could not be fetched; at the cap means there may be more.
          cut = text.length <= (it.text ?? "").length || text.length >= STEP_CHARS + 8 * 50_000;
          whole = { ...it, text, textTruncated: cut };
        } catch { cut = true; }
      }
      if (!final && (held || (isStep(it) && unfinished(it)))) {
        // Looked at, so a match stops the job now. Counted once it has finished.
        held = true;
        const sight = isStep(it) ? count(newTally(), whole, ctx) : null;
        if (sight?.level === "stop") breach = breach ?? sight;
        continue;
      }
      const sight = count(tally, whole, ctx, cut);
      if (sight?.level === "stop") breach = breach ?? sight;
      cursor.seen = pos;
      moved = true;
    }
    if (!held && res.latestPosition > cursor.seen) cursor.seen = res.latestPosition;
    return { thread: res.thread, breach, asks, moved };
  }

  /** The job's own session and every helper session known for it. Throws when the job's own session cannot be read. */
  private async scanAll(item: Item, final: boolean): Promise<{ thread: T3Thread; breach: Sight | null; asks: string; moved: boolean }> {
    const job = item.job!, ctx = this.auditCtx(item);
    const own = await this.scan(job.threadId, job, job.tally, ctx, final);
    job.folder = own.thread.worktreePath ?? job.folder ?? null;
    let { breach, moved } = own;
    for (const h of job.helpers ?? []) {
      try {
        const res = await this.scan(h.threadId, h, job.tally, { ...ctx, folder: job.folder }, final);
        h.done = ended(res.thread.status);
        breach = breach ?? res.breach;
        moved = moved || res.moved;
      } catch { h.done = false; }
    }
    job.steps = job.tally.steps;
    return { thread: own.thread, breach, asks: own.asks, moved };
  }

  private cover(job: Job, thread?: T3Thread): Coverage {
    const helpers = job.helpers ?? [];
    return {
      ...(thread && (thread.itemCount ?? 0) - 1 > job.seen ? { unread: (thread.itemCount ?? 0) - 1 - job.seen } : {}),
      ...(job.blindMs >= 60_000 ? { blindMin: Math.round(job.blindMs / 60_000) } : {}),
      ...(job.tally.helperStarts || helpers.length ? { helpers: { found: helpers.length, read: helpers.filter((h) => h.done).length, listed: job.helpersListed === true } } : {}),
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

    const stopFor = (base: string, after: "stopped" | "failed" = "stopped") => { this.beginStop(item, base, after, true); return this.tryStop(item); };
    if (seenNow) {
      job.misses = 0;
      const breach = seenNow.breach ?? (job.helpers?.length ? { level: "stop", rule: "sessions", what: "starting a helper session" } satisfies Sight : null);
      if (breach) return stopFor(`A step matched my list: ${breach.what} (${ruleLabel(breach.rule as AuditRule)}). I cannot undo that step: check whether it went through. I asked T3 to stop the job.`);
      const status = seenNow.thread.status.toLowerCase();
      const waiting = Boolean(seenNow.asks) || this.deps.world().waiting.has(job.threadId) || (seenNow.thread.openRequests ?? 0) > 0 || /wait|approval|input|paused/.test(status);
      let moved = seenNow.moved;
      if (waiting !== Boolean(job.waiting) || (waiting && seenNow.asks && seenNow.asks !== job.asks)) {
        job.waiting = waiting;
        if (seenNow.asks) job.asks = seenNow.asks; else if (!waiting) delete job.asks;
        if (!waiting) delete job.toldWaiting;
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
    report.checked = notesFrom(report, job.tally, job.ranMs, { ...this.cover(job, last?.thread ?? thread), ...(last ? {} : { lastUnread: true }) });
    const status = thread.status.toLowerCase();
    if (last?.breach) report.failed.unshift(`A step matched my list: ${last.breach.what} (${ruleLabel(last.breach.rule as AuditRule)}). The job had already ended when I read it. I cannot undo that step: check whether it went through.`);
    if (!msgs) report.failed.unshift("I could not read its final message, so this report may be incomplete.");
    if (FAILED.has(status)) report.failed.unshift(`The session itself stopped with an error (${status}).`);
    else if (status === "interrupted" || status === "cancelled") report.failed.unshift("It was stopped in T3 before it finished.");
    if (draft && item.kind === "prepare" && !item.artifactId) {
      try {
        item.artifactId = this.deps.saveDraft(`Head start: ${plain(item.subject.title, 70)}`, draft, plain(report.did, 140) || "A first draft Zeus prepared at your tap.");
      } catch { report.failed.push("The draft could not be saved as a document. It is still in the job's session."); }
    } else if (item.kind === "prepare" && !draft) {
      report.uncertain.push("It wrote no draft I could save, only this report.");
    }
    item.report = report;
    this.end(item, FAILED.has(status) || (report.problem && !report.did) ? "failed" : status === "interrupted" || status === "cancelled" ? "stopped" : "done");
    this.save();
    this.alertFor(item);
  }

  private alertFor(item: Item): void {
    const set = this.s.settings;
    if (!set.alerts || inQuietHours(this.now(), this.tz(), set.quietFrom, set.quietTo)) return;
    try { this.deps.alert(item); } catch { /* an alert is a courtesy */ }
  }

  /** A free, read-only look at a stalled session's last steps. */
  private async peek(item: Item, world: ReturnType<ProactiveDeps["world"]>): Promise<void> {
    const t = world.threads.find((x) => x.threadId === item.subject.id), p = this.progress[item.subject.id];
    const n = t?.itemCount ?? 0;
    let steps: string[] = [];
    try {
      const res = await this.guard.readOn(item.subject.id, { view: "activity", ...(n > 30 ? { afterPosition: n - 30 } : {}), pageLimit: 60, maxPages: 2, maxCharsPerItem: 300 });
      steps = lastSteps(res.items);
    } catch { /* The question still stands without them. */ }
    item.look = { steps, count: n, silentMin: Math.round((this.now() - (p?.at ?? this.now())) / 60_000), at: new Date(this.now()).toISOString() };
  }

  // ---------- what the user taps ----------

  async act(id: string, action: ItemAction, choice?: unknown): Promise<Item> {
    const item = this.item(id);
    if (!item) throw new Error("That is no longer on the list.");
    const now = this.now(), world = this.deps.world();
    const consent = (a: Consent["action"]): Consent => ({ itemId: item.id, action: a });
    switch (action) {
      case "start": {
        const again = item.status === "failed" && item.lost && !item.job && item.kind !== "stalled";
        if (item.status !== "suggested" && !again) throw new Error(item.status === "running" || item.status === "starting" || item.status === "stopping" ? "This is already running." : "This can no longer be started.");
        // Paused, off, offline or past the user's own limits: nothing is sent to T3.
        const problem = userStartProblem({ connected: world.connected, items: this.s.items.filter((i) => i !== item || !again), settings: this.s.settings, now, tz: this.tz() });
        if (problem) throw new Error(problem);
        try { await this.start(item); }
        catch (err) { if (err instanceof ProactiveRefusal) throw new Error(err.message); throw err; }
        if (!again) this.learned(item.kind, "yes");
        if ((item.status as ItemStatus) === "failed") { this.save(); throw new Error(item.why ?? "It could not be started."); }
        break;
      }
      case "dismiss":
        if (item.status !== "suggested" && item.status !== "asking") throw new Error("This is already closed.");
        if (item.status === "suggested") this.learned(item.kind, "no");
        this.end(item, "dismissed");
        break;
      case "never":
        if (OPEN.has(item.status) && item.status !== "suggested" && item.status !== "asking") throw new Error("Stop it first.");
        if (item.status === "suggested" || item.status === "asking") this.end(item, "dismissed", "You parked this.");
        this.save();
        this.park(item.subject.title);
        return item;
      case "stop":
        if (item.status === "running") { this.beginStop(item, "You stopped it. I asked T3 to stop this job.", "stopped", false); await this.tryStop(item); }
        else if (item.status === "stopping") { if (item.stop) item.stop.nextAt = 0; await this.tryStop(item); }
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
    // send_findings
    const { thread } = await this.guard.read(item.subject.id, { limit: 1, maxCharsPerItem: 1 });
    if (!ended(thread.status)) throw new Error("That session is running. I never interrupt a running session, so try again when it has stopped.");
    if (item.subject.runId && thread.latestRunId && thread.latestRunId !== item.subject.runId) throw new Error("That session has done new work since this review, so these findings may no longer fit. I sent nothing.");
    this.guard.permit(consent("send_findings"), "send_findings");
    await this.deps.sendToSession(item.subject.id, findingsMessage(item.report!));
    item.chosen = { id: option.id, at };
    if (!item.feedback) { this.learned(item.kind, "yes"); item.feedback = "useful"; }
  }
}
