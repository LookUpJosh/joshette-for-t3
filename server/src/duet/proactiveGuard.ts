/**
 * What Zeus may do for a job, and nothing else.
 *
 * Prevention comes first. A job is only ever launched in T3's ask-first mode (`approval-required`), where a command or
 * an edit waits for the user's tap in T3, and every call this file makes for a job carries T3's mode limit, so T3
 * itself refuses to start or steer anything broader. A job in a project gets its own worktree on the project's default
 * branch and never a checkout of the branch it looks at, so that branch's instructions, settings and scripts are not
 * loaded. Reading the steps afterwards (proactiveAudit.ts) is the second line, and says so.
 *
 * A stop is always sent, to a job and to every helper session T3 lists under it, and it counts as done only when T3
 * shows that session ended. T3 shows a helper as "idle" from its first step to its last and gives it no run, so for a
 * session without a run "idle" says nothing: such a session is never taken as ended.
 *
 * Zeus never stops a session the user owns or has taken over. A helper is a child T3 itself labels `subagent`; a
 * copy the user made of a job's session (`fork`) is theirs and is not touched. A job the user continues becomes
 * theirs (`release`), and from then on no stop for it leaves this file. Every stop Zeus sends by itself carries the
 * mode limit; the one stop without it is for a job an earlier version started, and never for a helper.
 *
 * Everything here is on this computer. A session or project on another computer the user has linked carries that
 * computer in its id; a job is never started there, and such a session is never read or stopped from this file.
 *
 * The engine never holds the T3 client. It holds a ProactiveGuard, which can start a job with these fixed limits, read
 * a session, and stop one of its own jobs or their helpers. Stopping one of the user's sessions and passing findings on
 * exist only behind the user's tap on one card. There is no method here that sends a message to a session, and nothing
 * on the must-ask list has a method at all.
 */
import { isTaken } from "../t3/computerIds.js";
import type { T3McpClient } from "../t3/mcpClient.js";
import type { T3Thread, T3TimelineItem } from "../types.js";

export { MUST_ASK, auditStep, isStep, ranChecks, ruleLabel, type MustAskId, type AuditRule, type Sight } from "./proactiveAudit.js";

export const JOB_TITLE_PREFIX = "Zeus · ";
export const JOB_BRANCH_PREFIX = "zeus/auto/";
/** The first line of every job's instructions is this mark and the job's request id. A launch without it is refused. */
export const RULES_MARK = "[zeus-own-initiative-rules-v2]";
export const requestLine = (id: string) => `${RULES_MARK} request ${id}`;
/** Every version's mark begins like this. A session whose first message carries it is one of Zeus's jobs, whatever T3 calls it now. */
export const RULES_MARK_ANY = "[zeus-own-initiative-rules-v";
const firstLine = (s: string | undefined) => (s ?? "").split(/\r?\n/, 1)[0];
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
 * What T3 shows of a session, read as "it has ended". A session without a run that shows "idle" is not: that is how T3
 * shows a helper session all its life, working or not.
 */
export const shownEnded = (t: Pick<T3Thread, "status" | "latestRunId">) => ended(t.status) && !((t.status ?? "").toLowerCase() === "idle" && !t.latestRunId);
/** A branch or commit name that is safe to hand to T3 and to a job: letters, digits and `/ _ . -`, nothing a shell reads. */
export const safeRef = (s: unknown): s is string => typeof s === "string" && REF.test(s) && !s.includes("..") && !s.includes("//") && !/[/.]$|\.lock$/.test(s);

/**
 * Why a launch may not go out, or null. Pure, so it can be tested on its own. `defaultBranch` is what Zeus itself read
 * from the project's folder; `reviewed` is the branch the job is about.
 */
export function launchProblem(p: JobLaunch, about: { defaultBranch?: string | null; reviewed?: string | null; needsBranch?: boolean } = {}): string | null {
  if (!p.title.startsWith(JOB_TITLE_PREFIX)) return "a job must carry Zeus's name in its title";
  if (p.runtimeMode !== JOB_MODE) return "a job only runs in T3's ask-first mode";
  if (p.interactionMode && p.interactionMode !== "default") return "a job runs in the default interaction mode";
  if (p.environmentId || (p.projectId && isTaken(p.projectId))) return "a job never runs on another machine";
  if (!p.clientRequestId || !/^[\w-]{8,80}$/.test(p.clientRequestId)) return "a job must carry its request id";
  if (!p.message?.startsWith(`${requestLine(p.clientRequestId)}\n`)) return "a job must start with the fixed rules and its request id";
  if (p.projectId) {
    const w = p.workspaceStrategy;
    if (p.scratch) return "a job is either in a project or scratch, not both";
    if (w?.type !== "worktree") return "a job in a project works in its own worktree";
    if (!w.branch?.startsWith(JOB_BRANCH_PREFIX) || /[^A-Za-z0-9/_.-]|\.\./.test(w.branch)) return "a job's branch must start with " + JOB_BRANCH_PREFIX;
    if (w.startFromOrigin) return "a job never fetches from a remote";
    if (w.worktreePath) return "a job never names its own folder";
    if (!safeRef(w.baseRef)) return "a job's worktree must start from the project's default branch";
    if (!about.defaultBranch || w.baseRef !== about.defaultBranch) return "a job's worktree must start from the project's default branch";
    // The branch it is to read is named in its instructions and in the commands it is told to run.
    if (about.reviewed != null && !safeRef(about.reviewed)) return "the branch it would read has a name I do not pass on to a job";
    if (about.needsBranch && !about.reviewed) return "there is no branch for it to read";
    if (about.needsBranch && about.reviewed === about.defaultBranch) return "the work is on the default branch itself, so there is no diff to read";
  } else {
    if (!p.scratch) return "a job without a project is a scratch session";
    if (p.workspaceStrategy) return "a scratch job has no workspace";
  }
  return null;
}

/** Who started new work in a session: the user, the session by itself, or nothing T3 shows can tell. */
export type Starter = "user" | "self" | "unknown";
/** Where T3 records a message the user typed themselves. */
const TYPED = new Set(["web", "mobile"]);
/**
 * Read from the entries that came with the new work, by what T3 records about each and never by what one says.
 * A message the user typed in T3's app (T3 records it as the user's, from `web` or `mobile`) makes it the user's,
 * whatever else is there. Nothing else does. T3's server also records the user's answer to a request as theirs (a
 * denial with a note, an answer to a question: `createdBy: "user"`, `creationSource: "server"`); that is a reply to
 * what the job asked, inside the job's own run, and takes nothing over. T3's own wake-ups (a notification entry, or a
 * message T3's server or the provider made) and a message sent by the job's own sessions (`family`) are the session
 * waking by itself. A message another session sent, or one T3 says nothing about, tells neither.
 */
export function startedBy(items: T3TimelineItem[], family: ReadonlySet<string> = new Set()): Starter {
  let self = false;
  for (const it of items) {
    const kind = (it.type || it.kind || "").toLowerCase();
    if (kind === "notification") { self = true; continue; }
    if (kind !== "user_message") continue;
    const by = (it.createdBy ?? "").toLowerCase(), via = (it.creationSource ?? "").toLowerCase();
    if (by === "user" && TYPED.has(via)) return "user";
    // The user's reply to a request, written down by T3's server: no start of anything, and nobody's takeover.
    if (by === "user") continue;
    if ((by === "agent" || by === "system") && (via === "server" || via === "provider")) self = true;
    else if (by === "agent" && it.senderThreadId && family.has(it.senderThreadId)) self = true;
  }
  return self ? "self" : "unknown";
}

/** What the user tapped, on which card. Made only by the engine's `act`, from a request the user's device sent. */
export interface Consent { itemId: string; action: "stop_session" | "send_findings" | "delete_draft" }

export class ProactiveGuard {
  /** Sessions Zeus started as jobs, and helper sessions those started. Only these can be stopped without the user. */
  readonly own = new Set<string>();
  /** Sessions that were jobs and that the user has continued. They are the user's: no stop of Zeus's own reaches one again. */
  readonly theirs = new Set<string>();
  /** Of Zeus's own sessions, the helpers. A helper is never sent a stop without the mode limit. */
  readonly helperIds = new Set<string>();
  constructor(private readonly client: () => ProactiveClient | null) {}

  /**
   * The T3 client, for a call about this session. A session on another computer the user has linked is never read,
   * steered or stopped from here: reaching that machine is the user's to ask for, and no job ever runs there.
   */
  private t3(threadId?: string): ProactiveClient {
    if (threadId !== undefined && isTaken(threadId)) throw new ProactiveRefusal("That session is on another computer. For you only works on this one.");
    const c = this.client();
    if (!c) throw new ProactiveRefusal("Zeus is not connected to T3.");
    return c;
  }

  // ----- for a job -----

  async launch(p: JobLaunch, about: Parameters<typeof launchProblem>[1] = {}) {
    const problem = launchProblem(p, about);
    if (problem) throw new ProactiveRefusal(`Not started: ${problem}.`);
    const res = await this.t3().launchThread(p, { modeLimit: MODE_LIMIT });
    if (res.threadId && !isTaken(res.threadId)) this.own.add(res.threadId);
    return res;
  }

  /** A session found again after its launch got no answer: taken on only when its first message carries this request's own line. */
  async adopt(thread: T3Thread, requestId: string): Promise<boolean> {
    if (this.own.has(thread.threadId) || thread.parentThreadId) return false;
    const res = await this.t3(thread.threadId).readThread(thread.threadId, { view: "messages", limit: 1, maxCharsPerItem: 400 });
    const first = res.items[0];
    if (!first || first.role !== "user" || !(first.text ?? "").startsWith(`${requestLine(requestId)}\n`)) return false;
    this.own.add(thread.threadId);
    return true;
  }

  /** Every session T3 lists, helper sessions included, whatever their status: a helper shows "idle" while it works. */
  listAll(): Promise<T3Thread[]> { return this.t3().listThreads({ allProjects: true, withSubagents: true }); }

  /**
   * The helper sessions of one of Zeus's jobs in that list, at any depth: the children T3 labels `subagent`. They
   * become Zeus's to stop. A child labelled `fork` is a copy somebody made, the user's own, and is left out with
   * everything under it. A child T3 gives no label is not taken either; it is counted in `unlabelled`, to be said.
   */
  async helpers(jobId: string, listed?: T3Thread[]): Promise<{ helpers: T3Thread[]; unlabelled: number }> {
    if (!this.own.has(jobId)) throw new ProactiveRefusal("That is not one of Zeus's own jobs.");
    const all = listed ?? await this.listAll();
    const found: T3Thread[] = [], under = new Set([jobId]), blank = new Set<string>();
    for (let grew = true; grew;) {
      grew = false;
      for (const t of all) {
        if (!t.parentThreadId || !under.has(t.parentThreadId) || under.has(t.threadId) || this.theirs.has(t.threadId)) continue;
        if (t.relationshipToParent === "subagent") { under.add(t.threadId); found.push(t); grew = true; }
        else if (t.relationshipToParent !== "fork") blank.add(t.threadId);
      }
    }
    for (const t of found) { this.own.add(t.threadId); this.helperIds.add(t.threadId); }
    return { helpers: found, unlabelled: blank.size };
  }

  /** The user has continued this job's session: it and its helpers are theirs from here on. */
  release(threadId: string, helperIds: string[] = []): void {
    for (const id of [threadId, ...helperIds]) { this.own.delete(id); this.theirs.add(id); }
  }

  read(threadId: string, opts: Parameters<ProactiveClient["readThread"]>[1]) { return this.t3(threadId).readThread(threadId, opts); }
  readOn(threadId: string, opts: Parameters<ProactiveClient["readThreadFromPosition"]>[1]) { return this.t3(threadId).readThreadFromPosition(threadId, opts); }
  fullText(threadId: string, item: T3TimelineItem, view: "messages" | "activity" = "messages") { return this.t3(threadId).readFullItemText(threadId, item, { maxChunks: 8, view }); }

  /** True when this session's first message carries Zeus's rules mark: it was started as a job, by this version or an earlier one. */
  private async marked(threadId: string): Promise<boolean> {
    const res = await this.t3(threadId).readThread(threadId, { view: "messages", limit: 1, maxCharsPerItem: 6000 });
    const first = res.items[0];
    return Boolean(first && first.role === "user" && (first.text ?? "").includes(RULES_MARK_ANY));
  }

  /**
   * Sends T3 the stop for one of Zeus's own sessions, every time, and then looks. `sent` says the stop went out;
   * `ended` is true only when T3 itself shows the session ended. What T3 showed before is never a reason not to send:
   * a helper shows "idle" while it works, and a job can be between two runs.
   *
   * A job of an earlier version ran in a broader mode, and T3 refuses a call that carries the ask-first limit for it.
   * Only for such a job's own session (`earlier`), and only once its first message has shown it to be Zeus's own
   * job, the stop goes out without the limit. Never for a job of this version, and never for a helper.
   */
  async stopOwn(threadId: string, reason: string, opts: { earlier?: boolean } = {}): Promise<{ sent: boolean; ended: boolean; refused?: boolean }> {
    if (this.theirs.has(threadId)) throw new ProactiveRefusal("That session is the user's now. Zeus does not stop it.");
    if (!this.own.has(threadId)) throw new ProactiveRefusal("Zeus only stops its own jobs by itself.");
    let sent = false, refused = false;
    try {
      await this.t3(threadId).interruptThread(threadId, reason, undefined, { modeLimit: MODE_LIMIT });
      sent = true;
    } catch (err) {
      refused = Boolean((err as { refused?: boolean } | null)?.refused);
      if (refused && opts.earlier === true && !this.helperIds.has(threadId) && await this.marked(threadId).catch(() => false)) {
        try { await this.t3(threadId).interruptThread(threadId, reason); sent = true; refused = false; } catch { /* said as not sent */ }
      }
    }
    const after = await this.t3(threadId).readThread(threadId, { limit: 1, maxCharsPerItem: 1 });
    return { sent, ended: shownEnded(after.thread), ...(refused ? { refused } : {}) };
  }

  /**
   * True when this session is one of Zeus's jobs or a helper of one. Zeus's own record of the sessions it started
   * answers first, and a session's id outlives any renaming. A title or a branch that looks like a job's says nothing:
   * the user may have either. A session quoting the mark says nothing: only the first line of the first message counts,
   * and only with the request id of a start Zeus has on record and no session for (`lost`). A job the user has
   * continued is no longer one.
   *
   * `look` is false when Zeus has no job a session could belong to unseen; then nothing is read. Throws when it has
   * to look and cannot.
   */
  async isJob(threadId: string, about: { lost: ReadonlySet<string>; look: boolean }, listed?: Pick<T3Thread, "parentThreadId" | "relationshipToParent"> | null, depth = 0): Promise<boolean> {
    // A job is never on another computer, so a session there is never one, and is not read to find out.
    if (isTaken(threadId) || this.theirs.has(threadId)) return false;
    if (this.own.has(threadId)) return true;
    if (listed?.parentThreadId && listed.relationshipToParent === "subagent" && this.own.has(listed.parentThreadId)) return true;
    if (!about.look) return false;
    const res = await this.t3(threadId).readThread(threadId, { view: "messages", limit: 1, maxCharsPerItem: 400 });
    const t = res.thread, first = res.items[0];
    if (t.parentThreadId) return t.relationshipToParent === "subagent" && depth < 4 && this.isJob(t.parentThreadId, about, null, depth + 1);
    const line = firstLine(first?.text);
    return Boolean(first && first.role === "user" && [...about.lost].some((id) => line === requestLine(id)));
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
    const { thread } = await this.t3(threadId).readThread(threadId, { limit: 1, maxCharsPerItem: 1 });
    if (ended(thread.status)) throw new MovedOn("It has stopped by itself since I asked, so there was nothing to stop.");
    if (!shown.runId || (thread.latestRunId ?? null) !== shown.runId || (shown.count !== undefined && (thread.itemCount ?? -1) !== shown.count)) {
      throw new MovedOn("That session has moved on since I asked: it is doing other work now. I stopped nothing.");
    }
    await this.t3(threadId).interruptThread(threadId, "Stopped from Zeus, For you");
    const after = await this.t3(threadId).readThread(threadId, { limit: 1, maxCharsPerItem: 1 });
    return ended(after.thread.status);
  }

  /** Checked here, done by the caller, which owns the documents and the user's sessions. */
  permit(consent: Consent, action: "send_findings" | "delete_draft"): void { this.asked(consent, action); }
}
