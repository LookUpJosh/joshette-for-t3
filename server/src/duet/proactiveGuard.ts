/**
 * What Zeus may do for a job, and nothing else.
 *
 * Prevention comes first. A job is only ever launched in T3's ask-first mode (`approval-required`), where a command or
 * an edit waits for the user's tap in T3, and every call this file makes for a job carries T3's mode limit, so T3
 * itself refuses to start or steer anything broader. A job in a project gets its own worktree on the project's default
 * branch and never a checkout of the branch it looks at, so that branch's instructions, settings and scripts are not
 * loaded. Reading the steps afterwards (proactiveAudit.ts) is the second line, and says so.
 *
 * The engine never holds the T3 client. It holds a ProactiveGuard, which can start a job with these fixed limits, read
 * a session, and stop one of its own jobs or their helpers. Stopping one of the user's sessions and passing findings on
 * exist only behind the user's tap on one card. There is no method here that sends a message to a session, and nothing
 * on the must-ask list has a method at all.
 */
import type { T3McpClient } from "../t3/mcpClient.js";
import type { T3Thread, T3TimelineItem } from "../types.js";

export { MUST_ASK, auditStep, isStep, ranChecks, ruleLabel, type MustAskId, type AuditRule, type Sight } from "./proactiveAudit.js";

export const JOB_TITLE_PREFIX = "Zeus · ";
export const JOB_BRANCH_PREFIX = "zeus/auto/";
/** The first line of every job's instructions is this mark and the job's request id. A launch without it is refused. */
export const RULES_MARK = "[zeus-own-initiative-rules-v2]";
export const requestLine = (id: string) => `${RULES_MARK} request ${id}`;
/** The only mode a job runs in, and the limit sent to T3 with every call made for a job. */
export const JOB_MODE = "approval-required";
export const MODE_LIMIT = `${JOB_MODE}/default`;

export class ProactiveRefusal extends Error {
  constructor(message: string) { super(message); this.name = "ProactiveRefusal"; }
}
/** The thing a tap was about is no longer the thing that is there. */
export class MovedOn extends ProactiveRefusal {
  constructor(message: string) { super(message); this.name = "MovedOn"; }
}

export type ProactiveClient = Pick<T3McpClient, "launchThread" | "readThread" | "readThreadFromPosition" | "readFullItemText" | "interruptThread" | "listThreads">;
export type JobLaunch = Parameters<T3McpClient["launchThread"]>[0];

const REF = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,120}$/;
const TERMINAL = new Set(["idle", "completed", "failed", "cancelled", "interrupted", "error", "stopped"]);
export const ended = (status: string | undefined) => TERMINAL.has((status ?? "").toLowerCase());

/**
 * Why a launch may not go out, or null. Pure, so it can be tested on its own. `defaultBranch` is what Zeus itself read
 * from the project's folder; `reviewed` is the branch the job is about.
 */
export function launchProblem(p: JobLaunch, about: { defaultBranch?: string | null; reviewed?: string | null } = {}): string | null {
  if (!p.title.startsWith(JOB_TITLE_PREFIX)) return "a job must carry Zeus's name in its title";
  if (p.runtimeMode !== JOB_MODE) return "a job only runs in T3's ask-first mode";
  if (p.interactionMode && p.interactionMode !== "default") return "a job runs in the default interaction mode";
  if (p.environmentId) return "a job never runs on another machine";
  if (!p.clientRequestId || !/^[\w-]{8,80}$/.test(p.clientRequestId)) return "a job must carry its request id";
  if (!p.message?.startsWith(`${requestLine(p.clientRequestId)}\n`)) return "a job must start with the fixed rules and its request id";
  if (p.projectId) {
    const w = p.workspaceStrategy;
    if (p.scratch) return "a job is either in a project or scratch, not both";
    if (w?.type !== "worktree") return "a job in a project works in its own worktree";
    if (!w.branch?.startsWith(JOB_BRANCH_PREFIX) || /[^A-Za-z0-9/_.-]|\.\./.test(w.branch)) return "a job's branch must start with " + JOB_BRANCH_PREFIX;
    if (w.startFromOrigin) return "a job never fetches from a remote";
    if (w.worktreePath) return "a job never names its own folder";
    if (!w.baseRef || !REF.test(w.baseRef) || w.baseRef.includes("..")) return "a job's worktree must start from the project's default branch";
    if (!about.defaultBranch || w.baseRef !== about.defaultBranch) return "a job's worktree must start from the project's default branch";
    if (about.reviewed && w.baseRef === about.reviewed && about.reviewed !== about.defaultBranch) return "a job never checks out the branch it looks at";
  } else {
    if (!p.scratch) return "a job without a project is a scratch session";
    if (p.workspaceStrategy) return "a scratch job has no workspace";
  }
  return null;
}

/** What the user tapped, on which card. Made only by the engine's `act`, from a request the user's device sent. */
export interface Consent { itemId: string; action: "stop_session" | "send_findings" | "delete_draft" }

export class ProactiveGuard {
  /** Sessions Zeus started as jobs, and helper sessions those started. Only these can be stopped without the user. */
  readonly own = new Set<string>();
  constructor(private readonly client: () => ProactiveClient | null) {}

  private t3(): ProactiveClient {
    const c = this.client();
    if (!c) throw new ProactiveRefusal("Zeus is not connected to T3.");
    return c;
  }

  // ----- for a job -----

  async launch(p: JobLaunch, about: Parameters<typeof launchProblem>[1] = {}) {
    const problem = launchProblem(p, about);
    if (problem) throw new ProactiveRefusal(`Not started: ${problem}.`);
    const res = await this.t3().launchThread(p, { modeLimit: MODE_LIMIT });
    if (res.threadId) this.own.add(res.threadId);
    return res;
  }

  /** A session found again after its launch got no answer: taken on only when its first message carries this request's own line. */
  async adopt(thread: T3Thread, requestId: string): Promise<boolean> {
    if (this.own.has(thread.threadId) || thread.parentThreadId) return false;
    const res = await this.t3().readThread(thread.threadId, { view: "messages", limit: 1, maxCharsPerItem: 400 });
    const first = res.items[0];
    if (!first || first.role !== "user" || !(first.text ?? "").startsWith(`${requestLine(requestId)}\n`)) return false;
    this.own.add(thread.threadId);
    return true;
  }

  /** The helper sessions of one of Zeus's jobs that T3 lists, at any depth. They become Zeus's to stop. */
  async helpers(jobId: string): Promise<T3Thread[]> {
    if (!this.own.has(jobId)) throw new ProactiveRefusal("That is not one of Zeus's own jobs.");
    const all = await this.t3().listThreads({ allProjects: true, limit: 100, activeWithSubagents: true });
    const found: T3Thread[] = [], under = new Set([jobId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const t of all) if (t.parentThreadId && under.has(t.parentThreadId) && !under.has(t.threadId)) { under.add(t.threadId); found.push(t); grew = true; }
    }
    for (const t of found) this.own.add(t.threadId);
    return found;
  }

  read(threadId: string, opts: Parameters<ProactiveClient["readThread"]>[1]) { return this.t3().readThread(threadId, opts); }
  readOn(threadId: string, opts: Parameters<ProactiveClient["readThreadFromPosition"]>[1]) { return this.t3().readThreadFromPosition(threadId, opts); }
  fullText(threadId: string, item: T3TimelineItem, view: "messages" | "activity" = "messages") { return this.t3().readFullItemText(threadId, item, { maxChunks: 8, view }); }

  /**
   * Asks T3 to stop one of Zeus's own sessions and then looks. True only when T3 itself shows it ended: a stop that
   * was only sent is not a stop.
   */
  async stopOwn(threadId: string, reason: string): Promise<boolean> {
    if (!this.own.has(threadId)) throw new ProactiveRefusal("Zeus only stops its own jobs by itself.");
    const before = await this.t3().readThread(threadId, { limit: 1, maxCharsPerItem: 1 }).catch(() => null);
    if (before && ended(before.thread.status) && !before.thread.openRequests) return true;
    await this.t3().interruptThread(threadId, reason, undefined, { modeLimit: MODE_LIMIT });
    const after = await this.t3().readThread(threadId, { limit: 1, maxCharsPerItem: 1 });
    return ended(after.thread.status);
  }

  // ----- only behind a tap -----

  private asked(consent: Consent | undefined, action: Consent["action"]): void {
    if (!consent || consent.action !== action || !consent.itemId) throw new ProactiveRefusal("That needs your yes first.");
  }

  /**
   * The user's own stop of one of their sessions. The card showed one run at one point; the stop goes out only while
   * T3 still shows that same run, still running, at that same point. True when T3 shows it ended.
   */
  async stopSession(consent: Consent, threadId: string, shown: { runId?: string | null; count?: number }): Promise<boolean> {
    this.asked(consent, "stop_session");
    if (this.own.has(threadId)) throw new ProactiveRefusal("That is one of Zeus's own jobs.");
    const { thread } = await this.t3().readThread(threadId, { limit: 1, maxCharsPerItem: 1 });
    if (ended(thread.status)) throw new MovedOn("It has stopped by itself since I asked, so there was nothing to stop.");
    if (!shown.runId || (thread.latestRunId ?? null) !== shown.runId || (shown.count !== undefined && (thread.itemCount ?? -1) !== shown.count)) {
      throw new MovedOn("That session has moved on since I asked: it is doing other work now. I stopped nothing.");
    }
    await this.t3().interruptThread(threadId, "Stopped from Zeus, For you");
    const after = await this.t3().readThread(threadId, { limit: 1, maxCharsPerItem: 1 });
    return ended(after.thread.status);
  }

  /** Checked here, done by the caller, which owns the documents and the user's sessions. */
  permit(consent: Consent, action: "send_findings" | "delete_draft"): void { this.asked(consent, action); }
}
